const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const db = require('../db');
const { getCache, setCache, invalidateCache } = require('../lib/cache');
const { requireRoles } = require('../lib/auth');

const uploadsDir = path.join(__dirname, '..', 'public', 'uploads');
try {
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }
} catch (e) {
  // Read-only filesystem in serverless environments like Vercel
}

function shuffleArrayWithSeed(array, seed) {
  let s = Math.abs(Number(seed)) || 1;
  const rnd = () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
  const shuffled = [...array];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

function isEffectiveAdmin(req) {
  if (req.authUser) {
    return req.authUser.role === 'admin' || req.authUser.role === 'super_admin';
  }
  return req.query.is_admin === 'true';
}

function resolveStudentId(req, paramId) {
  if (req.authUser && req.authUser.role === 'student') {
    return req.authUser.id;
  }
  return paramId ? parseInt(paramId, 10) : null;
}

async function removeClassByName(className) {
  const cleanName = (className || '').toString().trim();
  if (!cleanName) return;

  await db.run('DELETE FROM classes WHERE LOWER(name) = LOWER($1)', [cleanName]);

  const fallbackClass = cleanName.toLowerCase() === 'general' ? '' : 'General';
  await db.run('UPDATE users SET class_name = $1 WHERE LOWER(class_name) = LOWER($2)', [fallbackClass, cleanName]);
  await db.run("UPDATE exams SET target_class = 'All Classes' WHERE LOWER(TRIM(target_class)) = LOWER($1)", [cleanName]);

  const examsWithTarget = await db.all("SELECT id, target_class FROM exams WHERE target_class ILIKE '%' || $1 || '%'", [cleanName]);
  for (const ex of examsWithTarget) {
    if (ex.target_class && ex.target_class !== 'All Classes') {
      const parts = ex.target_class.split(',').map(s => s.trim()).filter(s => s && s.toLowerCase() !== cleanName.toLowerCase());
      const newTarget = parts.length > 0 ? parts.join(', ') : 'All Classes';
      await db.run('UPDATE exams SET target_class = $1 WHERE id = $2', [newTarget, ex.id]);
    }
  }
}

async function bulkInsertExamQuestions(tx, examId, questions) {
  if (!Array.isArray(questions) || questions.length === 0) return 0;

  const validRows = [];
  for (const q of questions) {
    const qText = (q.question_text || q.question || '').trim();
    const optA = (q.option_a || q.a || '').trim();
    const optB = (q.option_b || q.b || '').trim();
    const optC = (q.option_c || q.c || '').trim();
    const optD = (q.option_d || q.d || '').trim();
    const correct = (q.correct_option || q.answer || 'A').toString().trim().toUpperCase();
    const marks = parseInt(q.marks, 10) || 5;

    if (qText && optA && optB && optC && optD && ['A', 'B', 'C', 'D'].includes(correct)) {
      validRows.push({ qText, optA, optB, optC, optD, correct, marks });
    }
  }

  if (validRows.length === 0) return 0;

  const chunkSize = 100;
  let insertedCount = 0;
  for (let i = 0; i < validRows.length; i += chunkSize) {
    const chunk = validRows.slice(i, i + chunkSize);
    const values = [];
    const params = [];
    let idx = 1;

    for (const r of chunk) {
      values.push(`($${idx}, $${idx + 1}, $${idx + 2}, $${idx + 3}, $${idx + 4}, $${idx + 5}, $${idx + 6}, $${idx + 7})`);
      params.push(examId, r.qText, r.optA, r.optB, r.optC, r.optD, r.correct, r.marks);
      idx += 8;
    }

    const qRes = await tx.query(`
      INSERT INTO questions (exam_id, question_text, option_a, option_b, option_c, option_d, correct_option, marks)
      VALUES ${values.join(', ')}
      RETURNING id
    `, params);

    const newIds = qRes.rows.map(row => row.id);
    if (newIds.length > 0 && examId) {
      await tx.query(`
        INSERT INTO exam_questions (exam_id, question_id)
        SELECT $1, unnest($2::int[])
        ON CONFLICT DO NOTHING
      `, [examId, newIds]);
    }
    insertedCount += chunk.length;
  }

  return insertedCount;
}

// -------------------------------------------------------------
// SAMPLE CSV ENDPOINTS FOR ONLINE EXAM
// -------------------------------------------------------------
router.get('/sample/students.csv', (req, res) => {
  const csv = `Roll Number,Admission No,Name
1,4049,MOHAMMED SWALIH O
2,4075,MUHAMMAD AYMAN ABDUSSAMAD
3,4081,MUZAMMIL N A
4,4074,ABDURAHEEM. M. P
5,4062,MUHAMMED FARHAN NV`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="sample_students_template.csv"');
  res.send(csv);
});

router.get('/sample/questions.csv', (req, res) => {
  const csv = `question_text,option_a,option_b,option_c,option_d,correct_option,marks
What is the capital of France?,London,Berlin,Paris,Madrid,C,5
What is 5 + 7?,10,12,14,15,B,5
Which HTML tag creates a hyperlink?,<link>,<a>,<href>,<url>,B,5`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="sample_questions_template.csv"');
  res.send(csv);
});

// -------------------------------------------------------------
// ADMIN ROUTES (Protected for admin / super_admin when authenticated)
// -------------------------------------------------------------
const adminGuard = requireRoles('admin', 'super_admin');

router.post('/admin/upload-pdf', adminGuard, (req, res) => {
  try {
    const { filename, fileData } = req.body;
    if (!fileData) {
      return res.status(400).json({ error: 'No PDF file data provided' });
    }

    let pdfUrl = fileData;
    try {
      if (fs.existsSync(uploadsDir) && !process.env.VERCEL) {
        const cleanFilename = (filename || 'question_paper.pdf').replace(/[^a-zA-Z0-9_.-]/g, '_');
        const uniqueFilename = `${Date.now()}_${cleanFilename}`;
        const filePath = path.join(uploadsDir, uniqueFilename);

        const base64Data = fileData
          .replace(/^data:application\/pdf;base64,/, '')
          .replace(/^data:application\/octet-stream;base64,/, '');
        const buffer = Buffer.from(base64Data, 'base64');

        fs.writeFileSync(filePath, buffer);
        pdfUrl = `/uploads/${uniqueFilename}`;
      }
    } catch (fsErr) {
      console.log('Serverless read-only filesystem detected, using data URI for PDF storage.');
    }

    res.json({
      message: 'PDF processed successfully',
      url: pdfUrl,
      filename: filename || 'question_paper.pdf'
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to process PDF file: ' + err.message });
  }
});

router.get('/admin/dashboard', adminGuard, async (req, res) => {
  try {
    const cached = getCache('exam_admin_dashboard', 10000);
    if (cached) return res.json(cached);

    const [totalStudentsRes, totalExamsRes, activeExamsRes, totalAttemptsRes, passCountRes, recentAttempts] = await Promise.all([
      db.get(`SELECT count(*)::int as count FROM users WHERE role = 'student'`),
      db.get(`SELECT count(*)::int as count FROM exams`),
      db.get(`SELECT count(*)::int as count FROM exams WHERE status = 'published' OR status = 'active'`),
      db.get(`SELECT count(*)::int as count FROM attempts WHERE status != 'in_progress'`),
      db.get(`SELECT count(*)::int as count FROM attempts WHERE passed = 1 AND status != 'in_progress'`),
      db.all(`
        SELECT a.id, u.full_name as student_name, e.title as exam_title, a.obtained_marks, a.total_marks, a.percentage, a.passed, a.submit_time
        FROM attempts a
        JOIN users u ON a.student_id = u.id
        JOIN exams e ON a.exam_id = e.id
        WHERE a.status != 'in_progress'
        ORDER BY a.submit_time DESC
        LIMIT 5
      `)
    ]);

    const totalStudents = totalStudentsRes ? totalStudentsRes.count : 0;
    const totalExams = totalExamsRes ? totalExamsRes.count : 0;
    const activeExams = activeExamsRes ? activeExamsRes.count : 0;
    const totalAttempts = totalAttemptsRes ? totalAttemptsRes.count : 0;
    const passCount = passCountRes ? passCountRes.count : 0;
    const passRate = totalAttempts > 0 ? ((passCount / totalAttempts) * 100).toFixed(1) : 0;

    const payload = {
      totalStudents,
      totalExams,
      activeExams,
      totalAttempts,
      passRate,
      recentAttempts
    };
    setCache('exam_admin_dashboard', payload);
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/admin/classes', adminGuard, async (req, res) => {
  try {
    const cached = getCache('admin_classes', 60000);
    if (cached) return res.json(cached);

    const classes = await db.all(`SELECT name FROM classes ORDER BY name ASC`);
    const result = classes.map(c => c.name);
    setCache('admin_classes', result);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/admin/classes-detailed', adminGuard, async (req, res) => {
  try {
    const [classes, studentCounts, examTargets] = await Promise.all([
      db.all(`SELECT name FROM classes ORDER BY name ASC`),
      db.all(`SELECT LOWER(COALESCE(class_name, 'general')) as class_name, count(*)::int as count FROM users WHERE role = 'student' GROUP BY LOWER(COALESCE(class_name, 'general'))`),
      db.all(`SELECT target_class FROM exams`)
    ]);

    const studentMap = {};
    studentCounts.forEach(s => { studentMap[s.class_name] = s.count; });

    const detailed = classes.map(c => {
      const cName = c.name;
      const cLower = cName.toLowerCase();
      const studentCount = studentMap[cLower] || 0;
      let examCount = 0;
      examTargets.forEach(e => {
        const tc = (e.target_class || '').toLowerCase();
        if (tc.includes('all classes') || tc.includes(cLower)) examCount++;
      });
      return { name: cName, student_count: studentCount, exam_count: examCount };
    });

    res.json(detailed);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/admin/classes', adminGuard, async (req, res) => {
  const { name } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Class name is required' });
  const cleanName = name.trim();
  try {
    await db.run('INSERT INTO classes (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [cleanName]);
    invalidateCache('admin_classes');
    res.status(201).json({ message: 'Class created successfully', name: cleanName });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/admin/classes/:oldName', adminGuard, async (req, res) => {
  const oldName = decodeURIComponent(req.params.oldName).trim();
  const { name: newName } = req.body;
  if (!newName || !newName.trim()) return res.status(400).json({ error: 'New class name is required' });
  const cleanNewName = newName.trim();

  try {
    await db.transaction(async (tx) => {
      await tx.run('INSERT INTO classes (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [cleanNewName]);
      await tx.run('UPDATE users SET class_name = $1 WHERE LOWER(class_name) = LOWER($2)', [cleanNewName, oldName]);
      await tx.run('UPDATE exams SET target_class = $1 WHERE LOWER(target_class) = LOWER($2)', [cleanNewName, oldName]);
      if (oldName.toLowerCase() !== cleanNewName.toLowerCase()) {
        await tx.run('DELETE FROM classes WHERE LOWER(name) = LOWER($1)', [oldName]);
      }
    });
    invalidateCache('admin_classes');
    res.json({ message: 'Class renamed successfully', name: cleanNewName });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/admin/classes/bulk-delete', adminGuard, async (req, res) => {
  const { names } = req.body;
  if (!Array.isArray(names) || names.length === 0) {
    return res.status(400).json({ error: 'No class names provided' });
  }
  try {
    for (const name of names) {
      await removeClassByName(name);
    }
    invalidateCache('admin_classes');
    res.json({ message: `Successfully deleted ${names.length} class(es)` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/admin/classes/:name', adminGuard, async (req, res) => {
  const name = decodeURIComponent(req.params.name).trim();
  try {
    await removeClassByName(name);
    invalidateCache('admin_classes');
    res.json({ message: `Class "${name}" deleted successfully` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/admin/students', adminGuard, async (req, res) => {
  const { search, class_name, limit, offset } = req.query;
  try {
    let sql = `
      SELECT u.id, u.username, u.full_name, u.email, u.roll_no, u.admission_no, COALESCE(u.class_name, 'General') as class_name, u.created_at,
             COUNT(a.id)::int as exams_taken,
             AVG(a.percentage) as avg_score
      FROM users u
      LEFT JOIN attempts a ON u.id = a.student_id AND a.status != 'in_progress'
      WHERE u.role = 'student'
    `;
    const params = [];

    if (class_name && class_name !== 'All Classes' && class_name.trim() !== '') {
      sql += ` AND LOWER(COALESCE(u.class_name, 'General')) = LOWER($${params.length + 1})`;
      params.push(class_name.trim());
    }

    if (search) {
      const pIdx = params.length;
      sql += ` AND (u.full_name ILIKE $${pIdx + 1} OR u.username ILIKE $${pIdx + 2} OR u.email ILIKE $${pIdx + 3} OR u.roll_no ILIKE $${pIdx + 4} OR u.admission_no ILIKE $${pIdx + 5} OR u.class_name ILIKE $${pIdx + 6})`;
      params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }

    sql += ` GROUP BY u.id ORDER BY u.id DESC`;

    if (limit && !isNaN(parseInt(limit, 10))) {
      sql += ` LIMIT $${params.length + 1}`;
      params.push(Math.min(1000, Math.max(1, parseInt(limit, 10))));
      if (offset && !isNaN(parseInt(offset, 10))) {
        sql += ` OFFSET $${params.length + 1}`;
        params.push(Math.max(0, parseInt(offset, 10)));
      }
    }

    const students = await db.all(sql, params);
    res.json(students);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/admin/students', adminGuard, async (req, res) => {
  let { username, password, full_name, email, roll_no, admission_no, class_name } = req.body;
  if (!full_name) {
    return res.status(400).json({ error: 'Student full name is required.' });
  }

  username = (username || admission_no || roll_no || full_name.toLowerCase().replace(/\s+/g, '_')).trim();
  password = (password || `${username}2026`).trim();
  class_name = (class_name || 'General').trim();

  try {
    const existing = await db.get('SELECT id FROM users WHERE username = $1', [username]);
    if (existing) {
      return res.status(400).json({ error: `Username "${username}" already exists.` });
    }

    if (class_name && class_name !== 'General') {
      await db.run('INSERT INTO classes (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [class_name]);
      invalidateCache('admin_classes');
    }

    const info = await db.run(`
      INSERT INTO users (username, password, full_name, email, roll_no, admission_no, class_name, role)
      VALUES ($1, $2, $3, $4, $5, $6, $7, 'student')
      RETURNING id
    `, [username, password, full_name, email || '', roll_no || '', admission_no || '', class_name]);

    const newStudent = await db.get('SELECT id, username, full_name, email, roll_no, admission_no, class_name, created_at FROM users WHERE id = $1', [info.lastInsertRowid]);
    invalidateCache('exam_admin_dashboard');
    res.status(201).json(newStudent);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/admin/students/import-csv', adminGuard, async (req, res) => {
  const { students, default_class } = req.body;
  if (!Array.isArray(students) || students.length === 0) {
    return res.status(400).json({ error: 'No student data provided' });
  }

  let importedCount = 0;
  let skippedCount = 0;
  const errors = [];

  try {
    const candidateRows = [];
    const candidateUsernames = [];

    for (let i = 0; i < students.length; i++) {
      const item = students[i];
      const full_name = (item.full_name || item.name || item.studentname || item.student_name || '').trim();
      const roll_no = (item.roll_no || item.roll || item.rollnumber || item.roll_number || item.rollnum || '').toString().trim();
      const admission_no = (item.admission_no || item.admission || item.admissionno || item.admission_number || item.adm_no || item.admno || '').toString().trim();
      const class_name = (item.class_name || item.class || item.grade || item.batch || default_class || 'General').toString().trim();
      const username = (item.username || admission_no || roll_no || '').toString().trim();
      const password = (item.password || `${username}2026`).toString().trim();
      const email = (item.email || (admission_no ? `${admission_no}@school.com` : '')).trim();

      if (!full_name) {
        skippedCount++;
        errors.push(`Row ${i + 1}: Missing student name.`);
        continue;
      }
      if (!username) {
        skippedCount++;
        errors.push(`Row ${i + 1}: Could not determine username or admission number.`);
        continue;
      }

      candidateRows.push({ rowNum: i + 1, full_name, roll_no, admission_no, class_name, username, password, email });
      candidateUsernames.push(username);
    }

    if (candidateRows.length > 0) {
      await db.transaction(async (tx) => {
        const existingRes = await tx.all(`SELECT username FROM users WHERE username = ANY($1::text[])`, [candidateUsernames]);
        const existingSet = new Set(existingRes.map(r => r.username));
        const seenInFile = new Set();

        const validToInsert = [];
        const uniqueClasses = new Set();

        for (const r of candidateRows) {
          if (existingSet.has(r.username) || seenInFile.has(r.username)) {
            skippedCount++;
            errors.push(`Row ${r.rowNum}: Username / Admission No "${r.username}" already exists.`);
            continue;
          }
          seenInFile.add(r.username);
          validToInsert.push(r);
          if (r.class_name && r.class_name !== 'General') {
            uniqueClasses.add(r.class_name);
          }
        }

        if (uniqueClasses.size > 0) {
          await tx.query(
            `INSERT INTO classes (name) SELECT unnest($1::text[]) ON CONFLICT (name) DO NOTHING`,
            [Array.from(uniqueClasses)]
          );
        }

        const chunkSize = 100;
        for (let i = 0; i < validToInsert.length; i += chunkSize) {
          const chunk = validToInsert.slice(i, i + chunkSize);
          const vals = [];
          const params = [];
          let pIdx = 1;
          for (const s of chunk) {
            vals.push(`($${pIdx}, $${pIdx + 1}, $${pIdx + 2}, $${pIdx + 3}, $${pIdx + 4}, $${pIdx + 5}, $${pIdx + 6}, 'student')`);
            params.push(s.username, s.password, s.full_name, s.email, s.roll_no, s.admission_no, s.class_name);
            pIdx += 7;
          }
          await tx.query(`
            INSERT INTO users (username, password, full_name, email, roll_no, admission_no, class_name, role)
            VALUES ${vals.join(', ')}
          `, params);
          importedCount += chunk.length;
        }
      });
    }

    invalidateCache('admin_classes');
    invalidateCache('exam_admin_dashboard');
    res.json({
      message: `Successfully imported ${importedCount} student(s).`,
      importedCount,
      skippedCount,
      errors
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/admin/students/:id', adminGuard, async (req, res) => {
  const { id } = req.params;
  const { username, password, full_name, email, roll_no, admission_no, class_name } = req.body;

  try {
    const student = await db.get("SELECT id FROM users WHERE id = $1 AND role = 'student'", [id]);
    if (!student) return res.status(404).json({ error: 'Student not found' });

    const cleanClass = (class_name || 'General').trim();
    if (cleanClass && cleanClass !== 'General') {
      await db.run('INSERT INTO classes (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [cleanClass]);
      invalidateCache('admin_classes');
    }

    let sql = 'UPDATE users SET full_name = $1, email = $2, username = $3, roll_no = $4, admission_no = $5, class_name = $6';
    const params = [full_name, email || '', username, roll_no || '', admission_no || '', cleanClass];

    if (password && password.trim() !== '') {
      sql += `, password = $${params.length + 1}`;
      params.push(password);
    }

    sql += ` WHERE id = $${params.length + 1}`;
    params.push(id);

    await db.run(sql, params);
    res.json({ message: 'Student updated successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/admin/students/clear-all', adminGuard, async (req, res) => {
  try {
    await db.run("DELETE FROM users WHERE role = 'student'");
    invalidateCache('exam_admin_dashboard');
    res.json({ message: 'All student records cleared successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/admin/students/:id', adminGuard, async (req, res) => {
  const { id } = req.params;
  try {
    await db.run("DELETE FROM users WHERE id = $1 AND role = 'student'", [id]);
    invalidateCache('exam_admin_dashboard');
    res.json({ message: 'Student deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/admin/students/bulk-delete', adminGuard, async (req, res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'No student IDs provided' });
  }

  try {
    const intIds = ids.map(id => parseInt(id, 10)).filter(n => !isNaN(n));
    await db.run("DELETE FROM users WHERE id = ANY($1::int[]) AND role = 'student'", [intIds]);
    invalidateCache('exam_admin_dashboard');
    res.json({ message: `Successfully deleted ${intIds.length} student(s)` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/admin/students/bulk-set-class', adminGuard, async (req, res) => {
  const { ids, class_name } = req.body;
  if (!class_name || !class_name.trim()) {
    return res.status(400).json({ error: 'Class name is required' });
  }
  const cleanClass = class_name.trim();
  try {
    await db.run('INSERT INTO classes (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [cleanClass]);
    invalidateCache('admin_classes');
    if (Array.isArray(ids) && ids.length > 0) {
      const intIds = ids.map(id => parseInt(id, 10)).filter(n => !isNaN(n));
      await db.run("UPDATE users SET class_name = $1 WHERE id = ANY($2::int[]) AND role = 'student'", [cleanClass, intIds]);
      res.json({ message: `Updated ${intIds.length} student(s) to "${cleanClass}".` });
    } else {
      await db.run("UPDATE users SET class_name = $1 WHERE role = 'student'", [cleanClass]);
      res.json({ message: `Updated all students to "${cleanClass}".` });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/admin/exams', adminGuard, async (req, res) => {
  try {
    const exams = await db.all(`
      SELECT e.*, 
             COUNT(DISTINCT eq.question_id)::int as question_count,
             COUNT(DISTINCT a.id)::int as attempt_count
      FROM exams e
      LEFT JOIN exam_questions eq ON e.id = eq.exam_id
      LEFT JOIN attempts a ON e.id = a.exam_id AND a.status != 'in_progress'
      GROUP BY e.id
      ORDER BY e.id DESC
    `);
    res.json(exams);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/admin/exams', adminGuard, async (req, res) => {
  const { title, description, duration_minutes, total_marks, pass_marks, status, show_results, shuffle_questions, question_pdf_url, target_class, questions } = req.body;
  if (!title) return res.status(400).json({ error: 'Exam title is required' });

  const cleanTargetClass = (target_class || 'All Classes').trim();

  try {
    const result = await db.transaction(async (tx) => {
      if (cleanTargetClass && cleanTargetClass !== 'All Classes') {
        await tx.run('INSERT INTO classes (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [cleanTargetClass]);
      }

      const info = await tx.run(`
        INSERT INTO exams (title, description, duration_minutes, total_marks, pass_marks, status, show_results, shuffle_questions, question_pdf_url, target_class)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        RETURNING *
      `, [
        title,
        description || '',
        duration_minutes || 30,
        total_marks || 100,
        pass_marks || 40,
        status || 'draft',
        show_results ? 1 : 0,
        shuffle_questions ? 1 : 0,
        question_pdf_url || null,
        cleanTargetClass
      ]);
      const newExam = info.rows[0];
      const uploadedCount = await bulkInsertExamQuestions(tx, newExam.id, questions);
      return { newExam, uploadedCount };
    });

    invalidateCache('admin_classes');
    invalidateCache('exam_admin_dashboard');
    res.status(201).json({
      ...result.newExam,
      uploaded_questions_count: result.uploadedCount
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/admin/exams/:id', adminGuard, async (req, res) => {
  const { id } = req.params;
  const { title, description, duration_minutes, total_marks, pass_marks, status, show_results, shuffle_questions, question_pdf_url, target_class, questions } = req.body;
  const cleanTargetClass = (target_class || 'All Classes').trim();

  try {
    const uploadedCount = await db.transaction(async (tx) => {
      if (cleanTargetClass && cleanTargetClass !== 'All Classes') {
        await tx.run('INSERT INTO classes (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [cleanTargetClass]);
      }

      await tx.run(`
        UPDATE exams
        SET title = $1, description = $2, duration_minutes = $3, total_marks = $4, pass_marks = $5, status = $6, show_results = $7, shuffle_questions = $8, question_pdf_url = $9, target_class = $10
        WHERE id = $11
      `, [title, description || '', duration_minutes, total_marks, pass_marks, status, show_results ? 1 : 0, shuffle_questions ? 1 : 0, question_pdf_url || null, cleanTargetClass, id]);

      return await bulkInsertExamQuestions(tx, id, questions);
    });

    invalidateCache('admin_classes');
    invalidateCache('exam_admin_dashboard');
    res.json({ message: 'Exam updated successfully', uploaded_questions_count: uploadedCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/admin/exams/:id/toggle-results', adminGuard, async (req, res) => {
  const { id } = req.params;
  try {
    const updated = await db.get(`
      UPDATE exams
      SET show_results = CASE WHEN show_results = 1 THEN 0 ELSE 1 END
      WHERE id = $1
      RETURNING id, show_results
    `, [id]);
    res.json({ message: 'Results visibility updated', show_results: updated ? updated.show_results : 0 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/admin/exams/:id/status', adminGuard, async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;

  if (!['draft', 'published', 'active', 'stopped'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status' });
  }

  try {
    await db.run('UPDATE exams SET status = $1 WHERE id = $2', [status, id]);
    invalidateCache('exam_admin_dashboard');
    res.json({ message: `Exam status updated to ${status}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/admin/exams/:id', adminGuard, async (req, res) => {
  const { id } = req.params;
  try {
    await db.run('DELETE FROM exams WHERE id = $1', [id]);
    invalidateCache('exam_admin_dashboard');
    res.json({ message: 'Exam deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/admin/questions', adminGuard, async (req, res) => {
  const { exam_id } = req.query;
  try {
    let sql = `
      SELECT q.id, q.exam_id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.correct_option, q.marks,
             COALESCE(e.title, e2.title) as exam_title
      FROM questions q
      LEFT JOIN exams e ON q.exam_id = e.id
      LEFT JOIN exam_questions eq ON q.id = eq.question_id
      LEFT JOIN exams e2 ON eq.exam_id = e2.id
    `;
    const params = [];

    if (exam_id) {
      sql += ` WHERE q.exam_id = $1 OR eq.exam_id = $2`;
      params.push(exam_id, exam_id);
    }

    sql += ` GROUP BY q.id, q.exam_id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.correct_option, q.marks, e.title, e2.title`;
    sql += ` ORDER BY q.id DESC`;
    const questions = await db.all(sql, params);
    res.json(questions);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/admin/questions/assign-to-exam', adminGuard, async (req, res) => {
  const { exam_id, question_ids } = req.body;
  if (!exam_id || !Array.isArray(question_ids) || question_ids.length === 0) {
    return res.status(400).json({ error: 'Exam ID and Question IDs are required' });
  }

  try {
    const intIds = question_ids.map(id => parseInt(id, 10)).filter(n => !isNaN(n));
    await db.transaction(async (tx) => {
      await tx.run(`UPDATE questions SET exam_id = $1 WHERE id = ANY($2::int[])`, [exam_id, intIds]);
      await tx.run(`
        INSERT INTO exam_questions (exam_id, question_id)
        SELECT $1, unnest($2::int[])
        ON CONFLICT DO NOTHING
      `, [exam_id, intIds]);
    });
    res.json({ message: `Successfully assigned ${intIds.length} question(s) to exam.` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/admin/questions', adminGuard, async (req, res) => {
  const { exam_id, question_text, option_a, option_b, option_c, option_d, correct_option, marks } = req.body;

  if (!question_text || !option_a || !option_b || !option_c || !option_d || !correct_option) {
    return res.status(400).json({ error: 'All question fields and correct option are required' });
  }

  try {
    const qId = await db.transaction(async (tx) => {
      const info = await tx.run(`
        INSERT INTO questions (exam_id, question_text, option_a, option_b, option_c, option_d, correct_option, marks)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING id
      `, [
        exam_id || null,
        question_text,
        option_a,
        option_b,
        option_c,
        option_d,
        correct_option.toUpperCase(),
        marks || 5
      ]);

      const insertedId = (info && info.rows && info.rows[0]) ? info.rows[0].id : (info.lastInsertRowid || info.id);
      if (exam_id && insertedId) {
        await tx.run(`INSERT INTO exam_questions (exam_id, question_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [exam_id, insertedId]);
      }
      return insertedId;
    });

    res.status(201).json({ id: qId, message: 'Question created successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/admin/questions/import-csv', adminGuard, async (req, res) => {
  const { exam_id, questions } = req.body;
  if (!Array.isArray(questions) || questions.length === 0) {
    return res.status(400).json({ error: 'No question data provided' });
  }

  let importedCount = 0;
  let skippedCount = 0;
  const errors = [];

  try {
    const validRows = [];
    for (let i = 0; i < questions.length; i++) {
      const item = questions[i];
      const qText = (item.question_text || item.question || '').trim();
      const optA = (item.option_a || item.a || '').trim();
      const optB = (item.option_b || item.b || '').trim();
      const optC = (item.option_c || item.c || '').trim();
      const optD = (item.option_d || item.d || '').trim();
      const correct = (item.correct_option || item.answer || 'A').toString().trim().toUpperCase();
      const marks = parseInt(item.marks, 10) || 5;
      const targetExamId = item.exam_id || exam_id || null;

      if (!qText || !optA || !optB || !optC || !optD || !['A', 'B', 'C', 'D'].includes(correct)) {
        skippedCount++;
        errors.push(`Row ${i + 1}: Missing text, options, or invalid correct answer.`);
        continue;
      }
      validRows.push({ targetExamId, qText, optA, optB, optC, optD, correct, marks });
    }

    if (validRows.length > 0) {
      await db.transaction(async (tx) => {
        const chunkSize = 100;
        for (let i = 0; i < validRows.length; i += chunkSize) {
          const chunk = validRows.slice(i, i + chunkSize);
          const vals = [];
          const params = [];
          let pIdx = 1;
          for (const q of chunk) {
            vals.push(`($${pIdx}, $${pIdx + 1}, $${pIdx + 2}, $${pIdx + 3}, $${pIdx + 4}, $${pIdx + 5}, $${pIdx + 6}, $${pIdx + 7})`);
            params.push(q.targetExamId, q.qText, q.optA, q.optB, q.optC, q.optD, q.correct, q.marks);
            pIdx += 8;
          }
          const qRes = await tx.query(`
            INSERT INTO questions (exam_id, question_text, option_a, option_b, option_c, option_d, correct_option, marks)
            VALUES ${vals.join(', ')}
            RETURNING id, exam_id
          `, params);

          const linkPairs = qRes.rows.filter(r => r.exam_id);
          if (linkPairs.length > 0) {
            const examIds = linkPairs.map(r => r.exam_id);
            const qIds = linkPairs.map(r => r.id);
            await tx.query(`
              INSERT INTO exam_questions (exam_id, question_id)
              SELECT * FROM unnest($1::int[], $2::int[])
              ON CONFLICT DO NOTHING
            `, [examIds, qIds]);
          }
          importedCount += chunk.length;
        }
      });
    }

    res.json({
      message: `Successfully imported ${importedCount} question(s).`,
      importedCount,
      skippedCount,
      errors
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/admin/questions/:id', adminGuard, async (req, res) => {
  const { id } = req.params;
  const { exam_id, question_text, option_a, option_b, option_c, option_d, correct_option, marks } = req.body;

  try {
    await db.transaction(async (tx) => {
      await tx.run(`
        UPDATE questions
        SET exam_id = $1, question_text = $2, option_a = $3, option_b = $4, option_c = $5, option_d = $6, correct_option = $7, marks = $8
        WHERE id = $9
      `, [
        exam_id || null,
        question_text,
        option_a,
        option_b,
        option_c,
        option_d,
        correct_option.toUpperCase(),
        marks || 5,
        id
      ]);

      if (exam_id) {
        await tx.run(`INSERT INTO exam_questions (exam_id, question_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [exam_id, id]);
      }
    });

    res.json({ message: 'Question updated successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/admin/questions/clear-all', adminGuard, async (req, res) => {
  try {
    await db.transaction(async (tx) => {
      await tx.run('DELETE FROM exam_questions');
      await tx.run('DELETE FROM questions');
    });
    res.json({ message: 'All questions deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/admin/questions/:id', adminGuard, async (req, res) => {
  const { id } = req.params;
  try {
    await db.transaction(async (tx) => {
      await tx.run('DELETE FROM exam_questions WHERE question_id = $1', [id]);
      await tx.run('DELETE FROM questions WHERE id = $1', [id]);
    });
    res.json({ message: 'Question deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/admin/questions/bulk-delete', adminGuard, async (req, res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'No question IDs provided' });
  }

  try {
    const intIds = ids.map(id => parseInt(id, 10)).filter(n => !isNaN(n));
    await db.transaction(async (tx) => {
      await tx.run('DELETE FROM exam_questions WHERE question_id = ANY($1::int[])', [intIds]);
      await tx.run('DELETE FROM questions WHERE id = ANY($1::int[])', [intIds]);
    });
    res.json({ message: `Successfully deleted ${intIds.length} question(s)` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/admin/results', adminGuard, async (req, res) => {
  const { search, exam_id, limit, offset } = req.query;
  try {
    let sql = `
      SELECT a.*, 
             u.full_name as student_name, u.username as student_username, u.email as student_email,
             e.title as exam_title, e.pass_marks as required_pass_marks
      FROM attempts a
      JOIN users u ON a.student_id = u.id
      JOIN exams e ON a.exam_id = e.id
      WHERE a.status != 'in_progress'
    `;
    const params = [];

    if (exam_id) {
      sql += ` AND a.exam_id = $${params.length + 1}`;
      params.push(exam_id);
    }

    if (search) {
      sql += ` AND (u.full_name ILIKE $${params.length + 1} OR u.username ILIKE $${params.length + 2} OR e.title ILIKE $${params.length + 3})`;
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    sql += ` ORDER BY a.submit_time DESC`;

    if (limit && !isNaN(parseInt(limit, 10))) {
      sql += ` LIMIT $${params.length + 1}`;
      params.push(Math.min(1000, Math.max(1, parseInt(limit, 10))));
      if (offset && !isNaN(parseInt(offset, 10))) {
        sql += ` OFFSET $${params.length + 1}`;
        params.push(Math.max(0, parseInt(offset, 10)));
      }
    }

    const [results, totalStudentsRes, examDetails] = await Promise.all([
      db.all(sql, params),
      db.get("SELECT COUNT(*)::int as count FROM users WHERE role = 'student'"),
      exam_id ? db.get("SELECT * FROM exams WHERE id = $1", [exam_id]) : Promise.resolve(null)
    ]);

    const totalStudents = totalStudentsRes ? parseInt(totalStudentsRes.count || 0, 10) : 0;
    const attendedCount = new Set(results.map(r => r.student_id)).size;
    const notAttendedCount = Math.max(0, totalStudents - attendedCount);

    let totalRight = 0;
    let totalWrong = 0;
    let totalUnanswered = 0;
    let totalObtained = 0;
    let passedCount = 0;

    results.forEach(r => {
      totalRight += (r.correct_answers || 0);
      totalWrong += (r.wrong_answers || 0);
      totalUnanswered += (r.unanswered || 0);
      totalObtained += (r.obtained_marks || 0);
      if (r.passed === 1) passedCount++;
    });

    const avgObtained = results.length > 0 ? parseFloat((totalObtained / results.length).toFixed(1)) : 0;
    const passPercentage = results.length > 0 ? parseFloat(((passedCount / results.length) * 100).toFixed(1)) : 0;
    const requiredPassMarks = examDetails ? examDetails.pass_marks : (results[0] ? results[0].required_pass_marks : 0);

    const summary = {
      total_students: totalStudents,
      attended_count: attendedCount,
      not_attended_count: notAttendedCount,
      total_right: totalRight,
      total_wrong: totalWrong,
      total_unanswered: totalUnanswered,
      avg_obtained_marks: avgObtained,
      required_pass_marks: requiredPassMarks,
      pass_percentage: passPercentage,
      passed_count: passedCount,
      failed_count: results.length - passedCount
    };

    res.json({ results, summary });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/admin/exams/:id/attendance', adminGuard, async (req, res) => {
  const { id } = req.params;
  try {
    const [exam, attendance] = await Promise.all([
      db.get('SELECT * FROM exams WHERE id = $1', [id]),
      db.all(`
        SELECT u.id as student_id, u.full_name, u.username, u.email,
               a.id as attempt_id, a.submit_time, a.obtained_marks, a.total_marks, a.percentage, a.passed, a.status as attempt_status
        FROM users u
        LEFT JOIN attempts a ON u.id = a.student_id AND a.exam_id = $1 AND a.status != 'in_progress'
        WHERE u.role = 'student'
        ORDER BY u.full_name ASC
      `, [id])
    ]);
    if (!exam) return res.status(404).json({ error: 'Exam not found' });

    res.json({ exam, attendance });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/admin/results/export', adminGuard, async (req, res) => {
  const { exam_id } = req.query;
  try {
    let sql = `
      SELECT a.id as attempt_id, 
             u.full_name as student_name, u.username as student_username, u.email as student_email,
             e.title as exam_title,
             a.total_questions, a.correct_answers, a.wrong_answers, a.unanswered,
             a.obtained_marks, a.total_marks, a.percentage,
             CASE WHEN a.passed = 1 THEN 'PASS' ELSE 'FAIL' END as status,
             a.submit_time
      FROM attempts a
      JOIN users u ON a.student_id = u.id
      JOIN exams e ON a.exam_id = e.id
      WHERE a.status != 'in_progress'
    `;
    const params = [];

    if (exam_id) {
      sql += ` AND a.exam_id = $${params.length + 1}`;
      params.push(exam_id);
    }

    sql += ` ORDER BY a.submit_time DESC`;
    const rows = await db.all(sql, params);

    const headers = ['Attempt ID', 'Student Name', 'Username', 'Email', 'Exam Title', 'Total Qs', 'Correct', 'Wrong', 'Unanswered', 'Obtained Marks', 'Total Marks', 'Percentage (%)', 'Status', 'Date Submitted'];
    const lines = [headers.join(',')];

    rows.forEach(r => {
      lines.push([
        r.attempt_id,
        `"${(r.student_name || '').replace(/"/g, '""')}"`,
        `"${(r.student_username || '').replace(/"/g, '""')}"`,
        `"${(r.student_email || '').replace(/"/g, '""')}"`,
        `"${(r.exam_title || '').replace(/"/g, '""')}"`,
        r.total_questions,
        r.correct_answers,
        r.wrong_answers,
        r.unanswered,
        r.obtained_marks,
        r.total_marks,
        r.percentage,
        r.status,
        `"${r.submit_time || ''}"`
      ].join(','));
    });

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="student_exam_results.csv"');
    res.send(lines.join('\n') + '\n');
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/admin/attempts/:id/allow-reattend', adminGuard, async (req, res) => {
  const { id } = req.params;
  try {
    const attempt = await db.get(`
      SELECT a.id, a.student_id, a.exam_id, u.full_name as student_name, e.title as exam_title
      FROM attempts a
      JOIN users u ON a.student_id = u.id
      JOIN exams e ON a.exam_id = e.id
      WHERE a.id = $1
    `, [id]);

    if (!attempt) {
      return res.status(404).json({ error: 'Attempt record not found' });
    }

    await db.run('DELETE FROM attempts WHERE id = $1', [id]);
    invalidateCache('exam_admin_dashboard');

    res.json({
      message: `Re-attend chance granted to ${attempt.student_name} for "${attempt.exam_title}". The student can now take the exam again.`,
      student_id: attempt.student_id,
      exam_id: attempt.exam_id,
      student_name: attempt.student_name,
      exam_title: attempt.exam_title
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/admin/attempts/:id', adminGuard, async (req, res) => {
  const { id } = req.params;
  try {
    const attempt = await db.get(`
      SELECT a.id, a.student_id, a.exam_id, u.full_name as student_name, e.title as exam_title
      FROM attempts a
      JOIN users u ON a.student_id = u.id
      JOIN exams e ON a.exam_id = e.id
      WHERE a.id = $1
    `, [id]);

    if (!attempt) {
      return res.status(404).json({ error: 'Attempt record not found' });
    }

    await db.run('DELETE FROM attempts WHERE id = $1', [id]);
    invalidateCache('exam_admin_dashboard');

    res.json({
      message: `Attempt reset successfully. ${attempt.student_name} can now re-attend "${attempt.exam_title}".`,
      student_id: attempt.student_id,
      exam_id: attempt.exam_id
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/admin/attempts/bulk-allow-reattend', adminGuard, async (req, res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'No attempt IDs provided' });
  }

  try {
    const intIds = ids.map(id => parseInt(id, 10)).filter(n => !isNaN(n));
    await db.run('DELETE FROM attempts WHERE id = ANY($1::int[])', [intIds]);
    invalidateCache('exam_admin_dashboard');
    res.json({ message: `Successfully granted re-attend chance for ${intIds.length} student submission(s).` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/admin/exams/:examId/students/:studentId/allow-reattend', adminGuard, async (req, res) => {
  const { examId, studentId } = req.params;
  try {
    await db.run('DELETE FROM attempts WHERE exam_id = $1 AND student_id = $2', [examId, studentId]);
    invalidateCache('exam_admin_dashboard');
    res.json({ message: 'Re-attend chance granted successfully. The student can now take the exam again.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------
// STUDENT PANEL ENDPOINTS
// -------------------------------------------------------------
const studentOrAdminGuard = requireRoles('student', 'admin', 'super_admin');

router.get('/student/dashboard', studentOrAdminGuard, async (req, res) => {
  const student_id = resolveStudentId(req, req.query.student_id);
  if (!student_id) return res.status(400).json({ error: 'Student ID required' });

  try {
    const student = await db.get("SELECT id, full_name, username, email, roll_no, admission_no, COALESCE(class_name, 'General') as class_name FROM users WHERE id = $1 AND role = 'student'", [student_id]);
    if (!student) return res.status(404).json({ error: 'Student not found' });

    const studentClass = student.class_name || 'General';

    const [availableExamsRes, attempts, recentResults] = await Promise.all([
      db.get(`
        SELECT count(*)::int as count FROM exams 
        WHERE status IN ('published', 'active')
          AND (target_class IS NULL OR target_class = '' OR target_class ILIKE '%All Classes%' OR target_class ILIKE '%' || $1 || '%')
      `, [studentClass]),
      db.get(`
        SELECT count(*)::int as total_attempts,
               SUM(CASE WHEN passed = 1 THEN 1 ELSE 0 END)::int as passed_count,
               AVG(percentage) as avg_percentage
        FROM attempts
        WHERE student_id = $1 AND status != 'in_progress'
      `, [student_id]),
      db.all(`
        SELECT a.*, e.title as exam_title, e.show_results
        FROM attempts a
        JOIN exams e ON a.exam_id = e.id
        WHERE a.student_id = $1 AND a.status != 'in_progress'
        ORDER BY a.submit_time DESC
        LIMIT 5
      `, [student_id])
    ]);

    const availableExams = availableExamsRes ? availableExamsRes.count : 0;
    const completedExams = attempts ? (attempts.total_attempts || 0) : 0;
    const passedExams = attempts ? (attempts.passed_count || 0) : 0;
    const avgPercentage = (attempts && attempts.avg_percentage) ? parseFloat(attempts.avg_percentage).toFixed(1) : 0;

    res.json({
      student,
      availableExams,
      completedExams,
      passedExams,
      avgPercentage,
      recentResults
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/student/available-exams', studentOrAdminGuard, async (req, res) => {
  const student_id = resolveStudentId(req, req.query.student_id);
  if (!student_id) return res.status(400).json({ error: 'Student ID required' });

  try {
    const student = await db.get("SELECT id, COALESCE(class_name, 'General') as class_name FROM users WHERE id = $1", [student_id]);
    const studentClass = (student && student.class_name) ? student.class_name : 'General';

    const exams = await db.all(`
      SELECT e.*, 
             COUNT(DISTINCT eq.question_id)::int as question_count,
             a.id as attempt_id,
             a.status as attempt_status,
             a.obtained_marks,
             a.percentage,
             a.passed
      FROM exams e
      LEFT JOIN exam_questions eq ON e.id = eq.exam_id
      LEFT JOIN attempts a ON e.id = a.exam_id AND a.student_id = $1 AND a.status != 'in_progress'
      WHERE e.status IN ('published', 'active')
        AND (e.target_class IS NULL OR e.target_class = '' OR e.target_class ILIKE '%All Classes%' OR e.target_class ILIKE '%' || $2 || '%')
      GROUP BY e.id, a.id
      ORDER BY e.id DESC
    `, [student_id, studentClass]);

    res.json(exams);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/student/exams/:id/start', studentOrAdminGuard, async (req, res) => {
  const { id } = req.params;
  const student_id = resolveStudentId(req, req.body.student_id);
  if (!student_id) return res.status(400).json({ error: 'Student ID required' });

  try {
    const [exam, student, existingAttempt] = await Promise.all([
      db.get("SELECT * FROM exams WHERE id = $1 AND status IN ('published', 'active')", [id]),
      db.get("SELECT id, COALESCE(class_name, 'General') as class_name FROM users WHERE id = $1", [student_id]),
      db.get("SELECT id FROM attempts WHERE student_id = $1 AND exam_id = $2 AND status != 'in_progress'", [student_id, id])
    ]);

    if (!exam) return res.status(404).json({ error: 'Exam is not currently published or available.' });
    if (existingAttempt) return res.status(400).json({ error: 'You have already completed this exam.' });

    const studentClass = (student && student.class_name) ? student.class_name : 'General';
    if (exam.target_class && !exam.target_class.toLowerCase().includes('all classes')) {
      const allowedClasses = exam.target_class.split(',').map(c => c.trim().toLowerCase());
      if (!allowedClasses.includes(studentClass.toLowerCase())) {
        return res.status(403).json({ error: `This exam is designated for "${exam.target_class}". Your assigned class is "${studentClass}".` });
      }
    }

    let questions = await db.all(`
      SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.marks
      FROM questions q
      JOIN exam_questions eq ON q.id = eq.question_id
      WHERE eq.exam_id = $1
    `, [id]);

    if (questions.length === 0) {
      questions = await db.all(`
        SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.marks
        FROM questions q
        WHERE q.exam_id = $1
      `, [id]);
    }

    if (questions.length === 0) {
      return res.status(400).json({ error: 'This exam currently has no questions assigned to it.' });
    }

    let attempt = await db.get("SELECT * FROM attempts WHERE student_id = $1 AND exam_id = $2 AND status = 'in_progress'", [student_id, id]);
    if (!attempt) {
      const info = await db.run(`
        INSERT INTO attempts (student_id, exam_id, start_time, status)
        VALUES ($1, $2, CURRENT_TIMESTAMP, 'in_progress')
        RETURNING *
      `, [student_id, id]);
      attempt = (info && info.rows && info.rows[0]) ? info.rows[0] : (await db.get("SELECT * FROM attempts WHERE student_id = $1 AND exam_id = $2 AND status = 'in_progress'", [student_id, id]));
    }

    if (exam && (exam.shuffle_questions === 1 || exam.shuffle_questions === true)) {
      const seed = (attempt && attempt.id ? Number(attempt.id) : 1) * 37 + Number(student_id);
      questions = shuffleArrayWithSeed(questions, seed);
    }

    res.json({
      attempt_id: attempt.id,
      start_time: attempt.start_time,
      exam,
      questions
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/student/attempts/:id/submit', studentOrAdminGuard, async (req, res) => {
  const { id } = req.params;
  const { answers } = req.body;

  try {
    const attempt = await db.get('SELECT * FROM attempts WHERE id = $1', [id]);
    if (!attempt) return res.status(404).json({ error: 'Attempt record not found' });

    if (req.authUser && req.authUser.role === 'student' && attempt.student_id !== req.authUser.id) {
      return res.status(403).json({ error: 'Forbidden: Cannot submit another student\'s attempt.' });
    }
    if (attempt.status !== 'in_progress') {
      return res.status(400).json({ error: 'Attempt has already been submitted' });
    }

    const exam = await db.get('SELECT * FROM exams WHERE id = $1', [attempt.exam_id]);
    let questions = await db.all(`
      SELECT q.id, q.correct_option, q.marks
      FROM questions q
      JOIN exam_questions eq ON q.id = eq.question_id
      WHERE eq.exam_id = $1
    `, [attempt.exam_id]);

    if (questions.length === 0) {
      questions = await db.all('SELECT id, correct_option, marks FROM questions WHERE exam_id = $1', [attempt.exam_id]);
    }

    let correctCount = 0;
    let wrongCount = 0;
    let unansweredCount = 0;
    let obtainedMarks = 0;
    let calcTotalMarks = 0;

    const userAnswers = answers || {};

    questions.forEach(q => {
      calcTotalMarks += q.marks;
      const selected = userAnswers[q.id];

      if (!selected) {
        unansweredCount++;
      } else if (selected.toUpperCase() === q.correct_option.toUpperCase()) {
        correctCount++;
        obtainedMarks += q.marks;
      } else {
        wrongCount++;
      }
    });

    const totalQuestions = questions.length;
    const finalTotalMarks = exam.total_marks > 0 ? exam.total_marks : (calcTotalMarks > 0 ? calcTotalMarks : totalQuestions * 5);
    const percentage = finalTotalMarks > 0 ? parseFloat(((obtainedMarks / finalTotalMarks) * 100).toFixed(2)) : 0;
    const passed = obtainedMarks >= exam.pass_marks ? 1 : 0;

    // Atomic conditional update prevents concurrent double-submission race condition
    const updatedRow = await db.get(`
      UPDATE attempts
      SET submit_time = CURRENT_TIMESTAMP,
          answers = $1,
          total_questions = $2,
          correct_answers = $3,
          wrong_answers = $4,
          unanswered = $5,
          total_marks = $6,
          obtained_marks = $7,
          percentage = $8,
          passed = $9,
          status = 'completed'
      WHERE id = $10 AND status = 'in_progress'
      RETURNING *
    `, [
      JSON.stringify(userAnswers),
      totalQuestions,
      correctCount,
      wrongCount,
      unansweredCount,
      finalTotalMarks,
      obtainedMarks,
      percentage,
      passed,
      id
    ]);

    if (!updatedRow) {
      return res.status(409).json({ error: 'Attempt was already submitted.' });
    }

    invalidateCache('exam_admin_dashboard');

    const updatedAttempt = {
      ...updatedRow,
      exam_title: exam ? exam.title : '',
      pass_marks: exam ? exam.pass_marks : 0,
      show_results: exam ? exam.show_results : 0
    };

    res.json({
      message: 'Exam submitted successfully',
      result: updatedAttempt
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/student/attempts/:id/result', studentOrAdminGuard, async (req, res) => {
  const { id } = req.params;
  const isAdmin = isEffectiveAdmin(req);

  try {
    const attempt = await db.get(`
      SELECT a.*, e.title as exam_title, e.description as exam_description, e.pass_marks, e.show_results, e.question_pdf_url,
             u.full_name as student_name, u.username as student_username
      FROM attempts a
      JOIN exams e ON a.exam_id = e.id
      JOIN users u ON a.student_id = u.id
      WHERE a.id = $1
    `, [id]);

    if (!attempt) return res.status(404).json({ error: 'Attempt not found' });

    if (req.authUser && req.authUser.role === 'student' && attempt.student_id !== req.authUser.id) {
      return res.status(403).json({ error: 'Forbidden: Cannot view another student\'s scorecard.' });
    }

    if (!isAdmin && attempt.show_results === 0) {
      return res.status(403).json({ error: 'Results for this exam have not been published yet. RESULT COMING SOON!' });
    }

    let questions = await db.all(`
      SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.correct_option, q.marks
      FROM questions q
      JOIN exam_questions eq ON q.id = eq.question_id
      WHERE eq.exam_id = $1
    `, [attempt.exam_id]);

    if (questions.length === 0) {
      questions = await db.all('SELECT id, question_text, option_a, option_b, option_c, option_d, correct_option, marks FROM questions WHERE exam_id = $1', [attempt.exam_id]);
    }

    const userAnswers = JSON.parse(attempt.answers || '{}');

    res.json({
      attempt,
      userAnswers,
      questions
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/student/results', studentOrAdminGuard, async (req, res) => {
  const student_id = resolveStudentId(req, req.query.student_id);
  if (!student_id) return res.status(400).json({ error: 'Student ID required' });

  try {
    const results = await db.all(`
      SELECT a.*, e.title as exam_title, e.pass_marks, e.show_results
      FROM attempts a
      JOIN exams e ON a.exam_id = e.id
      WHERE a.student_id = $1 AND a.status != 'in_progress'
      ORDER BY a.submit_time DESC
    `, [student_id]);

    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/student/profile', studentOrAdminGuard, async (req, res) => {
  const student_id = resolveStudentId(req, req.query.student_id);
  if (!student_id) return res.status(400).json({ error: 'Student ID required' });

  try {
    const user = await db.get('SELECT id, username, full_name, email, role, created_at FROM users WHERE id = $1', [student_id]);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json(user);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/student/profile', studentOrAdminGuard, async (req, res) => {
  const student_id = resolveStudentId(req, req.body.student_id);
  const { full_name, email, password } = req.body;
  if (!student_id) return res.status(400).json({ error: 'Student ID required' });

  try {
    let sql = 'UPDATE users SET full_name = $1, email = $2';
    const params = [full_name, email || ''];

    if (password && password.trim() !== '') {
      sql += `, password = $${params.length + 1}`;
      params.push(password);
    }

    sql += ` WHERE id = $${params.length + 1} AND role = 'student'`;
    params.push(student_id);

    await db.run(sql, params);
    res.json({ message: 'Profile updated successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
