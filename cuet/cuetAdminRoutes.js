/**
 * CUET Learning Platform — Admin API Routes
 * Handles Main App Admin & CUET Admin operations across Overview, Students,
 * Subjects, Units, MCQs, Excel Import, Notes, Mock Tests, Reports, Resets & Logs.
 */
const express = require('express');
const router = express.Router();
const XLSX = require('xlsx');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const db = require('../db');
const {
  hashPassword,
  normalizeQuestionText,
  slugify
} = require('./cuetCrypto');
const {
  requireCuetAdmin,
  requireMainAdminForCuet,
  invalidateCuetAuthCache
} = require('./cuetAuth');
const {
  logAdminActivity,
  notifyAssignedStudents
} = require('./cuetNotifications');

router.use(requireCuetAdmin);

function toInt(val) {
  const n = parseInt(val, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function round2(val) {
  return Math.round((Number(val) || 0) * 100) / 100;
}

function cleanPdfText(str) {
  return String(str || '').replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim();
}

function sanitizeCuetUser(row) {
  if (!row) return null;
  const copy = { ...row };
  delete copy.password_hash;
  return copy;
}

// =========================================================================
// 1. ADMIN OVERVIEW DASHBOARD (10 real DB metrics + analytics)
// =========================================================================
router.get('/overview', async (req, res) => {
  try {
    const [counts, studentPerformanceOverview, subjectPerformance] = await Promise.all([
      db.get(`
        SELECT
          (SELECT COUNT(*)::int FROM cuet_users WHERE role = 'cuet_student') AS total_students,
          (SELECT COUNT(*)::int FROM cuet_users WHERE role = 'cuet_student' AND status = 'active') AS active_students,
          (SELECT COUNT(*)::int FROM cuet_users WHERE role = 'cuet_student' AND status = 'inactive') AS inactive_students,
          (SELECT COUNT(*)::int FROM cuet_subjects) AS total_subjects,
          (SELECT COUNT(*)::int FROM cuet_units) AS total_units,
          (SELECT COUNT(*)::int FROM cuet_questions WHERE is_active = TRUE) AS total_questions,
          (SELECT COUNT(*)::int FROM cuet_mock_test_attempts WHERE status = 'completed') AS total_mock_tests_attended,
          (SELECT COUNT(*)::int FROM cuet_notes) AS total_notes
      `),
      db.all(`
        SELECT st.id, st.full_name, st.username, st.student_id_number, st.status, st.last_active_at,
               COALESCE(pa.total_attempts, 0)::int AS practice_attempts,
               COALESCE(pa.correct_attempts, 0)::int AS practice_correct,
               CASE WHEN COALESCE(pa.total_attempts, 0) > 0
                    THEN ROUND((pa.correct_attempts::numeric / pa.total_attempts::numeric) * 100, 1)
                    ELSE 0 END AS practice_accuracy,
               COALESCE(ma.mock_count, 0)::int AS mock_tests_taken,
               COALESCE(ma.avg_accuracy, 0)::numeric(5,1) AS avg_mock_accuracy
        FROM cuet_users st
        LEFT JOIN (
          SELECT student_id,
                 COUNT(*) AS total_attempts,
                 COUNT(*) FILTER (WHERE is_correct = TRUE) AS correct_attempts
          FROM cuet_practice_attempts
          GROUP BY student_id
        ) pa ON pa.student_id = st.id
        LEFT JOIN (
          SELECT student_id,
                 COUNT(*) AS mock_count,
                 AVG(accuracy) AS avg_accuracy
          FROM cuet_mock_test_attempts
          WHERE status = 'completed'
          GROUP BY student_id
        ) ma ON ma.student_id = st.id
        WHERE st.role = 'cuet_student'
        ORDER BY pa.total_attempts DESC NULLS LAST, st.id DESC
        LIMIT 12
      `),
      db.all(`
        SELECT s.id, s.name, s.sort_order, s.is_enabled,
               COALESCE(uagg.units_count, 0)::int AS units_count,
               COALESCE(qagg.questions_count, 0)::int AS questions_count,
               COALESCE(pa.practice_attempts, 0)::int AS practice_attempts,
               COALESCE(pa.practice_correct, 0)::int AS practice_correct,
               COALESCE(ma.mock_attempts, 0)::int AS mock_attempts,
               COALESCE(ma.avg_mock_accuracy, 0)::numeric(5,1) AS avg_mock_accuracy
        FROM cuet_subjects s
        LEFT JOIN (
          SELECT subject_id, COUNT(*)::int AS units_count FROM cuet_units GROUP BY subject_id
        ) uagg ON uagg.subject_id = s.id
        LEFT JOIN (
          SELECT subject_id, COUNT(*)::int AS questions_count FROM cuet_questions WHERE is_active = TRUE GROUP BY subject_id
        ) qagg ON qagg.subject_id = s.id
        LEFT JOIN (
          SELECT subject_id,
                 COUNT(*)::int AS practice_attempts,
                 COUNT(*) FILTER (WHERE is_correct = TRUE)::int AS practice_correct
          FROM cuet_practice_attempts
          GROUP BY subject_id
        ) pa ON pa.subject_id = s.id
        LEFT JOIN (
          SELECT subject_id,
                 COUNT(*)::int AS mock_attempts,
                 ROUND(AVG(accuracy), 1) AS avg_mock_accuracy
          FROM cuet_mock_test_attempts
          WHERE status = 'completed'
          GROUP BY subject_id
        ) ma ON ma.subject_id = s.id
        ORDER BY s.sort_order ASC, s.id ASC
      `)
    ]);

    return res.json({
      stats: counts,
      studentPerformanceOverview,
      subjectPerformance
    });
  } catch (err) {
    console.error('CUET overview error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 2. CUET ADMIN ACCOUNTS (Main Application Admin only)
// =========================================================================
router.get('/cuet-admins', requireMainAdminForCuet, async (req, res) => {
  try {
    const admins = await db.all(`
      SELECT id, username, full_name, email, phone, role, status, last_active_at, created_at
      FROM cuet_users
      WHERE role = 'cuet_admin'
      ORDER BY id DESC
    `);
    return res.json({ admins });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/cuet-admins', requireMainAdminForCuet, async (req, res) => {
  try {
    const { full_name, username, password, email = '', phone = '', status = 'active' } = req.body || {};
    if (!full_name || !username || !password) {
      return res.status(400).json({ error: 'Full name, username, and password are required.' });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
    }
    const cleanUser = String(username).trim();
    const exists = await db.get(`SELECT id FROM cuet_users WHERE LOWER(TRIM(username)) = LOWER($1)`, [cleanUser]);
    if (exists) {
      return res.status(409).json({ error: 'Username already exists in CUET system.' });
    }
    const passwordHash = hashPassword(String(password));
    const created = await db.get(
      `INSERT INTO cuet_users (username, password_hash, full_name, role, email, phone, status, created_by_id, created_by_name)
       VALUES ($1, $2, $3, 'cuet_admin', $4, $5, $6, $7, $8)
       RETURNING id, username, full_name, role, email, phone, status, created_at`,
      [
        cleanUser,
        passwordHash,
        String(full_name).trim(),
        String(email || '').trim(),
        String(phone || '').trim(),
        status === 'inactive' ? 'inactive' : 'active',
        String(req.cuetUser.id),
        req.cuetUser.username
      ]
    );
    await logAdminActivity(req.cuetUser, {
      actionType: 'cuet_admin_created',
      affectedRecord: `cuet_admin:${created.username}`,
      newValue: created
    });
    return res.status(201).json({ admin: created });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.put('/cuet-admins/:id', requireMainAdminForCuet, async (req, res) => {
  try {
    const id = toInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid admin ID.' });
    const existing = await db.get(`SELECT * FROM cuet_users WHERE id = $1 AND role = 'cuet_admin'`, [id]);
    if (!existing) return res.status(404).json({ error: 'CUET Admin not found.' });

    const { full_name, email, phone, status, password } = req.body || {};
    const newHash = password && String(password).length >= 6 ? hashPassword(String(password)) : existing.password_hash;
    const updated = await db.get(
      `UPDATE cuet_users
       SET full_name = $1, email = $2, phone = $3, status = $4, password_hash = $5, updated_at = CURRENT_TIMESTAMP
       WHERE id = $6
       RETURNING id, username, full_name, role, email, phone, status, updated_at`,
      [
        full_name !== undefined ? String(full_name).trim() : existing.full_name,
        email !== undefined ? String(email).trim() : existing.email,
        phone !== undefined ? String(phone).trim() : existing.phone,
        status === 'inactive' || status === 'active' ? status : existing.status,
        newHash,
        id
      ]
    );
    await logAdminActivity(req.cuetUser, {
      actionType: 'cuet_admin_updated',
      affectedRecord: `cuet_admin:${existing.username}`,
      previousValue: sanitizeCuetUser(existing),
      newValue: updated
    });
    invalidateCuetAuthCache(id);
    return res.json({ admin: updated });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.delete('/cuet-admins/:id', requireMainAdminForCuet, async (req, res) => {
  try {
    const id = toInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid admin ID.' });
    const existing = await db.get(`SELECT id, username, full_name, role, status FROM cuet_users WHERE id = $1 AND role = 'cuet_admin'`, [id]);
    if (!existing) return res.status(404).json({ error: 'CUET Admin not found.' });
    await db.run(`DELETE FROM cuet_users WHERE id = $1`, [id]);
    invalidateCuetAuthCache(id);
    await logAdminActivity(req.cuetUser, {
      actionType: 'cuet_admin_deleted',
      affectedRecord: `cuet_admin:${existing.username}`,
      previousValue: existing
    });
    return res.json({ deleted: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 3. STUDENT MANAGEMENT
// =========================================================================
router.get('/students', async (req, res) => {
  try {
    const { search = '', status = '', subject_id = '' } = req.query;
    const params = [];
    let where = `WHERE u.role = 'cuet_student'`;

    if (search.trim()) {
      params.push(`%${search.trim()}%`);
      where += ` AND (u.full_name ILIKE $${params.length} OR u.username ILIKE $${params.length} OR COALESCE(u.student_id_number,'') ILIKE $${params.length} OR COALESCE(u.phone,'') ILIKE $${params.length})`;
    }
    if (status === 'active' || status === 'inactive') {
      params.push(status);
      where += ` AND u.status = $${params.length}`;
    }
    const filterSubjId = toInt(subject_id);
    if (filterSubjId) {
      params.push(filterSubjId);
      where += ` AND (u.assign_all_subjects = TRUE OR EXISTS (SELECT 1 FROM cuet_student_subjects ss2 WHERE ss2.student_id = u.id AND ss2.subject_id = $${params.length}))`;
    }

    const students = await db.all(`
      SELECT u.id, u.username, u.full_name, u.student_id_number, u.phone, u.email,
             u.status, u.assign_all_subjects, u.last_active_at, u.created_at,
             COALESCE(
               (SELECT json_agg(json_build_object('id', s.id, 'name', s.name) ORDER BY s.sort_order)
                FROM cuet_student_subjects ss
                JOIN cuet_subjects s ON s.id = ss.subject_id
                WHERE ss.student_id = u.id),
               '[]'::json
             ) AS assigned_subjects
      FROM cuet_users u
      ${where}
      ORDER BY u.created_at DESC, u.id DESC
    `, params);

    return res.json({ students });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/students', async (req, res) => {
  try {
    const {
      full_name,
      username,
      password,
      student_id_number,
      phone,
      email = '',
      status = 'active',
      assign_all_subjects = false,
      subject_ids = []
    } = req.body || {};

    if (!full_name || !username || !password || !student_id_number || !phone) {
      return res.status(400).json({
        error: 'Full Name, Username, Password, Student ID / Admission Number, and Phone Number are required.'
      });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const cleanUsername = String(username).trim();
    const dup = await db.get(
      `SELECT id FROM cuet_users WHERE LOWER(TRIM(username)) = LOWER($1)`,
      [cleanUsername]
    );
    if (dup) {
      return res.status(409).json({ error: `Username "${cleanUsername}" is already taken.` });
    }

    const cleanStatus = status === 'inactive' ? 'inactive' : 'active';
    const cleanAssignAll = Boolean(assign_all_subjects);
    const cleanSubjectIds = Array.isArray(subject_ids)
      ? [...new Set(subject_ids.map(toInt).filter(Boolean))]
      : [];

    if (!cleanAssignAll && cleanSubjectIds.length === 0) {
      return res.status(400).json({ error: 'Select at least one assigned subject or enable Assign All Subjects.' });
    }

    const passwordHash = hashPassword(String(password));

    const createdStudent = await db.transaction(async (client) => {
      const row = (await client.query(
        `INSERT INTO cuet_users
         (username, password_hash, full_name, role, student_id_number, phone, email, status, assign_all_subjects, created_by_id, created_by_name)
         VALUES ($1, $2, $3, 'cuet_student', $4, $5, $6, $7, $8, $9, $10)
         RETURNING id, username, full_name, role, student_id_number, phone, email, status, assign_all_subjects, created_at`,
        [
          cleanUsername,
          passwordHash,
          String(full_name).trim(),
          String(student_id_number).trim(),
          String(phone).trim(),
          String(email || '').trim(),
          cleanStatus,
          cleanAssignAll,
          String(req.cuetUser.id),
          req.cuetUser.username
        ]
      )).rows[0];

      if (!cleanAssignAll && cleanSubjectIds.length > 0) {
        await client.query(
          `INSERT INTO cuet_student_subjects (student_id, subject_id)
           SELECT $1, sid FROM UNNEST($2::int[]) AS sid
           ON CONFLICT (student_id, subject_id) DO NOTHING`,
          [row.id, cleanSubjectIds]
        );
      }
      return row;
    });

    await logAdminActivity(req.cuetUser, {
      actionType: 'student_created',
      affectedRecord: `student:${createdStudent.username}`,
      newValue: {
        ...createdStudent,
        assign_all_subjects: cleanAssignAll,
        subject_ids: cleanSubjectIds
      }
    });

    return res.status(201).json({ student: createdStudent });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.put('/students/:id', async (req, res) => {
  try {
    const id = toInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid student ID.' });

    const existing = await db.get(`SELECT * FROM cuet_users WHERE id = $1 AND role = 'cuet_student'`, [id]);
    if (!existing) return res.status(404).json({ error: 'Student not found.' });

    const {
      full_name,
      username,
      student_id_number,
      phone,
      email,
      status,
      assign_all_subjects,
      subject_ids
    } = req.body || {};

    const cleanUsername = username !== undefined ? String(username).trim() : existing.username;
    if (!cleanUsername) return res.status(400).json({ error: 'Username cannot be empty.' });

    const dup = await db.get(
      `SELECT id FROM cuet_users WHERE LOWER(TRIM(username)) = LOWER($1) AND id <> $2`,
      [cleanUsername, id]
    );
    if (dup) {
      return res.status(409).json({ error: `Username "${cleanUsername}" is already in use.` });
    }

    const cleanAssignAll = assign_all_subjects !== undefined ? Boolean(assign_all_subjects) : Boolean(existing.assign_all_subjects);
    const cleanSubjectIds = Array.isArray(subject_ids)
      ? [...new Set(subject_ids.map(toInt).filter(Boolean))]
      : null;

    if (!cleanAssignAll && cleanSubjectIds !== null && cleanSubjectIds.length === 0) {
      return res.status(400).json({ error: 'Select at least one subject or enable Assign All Subjects.' });
    }

    const updated = await db.transaction(async (client) => {
      const row = (await client.query(
        `UPDATE cuet_users
         SET full_name = $1, username = $2, student_id_number = $3, phone = $4, email = $5,
             status = $6, assign_all_subjects = $7, updated_at = CURRENT_TIMESTAMP
         WHERE id = $8
         RETURNING id, username, full_name, role, student_id_number, phone, email, status, assign_all_subjects, updated_at`,
        [
          full_name !== undefined ? String(full_name).trim() : existing.full_name,
          cleanUsername,
          student_id_number !== undefined ? String(student_id_number).trim() : existing.student_id_number,
          phone !== undefined ? String(phone).trim() : existing.phone,
          email !== undefined ? String(email).trim() : existing.email,
          status === 'inactive' || status === 'active' ? status : existing.status,
          cleanAssignAll,
          id
        ]
      )).rows[0];

      if (cleanAssignAll) {
        await client.query(`DELETE FROM cuet_student_subjects WHERE student_id = $1`, [id]);
      } else if (cleanSubjectIds !== null) {
        await client.query(`DELETE FROM cuet_student_subjects WHERE student_id = $1`, [id]);
        if (cleanSubjectIds.length > 0) {
          await client.query(
            `INSERT INTO cuet_student_subjects (student_id, subject_id)
             SELECT $1, sid FROM UNNEST($2::int[]) AS sid
             ON CONFLICT (student_id, subject_id) DO NOTHING`,
            [id, cleanSubjectIds]
          );
        }
      }
      return row;
    });

    await logAdminActivity(req.cuetUser, {
      actionType: 'student_updated',
      affectedRecord: `student:${updated.username}`,
      previousValue: sanitizeCuetUser(existing),
      newValue: { ...updated, subject_ids: cleanSubjectIds }
    });

    return res.json({ student: updated });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/students/:id/reset-password', async (req, res) => {
  try {
    const id = toInt(req.params.id);
    const { new_password } = req.body || {};
    if (!id) return res.status(400).json({ error: 'Invalid student ID.' });
    if (!new_password || String(new_password).length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters.' });
    }
    const existing = await db.get(`SELECT id, username, full_name FROM cuet_users WHERE id = $1 AND role = 'cuet_student'`, [id]);
    if (!existing) return res.status(404).json({ error: 'Student not found.' });

    const newHash = hashPassword(String(new_password));
    await db.run(
      `UPDATE cuet_users SET password_hash = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
      [newHash, id]
    );
    await logAdminActivity(req.cuetUser, {
      actionType: 'password_reset',
      affectedRecord: `student:${existing.username}`,
      newValue: { reset_by: req.cuetUser.username, at: new Date().toISOString() }
    });
    return res.json({ success: true, message: `Password reset for ${existing.full_name}.` });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.patch('/students/:id/status', async (req, res) => {
  try {
    const id = toInt(req.params.id);
    const { status } = req.body || {};
    if (!id || !['active', 'inactive'].includes(status)) {
      return res.status(400).json({ error: 'Valid student ID and status (active/inactive) required.' });
    }
    const existing = await db.get(`SELECT id, username, full_name, status FROM cuet_users WHERE id = $1 AND role = 'cuet_student'`, [id]);
    if (!existing) return res.status(404).json({ error: 'Student not found.' });

    await db.run(`UPDATE cuet_users SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`, [status, id]);
    invalidateCuetAuthCache(id);
    await logAdminActivity(req.cuetUser, {
      actionType: status === 'active' ? 'account_activated' : 'account_deactivated',
      affectedRecord: `student:${existing.username}`,
      previousValue: { status: existing.status },
      newValue: { status }
    });
    return res.json({ success: true, status });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.delete('/students/:id', async (req, res) => {
  try {
    const id = toInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid student ID.' });
    const existing = await db.get(
      `SELECT id, username, full_name, student_id_number FROM cuet_users WHERE id = $1 AND role = 'cuet_student'`,
      [id]
    );
    if (!existing) return res.status(404).json({ error: 'Student not found.' });

    await db.run(`DELETE FROM cuet_users WHERE id = $1`, [id]);
    invalidateCuetAuthCache(id);
    await logAdminActivity(req.cuetUser, {
      actionType: 'student_deleted',
      affectedRecord: `student:${existing.username}`,
      previousValue: existing
    });
    return res.json({ deleted: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 4. SUBJECT & UNIT MANAGEMENT
// =========================================================================
router.get('/subjects', async (req, res) => {
  try {
    const subjects = await db.all(`
      SELECT s.*,
             COALESCE(uagg.units_count, 0)::int AS units_count,
             COALESCE(qagg.questions_count, 0)::int AS questions_count,
             COALESCE(nagg.notes_count, 0)::int AS notes_count
      FROM cuet_subjects s
      LEFT JOIN (SELECT subject_id, COUNT(*)::int AS units_count FROM cuet_units GROUP BY subject_id) uagg ON uagg.subject_id = s.id
      LEFT JOIN (SELECT subject_id, COUNT(*)::int AS questions_count FROM cuet_questions WHERE is_active = TRUE GROUP BY subject_id) qagg ON qagg.subject_id = s.id
      LEFT JOIN (SELECT subject_id, COUNT(*)::int AS notes_count FROM cuet_notes GROUP BY subject_id) nagg ON nagg.subject_id = s.id
      ORDER BY s.sort_order ASC, s.id ASC
    `);
    return res.json({ subjects });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/subjects', async (req, res) => {
  try {
    const { name, description = '', is_enabled = true } = req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Subject name is required.' });
    }
    const cleanName = String(name).trim();
    const baseSlug = slugify(cleanName) || 'subject';
    const existingSlug = await db.get(`SELECT id FROM cuet_subjects WHERE slug = $1`, [baseSlug]);
    const finalSlug = existingSlug ? `${baseSlug}-${Date.now().toString().slice(-4)}` : baseSlug;

    const maxOrder = await db.get(`SELECT COALESCE(MAX(sort_order), 0)::int AS max_o FROM cuet_subjects`);
    const created = await db.get(
      `INSERT INTO cuet_subjects (name, slug, description, sort_order, is_enabled)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [cleanName, finalSlug, String(description || '').trim(), (maxOrder?.max_o || 0) + 1, Boolean(is_enabled)]
    );

    await logAdminActivity(req.cuetUser, {
      actionType: 'subject_created',
      affectedRecord: `subject:${created.name}`,
      newValue: created
    });
    return res.status(201).json({ subject: created });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.put('/subjects/reorder', async (req, res) => {
  try {
    const { orderedIds } = req.body || {};
    if (!Array.isArray(orderedIds) || !orderedIds.length) {
      return res.status(400).json({ error: 'orderedIds array is required.' });
    }
    await db.transaction(async (client) => {
      for (let i = 0; i < orderedIds.length; i++) {
        const sid = toInt(orderedIds[i]);
        if (sid) {
          await client.query(`UPDATE cuet_subjects SET sort_order = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`, [i + 1, sid]);
        }
      }
    });
    await logAdminActivity(req.cuetUser, {
      actionType: 'subject_updated',
      affectedRecord: 'subjects:reorder',
      newValue: { orderedIds }
    });
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.put('/subjects/:id', async (req, res) => {
  try {
    const id = toInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid subject ID.' });
    const existing = await db.get(`SELECT * FROM cuet_subjects WHERE id = $1`, [id]);
    if (!existing) return res.status(404).json({ error: 'Subject not found.' });

    const { name, description, is_enabled, sort_order } = req.body || {};
    const updated = await db.get(
      `UPDATE cuet_subjects
       SET name = $1, description = $2, is_enabled = $3, sort_order = $4, updated_at = CURRENT_TIMESTAMP
       WHERE id = $5
       RETURNING *`,
      [
        name !== undefined ? String(name).trim() : existing.name,
        description !== undefined ? String(description).trim() : existing.description,
        is_enabled !== undefined ? Boolean(is_enabled) : existing.is_enabled,
        sort_order !== undefined ? Number(sort_order) : existing.sort_order,
        id
      ]
    );

    await logAdminActivity(req.cuetUser, {
      actionType: 'subject_updated',
      affectedRecord: `subject:${updated.name}`,
      previousValue: existing,
      newValue: updated
    });
    await notifyAssignedStudents({
      subjectId: id,
      type: 'subject_updated',
      title: `Subject Updated: ${updated.name}`,
      message: `${updated.name} has been updated by the administrator.${updated.is_enabled ? '' : ' (Currently locked)'}`,
      linkTarget: { view: 'subject', subject_id: id }
    });
    return res.json({ subject: updated });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.delete('/subjects/:id', async (req, res) => {
  try {
    const id = toInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid subject ID.' });
    const existing = await db.get(`SELECT * FROM cuet_subjects WHERE id = $1`, [id]);
    if (!existing) return res.status(404).json({ error: 'Subject not found.' });

    await db.run(`DELETE FROM cuet_subjects WHERE id = $1`, [id]);
    await logAdminActivity(req.cuetUser, {
      actionType: 'subject_deleted',
      affectedRecord: `subject:${existing.name}`,
      previousValue: existing
    });
    return res.json({ deleted: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/units', async (req, res) => {
  try {
    const subjectId = toInt(req.query.subject_id);
    const params = [];
    let where = '';
    if (subjectId) {
      params.push(subjectId);
      where = `WHERE u.subject_id = $1`;
    }
    const units = await db.all(`
      SELECT u.*, s.name AS subject_name,
             COALESCE(qagg.questions_count, 0)::int AS questions_count,
             COALESCE(nagg.notes_count, 0)::int AS notes_count
      FROM cuet_units u
      JOIN cuet_subjects s ON s.id = u.subject_id
      LEFT JOIN (SELECT unit_id, COUNT(*)::int AS questions_count FROM cuet_questions WHERE is_active = TRUE GROUP BY unit_id) qagg ON qagg.unit_id = u.id
      LEFT JOIN (SELECT unit_id, COUNT(*)::int AS notes_count FROM cuet_notes GROUP BY unit_id) nagg ON nagg.unit_id = u.id
      ${where}
      ORDER BY s.sort_order ASC, u.sort_order ASC, u.unit_number ASC, u.id ASC
    `, params);
    return res.json({ units });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/units', async (req, res) => {
  try {
    const { subject_id, unit_number, name, description = '', is_enabled = true } = req.body || {};
    const subjId = toInt(subject_id);
    if (!subjId || !name || !String(name).trim()) {
      return res.status(400).json({ error: 'Subject ID and Unit Name are required.' });
    }
    const subject = await db.get(`SELECT * FROM cuet_subjects WHERE id = $1`, [subjId]);
    if (!subject) return res.status(404).json({ error: 'Parent subject not found.' });

    const maxStats = await db.get(
      `SELECT COALESCE(MAX(sort_order), 0)::int AS max_o, COALESCE(MAX(unit_number), 0)::int AS max_n
       FROM cuet_units WHERE subject_id = $1`,
      [subjId]
    );
    const uNum = toInt(unit_number) || ((maxStats?.max_n || 0) + 1);
    const created = await db.get(
      `INSERT INTO cuet_units (subject_id, unit_number, name, description, sort_order, is_enabled)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [subjId, uNum, String(name).trim(), String(description || '').trim(), (maxStats?.max_o || 0) + 1, Boolean(is_enabled)]
    );

    await logAdminActivity(req.cuetUser, {
      actionType: 'unit_created',
      affectedRecord: `unit:${subject.name} / ${created.name}`,
      newValue: created
    });
    await notifyAssignedStudents({
      subjectId: subjId,
      type: 'unit_updated',
      title: `New Unit Added in ${subject.name}`,
      message: `Unit ${created.unit_number}: ${created.name} is now listed under ${subject.name}.`,
      linkTarget: { view: 'subject', subject_id: subjId, unit_id: created.id }
    });
    return res.status(201).json({ unit: created });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.put('/units/reorder', async (req, res) => {
  try {
    const { subject_id, orderedIds } = req.body || {};
    const subjId = toInt(subject_id);
    if (!subjId || !Array.isArray(orderedIds) || !orderedIds.length) {
      return res.status(400).json({ error: 'subject_id and orderedIds array are required.' });
    }
    await db.transaction(async (client) => {
      for (let i = 0; i < orderedIds.length; i++) {
        const uid = toInt(orderedIds[i]);
        if (uid) {
          await client.query(
            `UPDATE cuet_units SET sort_order = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND subject_id = $3`,
            [i + 1, uid, subjId]
          );
        }
      }
    });
    await logAdminActivity(req.cuetUser, {
      actionType: 'unit_updated',
      affectedRecord: `units:reorder:subject_${subjId}`,
      newValue: { subject_id: subjId, orderedIds }
    });
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.put('/units/:id', async (req, res) => {
  try {
    const id = toInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid unit ID.' });
    const existing = await db.get(`SELECT * FROM cuet_units WHERE id = $1`, [id]);
    if (!existing) return res.status(404).json({ error: 'Unit not found.' });

    const { unit_number, name, description, is_enabled, sort_order } = req.body || {};
    const updated = await db.get(
      `UPDATE cuet_units
       SET unit_number = $1, name = $2, description = $3, is_enabled = $4, sort_order = $5, updated_at = CURRENT_TIMESTAMP
       WHERE id = $6
       RETURNING *`,
      [
        toInt(unit_number) || existing.unit_number,
        name !== undefined ? String(name).trim() : existing.name,
        description !== undefined ? String(description).trim() : existing.description,
        is_enabled !== undefined ? Boolean(is_enabled) : existing.is_enabled,
        sort_order !== undefined ? Number(sort_order) : existing.sort_order,
        id
      ]
    );
    await logAdminActivity(req.cuetUser, {
      actionType: 'unit_updated',
      affectedRecord: `unit:${updated.name}`,
      previousValue: existing,
      newValue: updated
    });
    await notifyAssignedStudents({
      subjectId: updated.subject_id,
      type: 'unit_updated',
      title: `Unit Updated: ${updated.name}`,
      message: `Unit ${updated.unit_number} (${updated.name}) was updated.${updated.is_enabled ? '' : ' (Locked)'}`,
      linkTarget: { view: 'subject', subject_id: updated.subject_id, unit_id: updated.id }
    });
    return res.json({ unit: updated });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.delete('/units/:id', async (req, res) => {
  try {
    const id = toInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid unit ID.' });
    const existing = await db.get(`SELECT * FROM cuet_units WHERE id = $1`, [id]);
    if (!existing) return res.status(404).json({ error: 'Unit not found.' });

    await db.run(`DELETE FROM cuet_units WHERE id = $1`, [id]);
    await logAdminActivity(req.cuetUser, {
      actionType: 'unit_deleted',
      affectedRecord: `unit:${existing.name}`,
      previousValue: existing
    });
    return res.json({ deleted: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 5. MANUAL MCQ MANAGEMENT (Text-only 4 options + optional Quick Note)
// =========================================================================
router.get('/questions', async (req, res) => {
  try {
    const subjectId = toInt(req.query.subject_id);
    const unitId = toInt(req.query.unit_id);
    const search = String(req.query.search || '').trim();
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(10, parseInt(req.query.limit, 10) || 30));
    const offset = (page - 1) * limit;

    const params = [];
    let where = `WHERE q.is_active = TRUE`;
    if (subjectId) {
      params.push(subjectId);
      where += ` AND q.subject_id = $${params.length}`;
    }
    if (unitId) {
      params.push(unitId);
      where += ` AND q.unit_id = $${params.length}`;
    }
    if (search) {
      params.push(`%${search}%`);
      where += ` AND (q.question_text ILIKE $${params.length} OR q.quick_note ILIKE $${params.length})`;
    }

    const [totalRow, rows] = await Promise.all([
      db.get(`SELECT COUNT(*)::int AS total FROM cuet_questions q ${where}`, params),
      db.all(
        `SELECT q.*, s.name AS subject_name, u.name AS unit_name, u.unit_number
         FROM cuet_questions q
         JOIN cuet_subjects s ON s.id = q.subject_id
         JOIN cuet_units u ON u.id = q.unit_id
         ${where}
         ORDER BY q.id DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      )
    ]);

    return res.json({
      questions: rows,
      total: totalRow?.total || 0,
      page,
      limit
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/questions', async (req, res) => {
  try {
    const {
      subject_id,
      unit_id,
      question_text,
      option_a,
      option_b,
      option_c,
      option_d,
      correct_option,
      quick_note = ''
    } = req.body || {};

    const subjId = toInt(subject_id);
    const uId = toInt(unit_id);
    const ans = String(correct_option || '').trim().toUpperCase();

    if (!subjId || !uId || !question_text || !option_a || !option_b || !option_c || !option_d || !['A', 'B', 'C', 'D'].includes(ans)) {
      return res.status(400).json({
        error: 'Subject, Unit, Question text, all 4 options (A-D), and a valid Correct Answer (A, B, C, or D) are required.'
      });
    }

    const unit = await db.get(`SELECT u.*, s.name AS subject_name FROM cuet_units u JOIN cuet_subjects s ON s.id = u.subject_id WHERE u.id = $1 AND u.subject_id = $2`, [uId, subjId]);
    if (!unit) return res.status(404).json({ error: 'Selected Unit does not belong to the selected Subject.' });

    const normText = normalizeQuestionText(question_text);
    const dup = await db.get(
      `SELECT id FROM cuet_questions WHERE subject_id = $1 AND unit_id = $2 AND normalized_text = $3 AND is_active = TRUE`,
      [subjId, uId, normText]
    );
    if (dup) {
      return res.status(409).json({ error: 'Duplicate question already exists in this subject unit.' });
    }

    const created = await db.get(
      `INSERT INTO cuet_questions
       (subject_id, unit_id, question_text, normalized_text, option_a, option_b, option_c, option_d, correct_option, quick_note, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, TRUE)
       RETURNING *`,
      [
        subjId,
        uId,
        String(question_text).trim(),
        normText,
        String(option_a).trim(),
        String(option_b).trim(),
        String(option_c).trim(),
        String(option_d).trim(),
        ans,
        String(quick_note || '').trim()
      ]
    );

    await logAdminActivity(req.cuetUser, {
      actionType: 'mcq_added',
      affectedRecord: `mcq:${unit.subject_name}/${unit.name}#${created.id}`,
      newValue: { id: created.id, subject_id: subjId, unit_id: uId, question_text: created.question_text }
    });
    await notifyAssignedStudents({
      subjectId: subjId,
      type: 'mcq_added',
      title: `New Practice MCQ Added (${unit.subject_name})`,
      message: `A new MCQ question was added to Unit ${unit.unit_number}: ${unit.name}.`,
      linkTarget: { view: 'practice', subject_id: subjId, unit_id: uId }
    });

    return res.status(201).json({ question: created });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.put('/questions/:id', async (req, res) => {
  try {
    const id = toInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid question ID.' });
    const existing = await db.get(`SELECT * FROM cuet_questions WHERE id = $1 AND is_active = TRUE`, [id]);
    if (!existing) return res.status(404).json({ error: 'Question not found.' });

    const {
      subject_id,
      unit_id,
      question_text,
      option_a,
      option_b,
      option_c,
      option_d,
      correct_option,
      quick_note
    } = req.body || {};

    const subjId = toInt(subject_id) || existing.subject_id;
    const uId = toInt(unit_id) || existing.unit_id;
    const ans = correct_option !== undefined ? String(correct_option).trim().toUpperCase() : existing.correct_option;
    if (!['A', 'B', 'C', 'D'].includes(ans)) {
      return res.status(400).json({ error: 'Correct Answer must be A, B, C, or D.' });
    }

    const qText = question_text !== undefined ? String(question_text).trim() : existing.question_text;
    const normText = normalizeQuestionText(qText);
    const dup = await db.get(
      `SELECT id FROM cuet_questions WHERE subject_id = $1 AND unit_id = $2 AND normalized_text = $3 AND is_active = TRUE AND id <> $4`,
      [subjId, uId, normText, id]
    );
    if (dup) {
      return res.status(409).json({ error: 'Another active question with identical text already exists in this unit.' });
    }

    const updated = await db.get(
      `UPDATE cuet_questions
       SET subject_id = $1, unit_id = $2, question_text = $3, normalized_text = $4,
           option_a = $5, option_b = $6, option_c = $7, option_d = $8,
           correct_option = $9, quick_note = $10, updated_at = CURRENT_TIMESTAMP
       WHERE id = $11
       RETURNING *`,
      [
        subjId,
        uId,
        qText,
        normText,
        option_a !== undefined ? String(option_a).trim() : existing.option_a,
        option_b !== undefined ? String(option_b).trim() : existing.option_b,
        option_c !== undefined ? String(option_c).trim() : existing.option_c,
        option_d !== undefined ? String(option_d).trim() : existing.option_d,
        ans,
        quick_note !== undefined ? String(quick_note || '').trim() : existing.quick_note,
        id
      ]
    );

    await logAdminActivity(req.cuetUser, {
      actionType: 'mcq_updated',
      affectedRecord: `mcq:#${id}`,
      previousValue: existing,
      newValue: updated
    });
    return res.json({ question: updated });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.delete('/questions/:id', async (req, res) => {
  try {
    const id = toInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid question ID.' });
    const existing = await db.get(`SELECT * FROM cuet_questions WHERE id = $1 AND is_active = TRUE`, [id]);
    if (!existing) return res.status(404).json({ error: 'Question not found.' });

    // Soft-archive to preserve historical student attempts & snapshots
    await db.run(
      `UPDATE cuet_questions SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
      [id]
    );
    await logAdminActivity(req.cuetUser, {
      actionType: 'mcq_deleted',
      affectedRecord: `mcq:#${id}`,
      previousValue: { id: existing.id, question_text: existing.question_text }
    });
    return res.json({ deleted: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 6. EXCEL MCQ UPLOAD (Template, Preview/Validation, Duplicate Check, Import, History)
// =========================================================================
router.get('/mcq-excel/template', (req, res) => {
  try {
    const sampleRows = [
      {
        'Unit Number / Unit Name': '1',
        'Question': 'Which method of social work deals directly with helping individuals solve personal adjustment problems?',
        'Option A': 'Social Case Work',
        'Option B': 'Community Organization',
        'Option C': 'Social Action',
        'Option D': 'Social Welfare Administration',
        'Correct Answer': 'A',
        'Quick Note': 'Social Case Work focuses on individual-level psychosocial intervention.'
      },
      {
        'Unit Number / Unit Name': 'Introduction to Social Work',
        'Question': 'Who proposed the problem-solving model in Social Case Work?',
        'Option A': 'Mary Richmond',
        'Option B': 'Helen Harris Perlman',
        'Option C': 'Grace Coyle',
        'Option D': 'Murray Ross',
        'Correct Answer': 'B',
        'Quick Note': 'Helen Harris Perlman formulated the 4 Ps (Person, Problem, Place, Process).'
      }
    ];
    const ws = XLSX.utils.json_to_sheet(sampleRows);
    ws['!cols'] = [
      { wch: 26 },
      { wch: 52 },
      { wch: 24 },
      { wch: 24 },
      { wch: 24 },
      { wch: 24 },
      { wch: 16 },
      { wch: 44 }
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'MCQs_Template');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

    res.setHeader('Content-Disposition', 'attachment; filename="CUET_MCQ_Upload_Template.xlsx"');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(buf);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

function pickColumn(row, candidates) {
  const keys = Object.keys(row || {});
  for (const cand of candidates) {
    const match = keys.find((k) => k.trim().toLowerCase() === cand.toLowerCase());
    if (match !== undefined) return row[match];
  }
  return '';
}

async function analyzeMcqExcel({ subjectId, targetUnitId = null, fileBase64, importMode = 'add_only' }) {
  const subject = await db.get(`SELECT * FROM cuet_subjects WHERE id = $1`, [subjectId]);
  if (!subject) throw new Error('Selected subject not found.');

  const units = await db.all(
    `SELECT id, unit_number, name FROM cuet_units WHERE subject_id = $1 ORDER BY sort_order ASC, unit_number ASC`,
    [subjectId]
  );
  if (!units.length) {
    throw new Error(`No units exist under subject "${subject.name}". Please create units before uploading Excel MCQs.`);
  }

  let fixedTargetUnit = null;
  if (targetUnitId) {
    fixedTargetUnit = units.find((u) => u.id === targetUnitId) || null;
    if (!fixedTargetUnit) {
      throw new Error(`Selected Target Unit does not belong to subject "${subject.name}".`);
    }
  }

  const base64Clean = String(fileBase64 || '').replace(/^data:[^;]+;base64,/, '');
  const buffer = Buffer.from(base64Clean, 'base64');
  if (!buffer.length) throw new Error('Uploaded file is empty or invalid base64.');

  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const firstSheet = workbook.SheetNames[0];
  if (!firstSheet) throw new Error('Excel workbook has no sheets.');

  const rawRows = XLSX.utils.sheet_to_json(workbook.Sheets[firstSheet], { defval: '' });
  if (!rawRows.length) throw new Error('Excel sheet contains no data rows.');

  // Lookup existing active normalized questions if add_only
  const existingSet = new Set();
  if (importMode !== 'replace_all') {
    const existingRows = await db.all(
      `SELECT unit_id, normalized_text FROM cuet_questions WHERE subject_id = $1 AND is_active = TRUE`,
      [subjectId]
    );
    existingRows.forEach((r) => existingSet.add(`${r.unit_id}::${r.normalized_text}`));
  }

  const seenInFile = new Map(); // key: `${unit_id}::${normText}` -> rowNum
  const previewRows = [];
  const validRows = [];
  const errorRows = [];
  const duplicateRows = [];

  rawRows.forEach((row, idx) => {
    const rowNumber = idx + 2; // Excel 1-indexed header at row 1
    const unitInput = String(pickColumn(row, ['Unit Number / Unit Name', 'Unit', 'Unit Number', 'Unit Name'])).trim();
    const questionText = String(pickColumn(row, ['Question', 'Question Text'])).trim();
    const optionA = String(pickColumn(row, ['Option A', 'A'])).trim();
    const optionB = String(pickColumn(row, ['Option B', 'B'])).trim();
    const optionC = String(pickColumn(row, ['Option C', 'C'])).trim();
    const optionD = String(pickColumn(row, ['Option D', 'D'])).trim();
    let correctAns = String(pickColumn(row, ['Correct Answer', 'Answer', 'Correct Option'])).trim().toUpperCase();
    if (correctAns.startsWith('OPTION ')) correctAns = correctAns.slice(7).trim();
    const quickNote = String(pickColumn(row, ['Quick Note', 'QuickNote', 'Note'])).trim();

    // Match Target Unit selector override OR Excel Unit Number / Unit Name column
    let matchedUnit = fixedTargetUnit || null;
    if (!matchedUnit && unitInput) {
      const numMatch = unitInput.match(/^(?:unit\s*)?(\d+)$/i);
      if (numMatch) {
        const uNum = parseInt(numMatch[1], 10);
        matchedUnit = units.find((u) => u.unit_number === uNum);
      }
      if (!matchedUnit) {
        const low = unitInput.toLowerCase();
        matchedUnit = units.find((u) => u.name.trim().toLowerCase() === low);
      }
    }

    const rowErrors = [];
    if (!fixedTargetUnit && !unitInput) rowErrors.push('Missing Unit Number / Unit Name');
    else if (!matchedUnit) rowErrors.push(`Unit "${unitInput}" does not exist in ${subject.name}`);
    if (!questionText) rowErrors.push('Missing Question text');
    if (!optionA || !optionB || !optionC || !optionD) rowErrors.push('All 4 options (A, B, C, D) are required');
    if (!['A', 'B', 'C', 'D'].includes(correctAns)) rowErrors.push(`Invalid Correct Answer "${correctAns}" (must be A, B, C, or D)`);

    let isDuplicate = false;
    let duplicateReason = '';
    const normText = normalizeQuestionText(questionText);

    if (!rowErrors.length && matchedUnit) {
      const key = `${matchedUnit.id}::${normText}`;
      if (seenInFile.has(key)) {
        isDuplicate = true;
        duplicateReason = `Duplicate of row ${seenInFile.get(key)} in uploaded file`;
      } else if (existingSet.has(key)) {
        isDuplicate = true;
        duplicateReason = `Duplicate of an existing question in ${subject.name} / ${matchedUnit.name}`;
      } else {
        seenInFile.set(key, rowNumber);
      }
    }

    const parsedItem = {
      rowNumber,
      unit_input: unitInput,
      unit_id: matchedUnit ? matchedUnit.id : null,
      unit_name: matchedUnit ? `Unit ${matchedUnit.unit_number}: ${matchedUnit.name}` : '',
      question_text: questionText,
      normalized_text: normText,
      option_a: optionA,
      option_b: optionB,
      option_c: optionC,
      option_d: optionD,
      correct_option: correctAns,
      quick_note: quickNote,
      status: rowErrors.length ? 'invalid' : (isDuplicate ? 'duplicate' : 'valid'),
      reason: rowErrors.length ? rowErrors.join('; ') : duplicateReason
    };

    previewRows.push(parsedItem);
    if (rowErrors.length) {
      errorRows.push({ rowNumber, reason: rowErrors.join('; '), question_text: questionText });
    } else if (isDuplicate) {
      duplicateRows.push({ rowNumber, reason: duplicateReason, question_text: questionText });
    } else {
      validRows.push(parsedItem);
    }
  });

  return {
    subject,
    totalRows: rawRows.length,
    validCount: validRows.length,
    failedCount: errorRows.length,
    duplicateCount: duplicateRows.length,
    validRows,
    errorRows,
    duplicateRows,
    previewRows
  };
}

router.post('/mcq-excel/preview', async (req, res) => {
  try {
    const { subject_id, target_unit_id = null, file_base64, import_mode = 'add_only' } = req.body || {};
    const subjId = toInt(subject_id);
    const unitId = toInt(target_unit_id);
    if (!subjId || !file_base64) {
      return res.status(400).json({ error: 'Subject ID and Excel file are required.' });
    }
    const analysis = await analyzeMcqExcel({
      subjectId: subjId,
      targetUnitId: unitId,
      fileBase64: file_base64,
      importMode: import_mode === 'replace_all' ? 'replace_all' : 'add_only'
    });
    return res.json({
      subject_name: analysis.subject.name,
      totalRows: analysis.totalRows,
      validCount: analysis.validCount,
      failedCount: analysis.failedCount,
      duplicateCount: analysis.duplicateCount,
      errorRows: analysis.errorRows,
      duplicateRows: analysis.duplicateRows,
      previewRows: analysis.previewRows.slice(0, 200)
    });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

router.post('/mcq-excel/import', async (req, res) => {
  try {
    const {
      subject_id,
      target_unit_id = null,
      file_name = 'upload.xlsx',
      file_base64,
      import_mode = 'add_only',
      validation_mode = 'strict',
      confirm_replace = false
    } = req.body || {};

    const subjId = toInt(subject_id);
    const unitId = toInt(target_unit_id);
    const cleanImportMode = import_mode === 'replace_all' ? 'replace_all' : 'add_only';
    const cleanValidationMode = validation_mode === 'partial' ? 'partial' : 'strict';

    if (!subjId || !file_base64) {
      return res.status(400).json({ error: 'Subject ID and Excel file are required.' });
    }
    if (cleanImportMode === 'replace_all' && !confirm_replace) {
      return res.status(400).json({ error: 'Explicit confirmation is required before replacing all MCQs for this subject.' });
    }

    const analysis = await analyzeMcqExcel({
      subjectId: subjId,
      targetUnitId: unitId,
      fileBase64: file_base64,
      importMode: cleanImportMode
    });

    const combinedProblems = [...analysis.errorRows, ...analysis.duplicateRows];

    if (cleanValidationMode === 'strict' && combinedProblems.length > 0) {
      await db.run(
        `INSERT INTO cuet_excel_upload_history
         (subject_id, subject_name, file_name, uploaded_by_id, uploaded_by_name, import_mode, validation_mode, total_rows, successful_rows, failed_rows, duplicate_rows, status, error_details)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9, $10, 'rejected_strict', $11::jsonb)`,
        [
          subjId,
          analysis.subject.name,
          String(file_name).slice(0, 250),
          String(req.cuetUser.id),
          req.cuetUser.username,
          cleanImportMode,
          cleanValidationMode,
          analysis.totalRows,
          analysis.failedCount,
          analysis.duplicateCount,
          JSON.stringify(combinedProblems.slice(0, 200))
        ]
      );
      return res.status(400).json({
        error: `Strict validation failed: ${analysis.failedCount} invalid row(s) and ${analysis.duplicateCount} duplicate row(s) found. No rows were imported.`,
        totalRows: analysis.totalRows,
        validCount: analysis.validCount,
        failedCount: analysis.failedCount,
        duplicateCount: analysis.duplicateCount,
        errorRows: analysis.errorRows,
        duplicateRows: analysis.duplicateRows
      });
    }

    if (analysis.validCount === 0) {
      return res.status(400).json({
        error: 'No valid non-duplicate rows available to import.',
        errorRows: analysis.errorRows,
        duplicateRows: analysis.duplicateRows
      });
    }

    await db.transaction(async (client) => {
      if (cleanImportMode === 'replace_all') {
        // Soft-archive existing questions (unit-scoped if target_unit_id chosen, else whole subject)
        if (unitId) {
          await client.query(
            `UPDATE cuet_questions SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP WHERE subject_id = $1 AND unit_id = $2 AND is_active = TRUE`,
            [subjId, unitId]
          );
        } else {
          await client.query(
            `UPDATE cuet_questions SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP WHERE subject_id = $1 AND is_active = TRUE`,
            [subjId]
          );
        }
      }

      // High-speed chunked UNNEST batch insert (hundreds of MCQs per single DB roundtrip)
      const BATCH_SIZE = 500;
      for (let i = 0; i < analysis.validRows.length; i += BATCH_SIZE) {
        const chunk = analysis.validRows.slice(i, i + BATCH_SIZE);
        await client.query(
          `INSERT INTO cuet_questions
           (subject_id, unit_id, question_text, normalized_text, option_a, option_b, option_c, option_d, correct_option, quick_note, is_active)
           SELECT $1::int, uid, qtxt, ntxt, oa, ob, oc, od, corr, qnote, TRUE
           FROM UNNEST($2::int[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[])
             AS t(uid, qtxt, ntxt, oa, ob, oc, od, corr, qnote)`,
          [
            subjId,
            chunk.map((q) => q.unit_id),
            chunk.map((q) => q.question_text),
            chunk.map((q) => q.normalized_text),
            chunk.map((q) => q.option_a),
            chunk.map((q) => q.option_b),
            chunk.map((q) => q.option_c),
            chunk.map((q) => q.option_d),
            chunk.map((q) => q.correct_option),
            chunk.map((q) => q.quick_note || '')
          ]
        );
      }

      const finalStatus = combinedProblems.length > 0 ? 'partial_success' : 'success';
      await client.query(
        `INSERT INTO cuet_excel_upload_history
         (subject_id, subject_name, file_name, uploaded_by_id, uploaded_by_name, import_mode, validation_mode, total_rows, successful_rows, failed_rows, duplicate_rows, status, error_details)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)`,
        [
          subjId,
          analysis.subject.name,
          String(file_name).slice(0, 250),
          String(req.cuetUser.id),
          req.cuetUser.username,
          cleanImportMode,
          cleanValidationMode,
          analysis.totalRows,
          analysis.validCount,
          analysis.failedCount,
          analysis.duplicateCount,
          finalStatus,
          JSON.stringify(combinedProblems.slice(0, 200))
        ]
      );
    });

    void Promise.all([
      logAdminActivity(req.cuetUser, {
        actionType: 'excel_uploaded',
        affectedRecord: `excel:${analysis.subject.name}/${file_name}`,
        newValue: {
          import_mode: cleanImportMode,
          validation_mode: cleanValidationMode,
          total_rows: analysis.totalRows,
          imported: analysis.validCount,
          failed: analysis.failedCount,
          duplicates: analysis.duplicateCount
        }
      }),
      notifyAssignedStudents({
        subjectId: subjId,
        type: 'mcq_added',
        title: `${analysis.validCount} New MCQs Added to ${analysis.subject.name}`,
        message: `${analysis.validCount} practice questions were imported for ${analysis.subject.name}.`,
        linkTarget: { view: 'subject', subject_id: subjId }
      })
    ]).catch(() => {});

    return res.json({
      success: true,
      subject_name: analysis.subject.name,
      import_mode: cleanImportMode,
      validation_mode: cleanValidationMode,
      totalRows: analysis.totalRows,
      importedCount: analysis.validCount,
      failedCount: analysis.failedCount,
      duplicateCount: analysis.duplicateCount,
      errorRows: analysis.errorRows,
      duplicateRows: analysis.duplicateRows
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/mcq-excel/history', async (req, res) => {
  try {
    const history = await db.all(`
      SELECT id, subject_id, subject_name, file_name, uploaded_by_name, import_mode, validation_mode,
             total_rows, successful_rows, failed_rows, duplicate_rows, status, error_details, created_at
      FROM cuet_excel_upload_history
      ORDER BY created_at DESC
      LIMIT 100
    `);
    return res.json({ history });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 7. NOTES MANAGEMENT (PDF Upload & Text Notes)
// =========================================================================
router.get('/notes', async (req, res) => {
  try {
    const subjectId = toInt(req.query.subject_id);
    const unitId = toInt(req.query.unit_id);
    const params = [];
    let where = 'WHERE 1=1';
    if (subjectId) {
      params.push(subjectId);
      where += ` AND n.subject_id = $${params.length}`;
    }
    if (unitId) {
      params.push(unitId);
      where += ` AND n.unit_id = $${params.length}`;
    }
    const notes = await db.all(`
      SELECT n.id, n.subject_id, n.unit_id, n.title, n.note_type, n.pdf_filename, n.file_size,
             n.created_by_name, n.created_at, n.updated_at,
             s.name AS subject_name, u.name AS unit_name, u.unit_number,
             COALESCE(nt.total_views, 0)::int AS total_views,
             COALESCE(nt.total_downloads, 0)::int AS total_downloads
      FROM cuet_notes n
      JOIN cuet_subjects s ON s.id = n.subject_id
      JOIN cuet_units u ON u.id = n.unit_id
      LEFT JOIN (
        SELECT note_id, SUM(view_count)::int AS total_views, SUM(download_count)::int AS total_downloads
        FROM cuet_note_tracking
        GROUP BY note_id
      ) nt ON nt.note_id = n.id
      ${where}
      ORDER BY n.updated_at DESC, n.id DESC
    `, params);
    return res.json({ notes });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/notes/:id', async (req, res) => {
  try {
    const id = toInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid note ID.' });
    const note = await db.get(`
      SELECT n.id, n.subject_id, n.unit_id, n.title, n.note_type, n.content_html,
             n.pdf_filename, n.file_size, n.created_by_name, n.created_at, n.updated_at,
             s.name AS subject_name, u.name AS unit_name
      FROM cuet_notes n
      JOIN cuet_subjects s ON s.id = n.subject_id
      JOIN cuet_units u ON u.id = n.unit_id
      WHERE n.id = $1
    `, [id]);
    if (!note) return res.status(404).json({ error: 'Note not found.' });
    return res.json({ note });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/notes/:id/pdf', async (req, res) => {
  try {
    const id = toInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid note ID.' });
    const note = await db.get(`SELECT title, note_type, pdf_filename, pdf_data_base64 FROM cuet_notes WHERE id = $1`, [id]);
    if (!note || note.note_type !== 'pdf' || !note.pdf_data_base64) {
      return res.status(404).json({ error: 'PDF file not found.' });
    }
    const cleanB64 = note.pdf_data_base64.replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(cleanB64, 'base64');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${(note.pdf_filename || 'note.pdf').replace(/"/g, '')}"`);
    return res.send(buf);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/notes', async (req, res) => {
  try {
    const {
      subject_id,
      unit_id,
      title,
      note_type,
      content_html = '',
      pdf_filename = '',
      pdf_data_base64 = ''
    } = req.body || {};

    const subjId = toInt(subject_id);
    const uId = toInt(unit_id);
    if (!subjId || !uId || !title || !['pdf', 'text'].includes(note_type)) {
      return res.status(400).json({ error: 'Subject, Unit, Title, and valid note_type (pdf or text) are required.' });
    }
    const unit = await db.get(`SELECT u.*, s.name AS subject_name FROM cuet_units u JOIN cuet_subjects s ON s.id = u.subject_id WHERE u.id = $1 AND u.subject_id = $2`, [uId, subjId]);
    if (!unit) return res.status(404).json({ error: 'Unit does not belong to selected Subject.' });

    let fileSize = 0;
    let cleanB64 = '';
    if (note_type === 'pdf') {
      cleanB64 = String(pdf_data_base64 || '').replace(/^data:[^;]+;base64,/, '');
      if (!cleanB64) return res.status(400).json({ error: 'PDF file upload is required for PDF notes.' });
      fileSize = Buffer.from(cleanB64, 'base64').length;
    } else if (!String(content_html || '').trim()) {
      return res.status(400).json({ error: 'Note text content cannot be empty.' });
    }

    const created = await db.get(
      `INSERT INTO cuet_notes
       (subject_id, unit_id, title, note_type, content_html, pdf_filename, pdf_data_base64, file_size, created_by_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, subject_id, unit_id, title, note_type, pdf_filename, file_size, created_by_name, created_at`,
      [
        subjId,
        uId,
        String(title).trim(),
        note_type,
        note_type === 'text' ? String(content_html) : '',
        note_type === 'pdf' ? String(pdf_filename || 'notes.pdf') : '',
        note_type === 'pdf' ? cleanB64 : null,
        fileSize,
        req.cuetUser.username
      ]
    );

    await logAdminActivity(req.cuetUser, {
      actionType: 'notes_uploaded',
      affectedRecord: `note:${unit.subject_name}/${unit.name}/${created.title}`,
      newValue: created
    });
    await notifyAssignedStudents({
      subjectId: subjId,
      type: 'note_added',
      title: `New Study Note Added (${unit.subject_name})`,
      message: `"${created.title}" (${note_type.toUpperCase()}) is now available in Unit ${unit.unit_number}: ${unit.name}.`,
      linkTarget: { view: 'notes', subject_id: subjId, unit_id: uId, note_id: created.id }
    });

    return res.status(201).json({ note: created });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.put('/notes/:id', async (req, res) => {
  try {
    const id = toInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid note ID.' });
    const existing = await db.get(`SELECT * FROM cuet_notes WHERE id = $1`, [id]);
    if (!existing) return res.status(404).json({ error: 'Note not found.' });

    const { title, subject_id, unit_id, content_html, pdf_filename, pdf_data_base64 } = req.body || {};
    const subjId = toInt(subject_id) || existing.subject_id;
    const uId = toInt(unit_id) || existing.unit_id;

    let cleanB64 = existing.pdf_data_base64;
    let fileSize = existing.file_size;
    let pdfName = existing.pdf_filename;

    if (existing.note_type === 'pdf' && pdf_data_base64) {
      cleanB64 = String(pdf_data_base64).replace(/^data:[^;]+;base64,/, '');
      fileSize = Buffer.from(cleanB64, 'base64').length;
      if (pdf_filename) pdfName = String(pdf_filename);
    }

    const updated = await db.get(
      `UPDATE cuet_notes
       SET subject_id = $1, unit_id = $2, title = $3, content_html = $4,
           pdf_filename = $5, pdf_data_base64 = $6, file_size = $7, updated_at = CURRENT_TIMESTAMP
       WHERE id = $8
       RETURNING id, subject_id, unit_id, title, note_type, pdf_filename, file_size, updated_at`,
      [
        subjId,
        uId,
        title !== undefined ? String(title).trim() : existing.title,
        existing.note_type === 'text' && content_html !== undefined ? String(content_html) : existing.content_html,
        pdfName,
        cleanB64,
        fileSize,
        id
      ]
    );

    await logAdminActivity(req.cuetUser, {
      actionType: 'notes_updated',
      affectedRecord: `note:${updated.title}`,
      previousValue: { id: existing.id, title: existing.title },
      newValue: updated
    });
    return res.json({ note: updated });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.delete('/notes/:id', async (req, res) => {
  try {
    const id = toInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid note ID.' });
    const existing = await db.get(`SELECT id, title, note_type, subject_id, unit_id FROM cuet_notes WHERE id = $1`, [id]);
    if (!existing) return res.status(404).json({ error: 'Note not found.' });

    await db.run(`DELETE FROM cuet_notes WHERE id = $1`, [id]);
    await logAdminActivity(req.cuetUser, {
      actionType: 'notes_deleted',
      affectedRecord: `note:${existing.title}`,
      previousValue: existing
    });
    return res.json({ deleted: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 8. MOCK TEST CONFIGURATION
// =========================================================================
router.get('/mock-tests', async (req, res) => {
  try {
    const tests = await db.all(`
      SELECT mt.*, s.name AS subject_name,
             COALESCE(qagg.available_questions, 0)::int AS available_questions,
             COALESCE(aagg.attempts_count, 0)::int AS attempts_count
      FROM cuet_mock_tests mt
      JOIN cuet_subjects s ON s.id = mt.subject_id
      LEFT JOIN (
        SELECT subject_id, COUNT(*)::int AS available_questions
        FROM cuet_questions WHERE is_active = TRUE GROUP BY subject_id
      ) qagg ON qagg.subject_id = mt.subject_id
      LEFT JOIN (
        SELECT mock_test_id, COUNT(*)::int AS attempts_count
        FROM cuet_mock_test_attempts WHERE status = 'completed' GROUP BY mock_test_id
      ) aagg ON aagg.mock_test_id = mt.id
      ORDER BY mt.created_at DESC, mt.id DESC
    `);
    return res.json({ mockTests: tests });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/mock-tests', async (req, res) => {
  try {
    const {
      name,
      subject_id,
      question_count = 25,
      marks_per_correct = 1,
      negative_marks_per_wrong = 0,
      is_timed = true,
      time_limit_minutes = 30,
      randomize_questions = true,
      randomize_options = true,
      auto_submit_on_timeout = true,
      is_available = true
    } = req.body || {};

    const subjId = toInt(subject_id);
    const qCount = Math.max(1, parseInt(question_count, 10) || 25);
    const posMarks = round2(marks_per_correct);
    const negMarks = round2(negative_marks_per_wrong);
    const timeLimit = is_timed ? Math.max(1, parseInt(time_limit_minutes, 10) || 30) : 0;

    if (!name || !String(name).trim() || !subjId) {
      return res.status(400).json({ error: 'Test Name and Subject are required.' });
    }
    if (!Number.isFinite(posMarks) || posMarks <= 0) {
      return res.status(400).json({ error: 'Marks for each correct answer must be greater than 0.' });
    }
    if (!Number.isFinite(negMarks) || negMarks < 0) {
      return res.status(400).json({ error: 'Negative marks for each wrong answer cannot be negative.' });
    }
    const subject = await db.get(`SELECT id, name FROM cuet_subjects WHERE id = $1`, [subjId]);
    if (!subject) return res.status(404).json({ error: 'Subject not found.' });

    const created = await db.get(
      `INSERT INTO cuet_mock_tests
       (name, subject_id, question_count, marks_per_correct, negative_marks_per_wrong, is_timed, time_limit_minutes, randomize_questions, randomize_options, auto_submit_on_timeout, is_available)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING *`,
      [
        String(name).trim(),
        subjId,
        qCount,
        posMarks,
        negMarks,
        Boolean(is_timed),
        timeLimit,
        Boolean(randomize_questions),
        Boolean(randomize_options),
        Boolean(auto_submit_on_timeout),
        Boolean(is_available)
      ]
    );

    await logAdminActivity(req.cuetUser, {
      actionType: 'mock_test_created',
      affectedRecord: `mock_test:${created.name}`,
      newValue: created
    });
    if (created.is_available) {
      await notifyAssignedStudents({
        subjectId: subjId,
        type: 'mock_test_available',
        title: `New Mock Test Available: ${created.name}`,
        message: `Mock test "${created.name}" (${subject.name}) is now open for attempts.`,
        linkTarget: { view: 'mock_tests', subject_id: subjId, mock_test_id: created.id }
      });
    }
    return res.status(201).json({ mockTest: created });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.put('/mock-tests/:id', async (req, res) => {
  try {
    const id = toInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid mock test ID.' });
    const existing = await db.get(`SELECT * FROM cuet_mock_tests WHERE id = $1`, [id]);
    if (!existing) return res.status(404).json({ error: 'Mock test not found.' });

    const {
      name,
      subject_id,
      question_count,
      marks_per_correct,
      negative_marks_per_wrong,
      is_timed,
      time_limit_minutes,
      randomize_questions,
      randomize_options,
      auto_submit_on_timeout,
      is_available
    } = req.body || {};

    const posMarks = marks_per_correct !== undefined ? round2(marks_per_correct) : Number(existing.marks_per_correct || 1);
    const negMarks = negative_marks_per_wrong !== undefined ? round2(negative_marks_per_wrong) : Number(existing.negative_marks_per_wrong || 0);
    if (!Number.isFinite(posMarks) || posMarks <= 0) {
      return res.status(400).json({ error: 'Marks for each correct answer must be greater than 0.' });
    }
    if (!Number.isFinite(negMarks) || negMarks < 0) {
      return res.status(400).json({ error: 'Negative marks for each wrong answer cannot be negative.' });
    }

    const cleanIsTimed = is_timed !== undefined ? Boolean(is_timed) : existing.is_timed;
    const updated = await db.get(
      `UPDATE cuet_mock_tests
       SET name = $1, subject_id = $2, question_count = $3, marks_per_correct = $4, negative_marks_per_wrong = $5,
           is_timed = $6, time_limit_minutes = $7,
           randomize_questions = $8, randomize_options = $9, auto_submit_on_timeout = $10,
           is_available = $11, updated_at = CURRENT_TIMESTAMP
       WHERE id = $12
       RETURNING *`,
      [
        name !== undefined ? String(name).trim() : existing.name,
        toInt(subject_id) || existing.subject_id,
        Math.max(1, parseInt(question_count, 10) || existing.question_count),
        posMarks,
        negMarks,
        cleanIsTimed,
        cleanIsTimed ? Math.max(1, parseInt(time_limit_minutes, 10) || existing.time_limit_minutes || 30) : 0,
        randomize_questions !== undefined ? Boolean(randomize_questions) : existing.randomize_questions,
        randomize_options !== undefined ? Boolean(randomize_options) : existing.randomize_options,
        auto_submit_on_timeout !== undefined ? Boolean(auto_submit_on_timeout) : existing.auto_submit_on_timeout,
        is_available !== undefined ? Boolean(is_available) : existing.is_available,
        id
      ]
    );

    await logAdminActivity(req.cuetUser, {
      actionType: 'mock_test_settings_changed',
      affectedRecord: `mock_test:${updated.name}`,
      previousValue: existing,
      newValue: updated
    });
    return res.json({ mockTest: updated });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.delete('/mock-tests/:id', async (req, res) => {
  try {
    const id = toInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid mock test ID.' });
    const existing = await db.get(`SELECT * FROM cuet_mock_tests WHERE id = $1`, [id]);
    if (!existing) return res.status(404).json({ error: 'Mock test not found.' });
    await db.run(`DELETE FROM cuet_mock_tests WHERE id = $1`, [id]);
    await logAdminActivity(req.cuetUser, {
      actionType: 'mock_test_deleted',
      affectedRecord: `mock_test:${existing.name}`,
      previousValue: existing
    });
    return res.json({ deleted: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 9. ADMIN PERFORMANCE REPORTS + EXCEL / PDF EXPORT + PROGRESS RESET
// =========================================================================
async function buildAdminReportData(query) {
  const studentId = toInt(query.student_id);
  const subjectId = toInt(query.subject_id);
  const unitId = toInt(query.unit_id);
  const dateFrom = query.date_from ? String(query.date_from).trim() : '';
  const dateTo = query.date_to ? String(query.date_to).trim() : '';
  const activityType = query.activity_type ? String(query.activity_type).trim() : '';
  const statusFilter = ['active', 'inactive'].includes(query.status) ? query.status : '';

  const stParams = [];
  let stWhere = `WHERE u.role = 'cuet_student'`;
  if (studentId) {
    stParams.push(studentId);
    stWhere += ` AND u.id = $${stParams.length}`;
  }
  if (statusFilter) {
    stParams.push(statusFilter);
    stWhere += ` AND u.status = $${stParams.length}`;
  }
  if (subjectId) {
    stParams.push(subjectId);
    stWhere += ` AND (u.assign_all_subjects = TRUE OR EXISTS (SELECT 1 FROM cuet_student_subjects ss WHERE ss.student_id = u.id AND ss.subject_id = $${stParams.length}))`;
  }

  // Practice attempts filter conditions
  const paConds = [];
  const paParams = [];
  if (studentId) { paParams.push(studentId); paConds.push(`pa.student_id = $${paParams.length}`); }
  if (subjectId) { paParams.push(subjectId); paConds.push(`pa.subject_id = $${paParams.length}`); }
  if (unitId) { paParams.push(unitId); paConds.push(`pa.unit_id = $${paParams.length}`); }
  if (dateFrom) { paParams.push(dateFrom); paConds.push(`pa.answered_at >= $${paParams.length}::date`); }
  if (dateTo) { paParams.push(dateTo); paConds.push(`pa.answered_at < ($${paParams.length}::date + INTERVAL '1 day')`); }
  const paWhere = paConds.length ? `WHERE ${paConds.join(' AND ')}` : '';

  // Mock attempts filter conditions
  const maConds = [`mta.status = 'completed'`];
  const maParams = [];
  if (studentId) { maParams.push(studentId); maConds.push(`mta.student_id = $${maParams.length}`); }
  if (subjectId) { maParams.push(subjectId); maConds.push(`mta.subject_id = $${maParams.length}`); }
  if (dateFrom) { maParams.push(dateFrom); maConds.push(`mta.submitted_at >= $${maParams.length}::date`); }
  if (dateTo) { maParams.push(dateTo); maConds.push(`mta.submitted_at < ($${maParams.length}::date + INTERVAL '1 day')`); }
  const maWhere = `WHERE ${maConds.join(' AND ')}`;

  const actConds = [];
  const actParams = [];
  if (studentId) { actParams.push(studentId); actConds.push(`l.student_id = $${actParams.length}`); }
  if (subjectId) { actParams.push(subjectId); actConds.push(`l.subject_id = $${actParams.length}`); }
  if (unitId) { actParams.push(unitId); actConds.push(`l.unit_id = $${actParams.length}`); }
  if (activityType) { actParams.push(activityType); actConds.push(`l.activity_type = $${actParams.length}`); }
  if (dateFrom) { actParams.push(dateFrom); actConds.push(`l.created_at >= $${actParams.length}::date`); }
  if (dateTo) { actParams.push(dateTo); actConds.push(`l.created_at < ($${actParams.length}::date + INTERVAL '1 day')`); }
  const actWhere = actConds.length ? `WHERE ${actConds.join(' AND ')}` : '';

  const [students, subjectPerformance, unitPerformance, practiceHistory, mockHistory, recentActivities] = await Promise.all([
    db.all(`
      SELECT u.id, u.full_name, u.username, u.student_id_number, u.status, u.last_active_at,
             COALESCE(pa.total_mcq_attempts, 0)::int AS total_mcq_attempts,
             COALESCE(pa.correct_mcq_attempts, 0)::int AS correct_mcq_attempts,
             COALESCE(ma.total_mock_tests, 0)::int AS total_mock_tests,
             COALESCE(ma.avg_mock_accuracy, 0)::numeric(5,1) AS avg_mock_accuracy,
             COALESCE(um.mastered_questions, 0)::int AS mastered_questions
      FROM cuet_users u
      LEFT JOIN (
        SELECT student_id,
               COUNT(*)::int AS total_mcq_attempts,
               COUNT(*) FILTER (WHERE is_correct = TRUE)::int AS correct_mcq_attempts
        FROM cuet_practice_attempts
        GROUP BY student_id
      ) pa ON pa.student_id = u.id
      LEFT JOIN (
        SELECT student_id,
               COUNT(*)::int AS total_mock_tests,
               ROUND(AVG(accuracy), 1) AS avg_mock_accuracy
        FROM cuet_mock_test_attempts
        WHERE status = 'completed'
        GROUP BY student_id
      ) ma ON ma.student_id = u.id
      LEFT JOIN (
        SELECT student_id, COUNT(*)::int AS mastered_questions
        FROM cuet_unit_mastery
        GROUP BY student_id
      ) um ON um.student_id = u.id
      ${stWhere}
      ORDER BY u.full_name ASC
    `, stParams),
    db.all(`
      SELECT s.id, s.name, s.is_enabled,
             COALESCE(uagg.total_units, 0)::int AS total_units,
             COALESCE(qagg.total_questions, 0)::int AS total_questions,
             COALESCE(pa.attempts_count, 0)::int AS attempts_count,
             COALESCE(pa.correct_count, 0)::int AS correct_count,
             COALESCE(ma.mock_attempts, 0)::int AS mock_attempts
      FROM cuet_subjects s
      LEFT JOIN (SELECT subject_id, COUNT(*)::int AS total_units FROM cuet_units GROUP BY subject_id) uagg ON uagg.subject_id = s.id
      LEFT JOIN (SELECT subject_id, COUNT(*)::int AS total_questions FROM cuet_questions WHERE is_active = TRUE GROUP BY subject_id) qagg ON qagg.subject_id = s.id
      LEFT JOIN (
        SELECT subject_id,
               COUNT(*)::int AS attempts_count,
               COUNT(*) FILTER (WHERE is_correct = TRUE)::int AS correct_count
        FROM cuet_practice_attempts
        GROUP BY subject_id
      ) pa ON pa.subject_id = s.id
      LEFT JOIN (
        SELECT subject_id, COUNT(*)::int AS mock_attempts
        FROM cuet_mock_test_attempts
        WHERE status = 'completed'
        GROUP BY subject_id
      ) ma ON ma.subject_id = s.id
      ${subjectId ? `WHERE s.id = $1` : ''}
      ORDER BY s.sort_order ASC, s.id ASC
    `, subjectId ? [subjectId] : []),
    db.all(`
      SELECT u.id, u.subject_id, s.name AS subject_name, u.unit_number, u.name AS unit_name, u.is_enabled,
             COALESCE(qagg.total_questions, 0)::int AS total_questions,
             COALESCE(pa.attempts_count, 0)::int AS attempts_count,
             COALESCE(pa.correct_count, 0)::int AS correct_count,
             COALESCE(um.students_practicing, 0)::int AS students_practicing,
             COALESCE(um.mastered_count, 0)::int AS mastered_count
      FROM cuet_units u
      JOIN cuet_subjects s ON s.id = u.subject_id
      LEFT JOIN (SELECT unit_id, COUNT(*)::int AS total_questions FROM cuet_questions WHERE is_active = TRUE GROUP BY unit_id) qagg ON qagg.unit_id = u.id
      LEFT JOIN (
        SELECT unit_id,
               COUNT(*)::int AS attempts_count,
               COUNT(*) FILTER (WHERE is_correct = TRUE)::int AS correct_count
        FROM cuet_practice_attempts
        ${studentId ? `WHERE student_id = $1` : ''}
        GROUP BY unit_id
      ) pa ON pa.unit_id = u.id
      LEFT JOIN (
        SELECT unit_id,
               COUNT(DISTINCT student_id)::int AS students_practicing,
               COUNT(*) ${studentId ? `FILTER (WHERE student_id = $1)` : ''}::int AS mastered_count
        FROM cuet_unit_mastery
        GROUP BY unit_id
      ) um ON um.unit_id = u.id
      WHERE 1=1
        ${subjectId ? `AND u.subject_id = ${subjectId}` : ''}
        ${unitId ? `AND u.id = ${unitId}` : ''}
      ORDER BY s.sort_order ASC, u.sort_order ASC
    `, studentId ? [studentId] : []),
    db.all(`
      SELECT pa.id, pa.student_id, st.full_name AS student_name, st.username,
             s.name AS subject_name, u.name AS unit_name,
             pa.question_snapshot->>'question_text' AS question_text,
             pa.selected_option, pa.is_correct, pa.answered_at
      FROM cuet_practice_attempts pa
      JOIN cuet_users st ON st.id = pa.student_id
      LEFT JOIN cuet_subjects s ON s.id = pa.subject_id
      LEFT JOIN cuet_units u ON u.id = pa.unit_id
      ${paWhere}
      ORDER BY pa.answered_at DESC
      LIMIT 150
    `, paParams),
    db.all(`
      SELECT mta.id, mta.student_id, st.full_name AS student_name, st.username,
             s.name AS subject_name, mta.test_name, mta.total_questions,
             mta.correct_count, mta.wrong_count, mta.unanswered_count,
             mta.marks_per_correct, mta.negative_marks_per_wrong,
             mta.positive_marks_earned, mta.negative_marks_deducted,
             mta.total_possible_marks, mta.score, mta.accuracy, mta.timed_out,
             mta.started_at, mta.submitted_at
      FROM cuet_mock_test_attempts mta
      JOIN cuet_users st ON st.id = mta.student_id
      LEFT JOIN cuet_subjects s ON s.id = mta.subject_id
      ${maWhere}
      ORDER BY mta.submitted_at DESC NULLS LAST
      LIMIT 150
    `, maParams),
    db.all(`
      SELECT l.*, s.name AS subject_name, u.name AS unit_name
      FROM cuet_student_activity_logs l
      LEFT JOIN cuet_subjects s ON s.id = l.subject_id
      LEFT JOIN cuet_units u ON u.id = l.unit_id
      ${actWhere}
      ORDER BY l.created_at DESC
      LIMIT 100
    `, actParams)
  ]);

  return {
    students,
    subjectPerformance,
    unitPerformance,
    practiceHistory,
    mockHistory,
    recentActivities
  };
}

router.get('/reports', async (req, res) => {
  try {
    const report = await buildAdminReportData(req.query);
    return res.json(report);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/reports/export/excel', async (req, res) => {
  try {
    const report = await buildAdminReportData(req.query);
    const wb = XLSX.utils.book_new();

    const studentRows = report.students.map((s) => ({
      'Student Name': s.full_name,
      'Username': s.username,
      'Admission ID': s.student_id_number || '',
      'Status': s.status,
      'Practice Attempts': s.total_mcq_attempts,
      'Correct MCQs': s.correct_mcq_attempts,
      'Practice Accuracy (%)': s.total_mcq_attempts > 0 ? Number(((s.correct_mcq_attempts / s.total_mcq_attempts) * 100).toFixed(1)) : 0,
      'Mock Tests Taken': s.total_mock_tests,
      'Avg Mock Accuracy (%)': Number(s.avg_mock_accuracy || 0),
      'Mastered MCQs': s.mastered_questions
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(studentRows.length ? studentRows : [{ Info: 'No student records found' }]), 'Students');

    const subjectRows = report.subjectPerformance.map((sub) => ({
      'Subject': sub.name,
      'Enabled': sub.is_enabled ? 'Yes' : 'Locked',
      'Units': sub.total_units,
      'Active MCQs': sub.total_questions,
      'Practice Attempts': sub.attempts_count,
      'Practice Accuracy (%)': sub.attempts_count > 0 ? Number(((sub.correct_count / sub.attempts_count) * 100).toFixed(1)) : 0,
      'Mock Attempts': sub.mock_attempts
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(subjectRows.length ? subjectRows : [{ Info: 'No subject records' }]), 'Subjects');

    const mockRows = report.mockHistory.map((m) => ({
      'Student': m.student_name,
      'Subject': m.subject_name || '',
      'Test Name': m.test_name,
      'Final Score': Number(m.score || 0),
      'Total Marks': Number(m.total_possible_marks || m.total_questions || 0),
      'Total Questions': m.total_questions,
      'Correct': m.correct_count,
      'Positive Marks': Number(m.positive_marks_earned || 0),
      'Wrong': m.wrong_count,
      'Negative Marks': Number(m.negative_marks_deducted || 0),
      'Unanswered': m.unanswered_count,
      'Accuracy (%)': Number(m.accuracy || 0),
      'Submitted At': m.submitted_at ? new Date(m.submitted_at).toISOString() : ''
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(mockRows.length ? mockRows : [{ Info: 'No mock attempts' }]), 'Mock_Tests');

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Disposition', `attachment; filename="CUET_Performance_Report_${new Date().toISOString().slice(0, 10)}.xlsx"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(buf);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/reports/export/pdf', async (req, res) => {
  try {
    const report = await buildAdminReportData(req.query);
    const pdfDoc = await PDFDocument.create();
    const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

    let page = pdfDoc.addPage([595.28, 841.89]);
    let y = 795;

    const addHeader = (pg) => {
      pg.drawText('CUET LEARNING PLATFORM - STUDENT PERFORMANCE REPORT', {
        x: 40,
        y: 805,
        size: 13,
        font: fontBold,
        color: rgb(0.11, 0.24, 0.49)
      });
      pg.drawText(cleanPdfText(`Generated: ${new Date().toISOString().slice(0, 19).replace('T', ' ')} UTC`), {
        x: 40,
        y: 788,
        size: 9,
        font: fontRegular,
        color: rgb(0.4, 0.45, 0.5)
      });
      pg.drawLine({ start: { x: 40, y: 780 }, end: { x: 555, y: 780 }, thickness: 1, color: rgb(0.8, 0.85, 0.9) });
    };

    addHeader(page);
    y = 758;

    const writeLine = (text, opts = {}) => {
      if (y < 55) {
        page = pdfDoc.addPage([595.28, 841.89]);
        addHeader(page);
        y = 758;
      }
      page.drawText(cleanPdfText(text).slice(0, 95), {
        x: opts.x || 40,
        y,
        size: opts.size || 9.5,
        font: opts.bold ? fontBold : fontRegular,
        color: opts.color || rgb(0.15, 0.18, 0.22)
      });
      y -= opts.gap || 15;
    };

    writeLine('1. Student Performance Summary', { bold: true, size: 11, color: rgb(0.1, 0.25, 0.5), gap: 18 });
    if (!report.students.length) {
      writeLine('No students matched the selected filters.');
    } else {
      for (const s of report.students) {
        const acc = s.total_mcq_attempts > 0 ? ((s.correct_mcq_attempts / s.total_mcq_attempts) * 100).toFixed(1) : '0.0';
        writeLine(`${s.full_name} (@${s.username}) | Status: ${s.status} | Practice: ${s.correct_mcq_attempts}/${s.total_mcq_attempts} (${acc}%) | Mocks: ${s.total_mock_tests} (Avg ${s.avg_mock_accuracy}%)`);
      }
    }

    y -= 10;
    writeLine('2. Subject-wise Performance', { bold: true, size: 11, color: rgb(0.1, 0.25, 0.5), gap: 18 });
    for (const sub of report.subjectPerformance) {
      const acc = sub.attempts_count > 0 ? ((sub.correct_count / sub.attempts_count) * 100).toFixed(1) : '0.0';
      writeLine(`${sub.name} | Units: ${sub.total_units} | MCQs: ${sub.total_questions} | Attempts: ${sub.attempts_count} (${acc}%) | Mocks: ${sub.mock_attempts}`);
    }

    y -= 10;
    writeLine('3. Recent Mock Test Results (Up to 30)', { bold: true, size: 11, color: rgb(0.1, 0.25, 0.5), gap: 18 });
    for (const m of report.mockHistory.slice(0, 30)) {
      const maxM = Number(m.total_possible_marks || m.total_questions || 0);
      writeLine(`${m.student_name} - ${m.test_name} (${m.subject_name || ''}): Score ${Number(m.score)}/${maxM} (${m.accuracy}%)`);
    }

    const pdfBytes = await pdfDoc.save();
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="CUET_Performance_Report_${new Date().toISOString().slice(0, 10)}.pdf"`);
    return res.send(Buffer.from(pdfBytes));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// Progress Reset (Full & Selective) — Part 18
router.post('/students/:id/reset-progress', async (req, res) => {
  try {
    const studentId = toInt(req.params.id);
    const {
      reset_type = 'full',
      subject_id = null,
      unit_id = null,
      reset_practice = false,
      reset_mock_tests = false,
      confirm = false
    } = req.body || {};

    if (!studentId) return res.status(400).json({ error: 'Invalid student ID.' });
    if (!confirm) {
      return res.status(400).json({ error: 'Explicit confirmation is required before resetting student progress.' });
    }

    const student = await db.get(
      `SELECT id, username, full_name FROM cuet_users WHERE id = $1 AND role = 'cuet_student'`,
      [studentId]
    );
    if (!student) return res.status(404).json({ error: 'Student not found.' });

    const targetSubjectId = toInt(subject_id);
    const targetUnitId = toInt(unit_id);

    const summary = await db.transaction(async (client) => {
      const deletedCounts = {
        practice_attempts: 0,
        practice_sessions: 0,
        unit_mastery: 0,
        mock_attempts: 0
      };

      if (reset_type === 'full') {
        deletedCounts.practice_attempts = (await client.query(`DELETE FROM cuet_practice_attempts WHERE student_id = $1`, [studentId])).rowCount;
        deletedCounts.practice_sessions = (await client.query(`DELETE FROM cuet_practice_sessions WHERE student_id = $1`, [studentId])).rowCount;
        deletedCounts.unit_mastery = (await client.query(`DELETE FROM cuet_unit_mastery WHERE student_id = $1`, [studentId])).rowCount;
        deletedCounts.mock_attempts = (await client.query(`DELETE FROM cuet_mock_test_attempts WHERE student_id = $1`, [studentId])).rowCount;
        await client.query(
          `UPDATE cuet_users SET last_visited_subject_id = NULL, last_visited_unit_id = NULL WHERE id = $1`,
          [studentId]
        );
      } else {
        if (targetUnitId) {
          deletedCounts.practice_attempts += (await client.query(`DELETE FROM cuet_practice_attempts WHERE student_id = $1 AND unit_id = $2`, [studentId, targetUnitId])).rowCount;
          deletedCounts.practice_sessions += (await client.query(`DELETE FROM cuet_practice_sessions WHERE student_id = $1 AND unit_id = $2`, [studentId, targetUnitId])).rowCount;
          deletedCounts.unit_mastery += (await client.query(`DELETE FROM cuet_unit_mastery WHERE student_id = $1 AND unit_id = $2`, [studentId, targetUnitId])).rowCount;
        } else if (targetSubjectId) {
          deletedCounts.practice_attempts += (await client.query(`DELETE FROM cuet_practice_attempts WHERE student_id = $1 AND subject_id = $2`, [studentId, targetSubjectId])).rowCount;
          deletedCounts.practice_sessions += (await client.query(`DELETE FROM cuet_practice_sessions WHERE student_id = $1 AND subject_id = $2`, [studentId, targetSubjectId])).rowCount;
          deletedCounts.unit_mastery += (await client.query(`DELETE FROM cuet_unit_mastery WHERE student_id = $1 AND subject_id = $2`, [studentId, targetSubjectId])).rowCount;
          deletedCounts.mock_attempts += (await client.query(`DELETE FROM cuet_mock_test_attempts WHERE student_id = $1 AND subject_id = $2`, [studentId, targetSubjectId])).rowCount;
        }
        if (reset_practice) {
          deletedCounts.practice_attempts += (await client.query(`DELETE FROM cuet_practice_attempts WHERE student_id = $1`, [studentId])).rowCount;
          deletedCounts.practice_sessions += (await client.query(`DELETE FROM cuet_practice_sessions WHERE student_id = $1`, [studentId])).rowCount;
          deletedCounts.unit_mastery += (await client.query(`DELETE FROM cuet_unit_mastery WHERE student_id = $1`, [studentId])).rowCount;
        }
        if (reset_mock_tests) {
          deletedCounts.mock_attempts += (await client.query(`DELETE FROM cuet_mock_test_attempts WHERE student_id = $1`, [studentId])).rowCount;
        }
      }
      return deletedCounts;
    });

    await logAdminActivity(req.cuetUser, {
      actionType: 'progress_reset',
      affectedRecord: `student:${student.username}`,
      previousValue: summary,
      newValue: {
        reset_type,
        subject_id: targetSubjectId,
        unit_id: targetUnitId,
        reset_practice: Boolean(reset_practice),
        reset_mock_tests: Boolean(reset_mock_tests)
      }
    });

    return res.json({
      success: true,
      message: `Progress reset (${reset_type}) completed for ${student.full_name}.`,
      deletedCounts: summary
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 10. STUDENT ACTIVITY LOGS & APPEND-ONLY ADMIN AUDIT LOGS
// =========================================================================
router.get('/student-logs', async (req, res) => {
  try {
    const studentId = toInt(req.query.student_id);
    const activityType = String(req.query.activity_type || '').trim();
    const search = String(req.query.search || '').trim();
    const params = [];
    let where = 'WHERE 1=1';
    if (studentId) { params.push(studentId); where += ` AND l.student_id = $${params.length}`; }
    if (activityType) { params.push(activityType); where += ` AND l.activity_type = $${params.length}`; }
    if (search) {
      params.push(`%${search}%`);
      where += ` AND (l.student_name ILIKE $${params.length} OR l.username ILIKE $${params.length} OR l.activity_type ILIKE $${params.length})`;
    }
    const logs = await db.all(`
      SELECT l.*, s.name AS subject_name, u.name AS unit_name
      FROM cuet_student_activity_logs l
      LEFT JOIN cuet_subjects s ON s.id = l.subject_id
      LEFT JOIN cuet_units u ON u.id = l.unit_id
      ${where}
      ORDER BY l.created_at DESC
      LIMIT 200
    `, params);
    return res.json({ logs });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/audit-logs', async (req, res) => {
  try {
    const actionType = String(req.query.action_type || '').trim();
    const adminUsername = String(req.query.admin_username || '').trim();
    const search = String(req.query.search || '').trim();
    const dateFrom = String(req.query.date_from || '').trim();
    const dateTo = String(req.query.date_to || '').trim();
    const params = [];
    let where = 'WHERE 1=1';

    if (actionType) { params.push(actionType); where += ` AND action_type = $${params.length}`; }
    if (adminUsername) { params.push(`%${adminUsername}%`); where += ` AND admin_username ILIKE $${params.length}`; }
    if (search) {
      params.push(`%${search}%`);
      where += ` AND (action_type ILIKE $${params.length} OR affected_record ILIKE $${params.length} OR admin_username ILIKE $${params.length})`;
    }
    if (dateFrom) { params.push(dateFrom); where += ` AND created_at >= $${params.length}::date`; }
    if (dateTo) { params.push(dateTo); where += ` AND created_at < ($${params.length}::date + INTERVAL '1 day')`; }

    const logs = await db.all(`
      SELECT * FROM cuet_admin_activity_logs
      ${where}
      ORDER BY created_at DESC
      LIMIT 250
    `, params);
    return res.json({ logs });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;
