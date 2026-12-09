/**
 * CUET Learning Platform — Top-Level Router (`/api/cuet/*`)
 * Handles common login (Main App Admin, CUET Admin, Student), session check,
 * profile/password changes, global search, and mounts admin + student routes.
 */
const express = require('express');
const router = express.Router();
const db = require('../db');
const { signAuthToken } = require('../lib/auth');
const { hashPassword, verifyPassword } = require('./cuetCrypto');
const {
  signCuetToken,
  authenticateCuetRequest
} = require('./cuetAuth');
const { logStudentActivity } = require('./cuetNotifications');
const adminRoutes = require('./cuetAdminRoutes');
const studentRoutes = require('./cuetStudentRoutes');

// =========================================================================
// PUBLIC AUTH ROUTES (Login Only — No public registration / password reset)
// =========================================================================
router.post('/auth/login', async (req, res) => {
  try {
    const { username, password, rememberMe = true } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }
    const cleanUser = String(username).trim();
    const cleanPass = String(password);

    // 1. Check CUET users (CUET Admin & CUET Student)
    const cuetUser = await db.get(
      `SELECT id, username, password_hash, full_name, role, student_id_number, phone, email, status, assign_all_subjects
       FROM cuet_users
       WHERE LOWER(TRIM(username)) = LOWER($1)`,
      [cleanUser]
    );

    if (cuetUser) {
      if (!verifyPassword(cleanPass, cuetUser.password_hash)) {
        return res.status(401).json({ error: 'Invalid username or password.' });
      }
      if (cuetUser.status !== 'active') {
        return res.status(403).json({
          error: 'Your account is currently deactivated. Please contact your administrator.'
        });
      }

      await db.run(
        `UPDATE cuet_users SET last_active_at = CURRENT_TIMESTAMP WHERE id = $1`,
        [cuetUser.id]
      );
      if (cuetUser.role === 'cuet_student') {
        await logStudentActivity({
          studentId: cuetUser.id,
          studentName: cuetUser.full_name,
          username: cuetUser.username,
          activityType: 'login'
        });
      }

      const token = signCuetToken(cuetUser, Boolean(rememberMe));
      return res.json({
        token,
        tokenType: 'cuet',
        user: {
          id: cuetUser.id,
          username: cuetUser.username,
          full_name: cuetUser.full_name,
          role: cuetUser.role,
          identityType: cuetUser.role,
          student_id_number: cuetUser.student_id_number || '',
          phone: cuetUser.phone || '',
          email: cuetUser.email || '',
          isMainAdmin: false,
          isCuetAdmin: cuetUser.role === 'cuet_admin',
          isStudent: cuetUser.role === 'cuet_student'
        }
      });
    }

    // 2. Fallback: Main Application Admin (`users` table `admin` / `super_admin`)
    const mainAdmin = await db.get(
      `SELECT id, username, full_name, email, phone, role, department_id, is_active
       FROM users
       WHERE (LOWER(TRIM(username)) = LOWER($1) OR LOWER(TRIM(COALESCE(email, ''))) = LOWER($1))
         AND role IN ('admin', 'super_admin')
         AND (TRIM(password) = TRIM($2) OR LOWER(TRIM(password)) = LOWER(TRIM($2)))`,
      [cleanUser, cleanPass]
    );

    if (!mainAdmin) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }
    if (mainAdmin.is_active === false) {
      return res.status(403).json({ error: 'This administrator account is inactive.' });
    }

    const ttlSec = rememberMe ? 60 * 60 * 24 * 30 : 60 * 60 * 24 * 7;
    const token = signAuthToken(mainAdmin, ttlSec);

    return res.json({
      token,
      tokenType: 'main_sso',
      user: {
        id: mainAdmin.id,
        username: mainAdmin.username,
        full_name: mainAdmin.full_name || mainAdmin.username,
        role: 'main_admin',
        mainRole: mainAdmin.role,
        identityType: 'main_admin',
        email: mainAdmin.email || '',
        phone: mainAdmin.phone || '',
        isMainAdmin: true,
        isCuetAdmin: true,
        isStudent: false
      }
    });
  } catch (err) {
    console.error('CUET login error:', err);
    return res.status(500).json({ error: 'Login failed: ' + err.message });
  }
});

// =========================================================================
// PROTECTED ROUTES
// =========================================================================
router.use(authenticateCuetRequest);

router.get('/auth/me', (req, res) => {
  return res.json({ user: req.cuetUser });
});

router.post('/auth/logout', async (req, res) => {
  if (req.cuetUser && req.cuetUser.isStudent) {
    await logStudentActivity({
      studentId: req.cuetUser.id,
      studentName: req.cuetUser.full_name,
      username: req.cuetUser.username,
      activityType: 'logout'
    });
  }
  return res.json({ success: true });
});

// Student Profile Update (Only Full Name, Phone, Email editable; Username, Student ID, Assigned Subjects, Status remain Admin-controlled)
router.put('/profile', async (req, res) => {
  try {
    const user = req.cuetUser;
    if (!user.isStudent) {
      return res.status(403).json({ error: 'Profile self-editing is available for Student accounts here.' });
    }
    const { full_name, phone, email } = req.body || {};
    if (!full_name || !String(full_name).trim() || !phone || !String(phone).trim()) {
      return res.status(400).json({ error: 'Full Name and Phone Number are required.' });
    }

    const updated = await db.get(
      `UPDATE cuet_users
       SET full_name = $1, phone = $2, email = $3, updated_at = CURRENT_TIMESTAMP
       WHERE id = $4
       RETURNING id, username, full_name, role, student_id_number, phone, email, status`,
      [String(full_name).trim(), String(phone).trim(), String(email || '').trim(), user.id]
    );
    await logStudentActivity({
      studentId: user.id,
      studentName: updated.full_name,
      username: user.username,
      activityType: 'profile_updated'
    });
    return res.json({ user: updated });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// Student / CUET Admin Password Change
router.post('/auth/change-password', async (req, res) => {
  try {
    const user = req.cuetUser;
    if (user.sourceTable !== 'cuet_users') {
      return res.status(400).json({ error: 'Main Application Admin passwords are managed in the main portal.' });
    }
    const { current_password, new_password } = req.body || {};
    if (!current_password || !new_password) {
      return res.status(400).json({ error: 'Current password and new password are required.' });
    }
    if (String(new_password).length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters long.' });
    }

    const row = await db.get(`SELECT id, password_hash FROM cuet_users WHERE id = $1`, [user.id]);
    if (!row || !verifyPassword(String(current_password), row.password_hash)) {
      return res.status(401).json({ error: 'Current password is incorrect.' });
    }

    const nextHash = hashPassword(String(new_password));
    await db.run(
      `UPDATE cuet_users SET password_hash = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
      [nextHash, user.id]
    );
    if (user.isStudent) {
      await logStudentActivity({
        studentId: user.id,
        studentName: user.full_name,
        username: user.username,
        activityType: 'password_changed'
      });
    }
    return res.json({ success: true, message: 'Password updated successfully.' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// GLOBAL SEARCH (Role & Assignment Scoped across Subjects, Units, MCQs, Notes)
// =========================================================================
router.get('/search', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    if (!q) {
      return res.json({ subjects: [], units: [], questions: [], notes: [] });
    }
    const pattern = `%${q}%`;
    const user = req.cuetUser;

    if (user.isCuetAdmin) {
      const [subjects, units, questions, notes] = await Promise.all([
        db.all(
          `SELECT id, name, description, is_enabled FROM cuet_subjects WHERE name ILIKE $1 OR description ILIKE $1 ORDER BY sort_order ASC LIMIT 10`,
          [pattern]
        ),
        db.all(
          `SELECT u.id, u.subject_id, u.unit_number, u.name, u.is_enabled, s.name AS subject_name
           FROM cuet_units u JOIN cuet_subjects s ON s.id = u.subject_id
           WHERE u.name ILIKE $1 OR u.description ILIKE $1 ORDER BY s.sort_order ASC, u.sort_order ASC LIMIT 12`,
          [pattern]
        ),
        db.all(
          `SELECT q.id, q.subject_id, q.unit_id, q.question_text, s.name AS subject_name, u.name AS unit_name
           FROM cuet_questions q JOIN cuet_subjects s ON s.id = q.subject_id JOIN cuet_units u ON u.id = q.unit_id
           WHERE q.is_active = TRUE AND (q.question_text ILIKE $1 OR q.quick_note ILIKE $1)
           ORDER BY q.id DESC LIMIT 15`,
          [pattern]
        ),
        db.all(
          `SELECT n.id, n.subject_id, n.unit_id, n.title, n.note_type, s.name AS subject_name, u.name AS unit_name
           FROM cuet_notes n JOIN cuet_subjects s ON s.id = n.subject_id JOIN cuet_units u ON u.id = n.unit_id
           WHERE n.title ILIKE $1 OR n.content_html ILIKE $1
           ORDER BY n.updated_at DESC LIMIT 12`,
          [pattern]
        )
      ]);
      return res.json({ subjects, units, questions, notes });
    }

    // Student scoped search: assigned & enabled content only (never expose answers/quick_note!)
    const sid = user.id;
    const allSubj = user.assign_all_subjects;
    const [subjects, units, questions, notes] = await Promise.all([
      db.all(
        `SELECT s.id, s.name, s.description, s.is_enabled
         FROM cuet_subjects s
         WHERE s.is_enabled = TRUE
           AND ($2::boolean = TRUE OR EXISTS (SELECT 1 FROM cuet_student_subjects ss WHERE ss.student_id = $1 AND ss.subject_id = s.id))
           AND (s.name ILIKE $3 OR s.description ILIKE $3)
         ORDER BY s.sort_order ASC LIMIT 10`,
        [sid, allSubj, pattern]
      ),
      db.all(
        `SELECT u.id, u.subject_id, u.unit_number, u.name, s.name AS subject_name
         FROM cuet_units u JOIN cuet_subjects s ON s.id = u.subject_id
         WHERE s.is_enabled = TRUE AND u.is_enabled = TRUE
           AND ($2::boolean = TRUE OR EXISTS (SELECT 1 FROM cuet_student_subjects ss WHERE ss.student_id = $1 AND ss.subject_id = s.id))
           AND (u.name ILIKE $3 OR u.description ILIKE $3)
         ORDER BY s.sort_order ASC, u.sort_order ASC LIMIT 12`,
        [sid, allSubj, pattern]
      ),
      db.all(
        `SELECT q.id, q.subject_id, q.unit_id, q.question_text, s.name AS subject_name, u.name AS unit_name
         FROM cuet_questions q JOIN cuet_subjects s ON s.id = q.subject_id JOIN cuet_units u ON u.id = q.unit_id
         WHERE q.is_active = TRUE AND s.is_enabled = TRUE AND u.is_enabled = TRUE
           AND ($2::boolean = TRUE OR EXISTS (SELECT 1 FROM cuet_student_subjects ss WHERE ss.student_id = $1 AND ss.subject_id = s.id))
           AND q.question_text ILIKE $3
         ORDER BY q.id DESC LIMIT 12`,
        [sid, allSubj, pattern]
      ),
      db.all(
        `SELECT n.id, n.subject_id, n.unit_id, n.title, n.note_type, s.name AS subject_name, u.name AS unit_name
         FROM cuet_notes n JOIN cuet_subjects s ON s.id = n.subject_id JOIN cuet_units u ON u.id = n.unit_id
         WHERE s.is_enabled = TRUE AND u.is_enabled = TRUE
           AND ($2::boolean = TRUE OR EXISTS (SELECT 1 FROM cuet_student_subjects ss WHERE ss.student_id = $1 AND ss.subject_id = s.id))
           AND (n.title ILIKE $3 OR n.content_html ILIKE $3)
         ORDER BY n.updated_at DESC LIMIT 12`,
        [sid, allSubj, pattern]
      )
    ]);
    return res.json({ subjects, units, questions, notes });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// Mount Sub-Routers
router.use('/admin', adminRoutes);
router.use('/student', studentRoutes);

module.exports = router;
