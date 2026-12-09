const express = require('express');
const router = express.Router();
const db = require('../db');
const { getCache, setCache, invalidateCache } = require('../lib/cache');
const { verifySuperAdminUser, requireRoles } = require('../lib/auth');
const {
  logTeacherAction,
  getDepartmentAssignedClasses,
  getDepartmentRule4Settings,
  getDepartmentRule5Settings,
  getTeacherRule5Status,
  getDepartmentSelectionStatus
} = require('../services/teachingService');

// Enforce admin/super_admin role when authenticated on /api/teaching/admin/* and /api/departments/*
router.use('/api/teaching/admin', requireRoles('admin', 'super_admin'));
router.use('/api/departments', requireRoles('admin', 'super_admin'));

router.get(['/api/sample/teachers.csv', '/api/teaching/sample-teachers-csv'], (req, res) => {
  const csv = `Department,Full Name,Username,Password,Phone,Email
MEDIA,Sinan MP,sinanmp,teacher123,+91 9876543210,sinan@school.com
MEDIA,Rafi K,rafi,teacher123,+91 9876543211,rafi@school.com
MEDIA,Abdul Majid,abdulmajid,teacher123,+91 9876543212,majid@school.com
MEDIA,Shahid KT,shahidkt,teacher123,+91 9876543213,shahid@school.com`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="sample_teachers_template.csv"');
  res.send(csv);
});

router.get(['/api/sample/timetable.csv', '/api/teaching/sample-timetable-csv'], async (req, res) => {
  try {
    const deptId = req.query.department_id ? parseInt(req.query.department_id) : 1;
    
    // 1. Fetch department details
    const dept = await db.get(`SELECT id, name, code, active_days FROM departments WHERE id = $1`, [deptId]) || { id: 1, name: 'MEDIA', code: 'MEDIA', active_days: 'Sunday,Monday' };
    
    // 2. Fetch assigned classes for this department
    let assignedClasses = await db.all(`
      SELECT c.name
      FROM department_classes dc
      JOIN classes c ON dc.class_id = c.id
      WHERE dc.department_id = $1 AND dc.status = 'active'
      ORDER BY c.id ASC, c.name ASC
    `, [dept.id]);

    if (!assignedClasses || assignedClasses.length === 0) {
      // Fallback if none assigned yet
      assignedClasses = await db.all(`SELECT name FROM teacher_selection_classes WHERE department_id = $1 ORDER BY sort_order ASC, id ASC`, [dept.id]);
    }
    if (!assignedClasses || assignedClasses.length === 0) {
      assignedClasses = [{ name: 'Std 1' }, { name: 'Std 2' }, { name: 'Std 3' }, { name: 'Std 4' }];
    }

    // 3. Fetch period timings from settings
    const periodSettings = await db.all(`
      SELECT day, period, time_slot, is_enabled 
      FROM teacher_selection_period_settings 
      WHERE department_id = $1 
      ORDER BY period ASC
    `, [dept.id]);

    const defaultTimeSlots = {
      1: '7:30–8:15', 2: '8:15–9:00', 3: '9:00–9:45', 4: '10:30–11:15',
      5: '11:25–12:10', 6: '12:10–12:55', 7: '2:00–2:40', 8: '2:40–3:20', 9: '3:30–4:10'
    };

    // 4. Parse active operating days for this department
    const activeDaysStr = dept.active_days || 'Sunday,Monday';
    const activeDays = activeDaysStr.split(',').map(s => s.trim()).filter(Boolean);
    const daysToUse = activeDays.length > 0 ? activeDays : ['Sunday', 'Monday'];

    // Sample subjects pool
    const sampleSubjects = ['MTS', 'TJWD', 'SCI', 'ENG', 'MATH', 'S S', 'ARB', 'HIS', 'GK'];

    let csvContent = 'Department,Day,Period,Time,Class,Subject\n';

    assignedClasses.forEach(cls => {
      daysToUse.forEach(day => {
        for (let p = 1; p <= 9; p++) {
          const setting = (periodSettings || []).find(ps => ps.day === day && ps.period === p);
          const timeSlot = (setting && setting.time_slot) ? setting.time_slot : (defaultTimeSlots[p] || '7:30–8:15');
          const subject = sampleSubjects[(p - 1) % sampleSubjects.length];
          csvContent += `"${dept.code}","${day}",${p},"${timeSlot}","${cls.name}","${subject}"\n`;
        }
      });
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="sample_timetable_${dept.code.toLowerCase()}.csv"`);
    res.send(csvContent);
  } catch (err) {
    console.error('Error generating dynamic sample CSV:', err);
    res.status(500).send('Error generating timetable sample: ' + err.message);
  }
});

router.get('/api/teaching/admin/departments', async (req, res) => {
  try {
    const departments = await db.all(`
      SELECT 
        d.id, 
        d.name, 
        d.code, 
        COALESCE(d.status, 'active') as status, 
        COALESCE(d.active_days, st.active_days, 'Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday') as active_days,
        d.created_at,
        COUNT(DISTINCT u.id)::int as teacher_count,
        COUNT(DISTINCT t.id)::int as slot_count,
        COUNT(DISTINCT s.id)::int as allocation_count,
        st.is_open,
        st.start_datetime,
        st.end_datetime,
        COALESCE(st.is_timetable_published, true) as is_timetable_published
      FROM departments d
      LEFT JOIN users u ON d.id = u.department_id AND u.role = 'teacher' AND COALESCE(u.is_active, true) = true
      LEFT JOIN teacher_selection_timetable t ON d.id = t.department_id AND t.status = 'active'
      LEFT JOIN teacher_selections s ON d.id = s.department_id
      LEFT JOIN teacher_selection_settings st ON d.id = st.department_id
      GROUP BY d.id, d.name, d.code, d.status, d.active_days, st.active_days, d.created_at, st.is_open, st.start_datetime, st.end_datetime, st.is_timetable_published
      ORDER BY d.id ASC
    `);

    const now = new Date();
    const enriched = departments.map(d => {
      let isOpen = d.is_open !== false;
      if (d.start_datetime && new Date(d.start_datetime) > now) isOpen = false;
      if (d.end_datetime && new Date(d.end_datetime) < now) isOpen = false;
      if (d.is_timetable_published === false) isOpen = false;
      return {
        ...d,
        is_open: isOpen
      };
    });

    res.json(enriched);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/api/teaching/admin/departments', async (req, res) => {
  const { name, code, status, active_days, admin_id, admin_name } = req.body;
  if (!name || !code) {
    return res.status(400).json({ error: 'Department name and code are required' });
  }
  try {
    const cleanName = name.trim();
    const cleanCode = code.trim().toUpperCase();
    const cleanActiveDays = active_days || 'Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday';

    const existing = await db.get(`SELECT id FROM departments WHERE UPPER(code) = $1 OR LOWER(name) = LOWER($2)`, [cleanCode, cleanName]);
    if (existing) {
      return res.status(400).json({ error: 'Department with this code or name already exists' });
    }

    const inserted = await db.run(`
      INSERT INTO departments (name, code, status, active_days, created_at, updated_at)
      VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      RETURNING id
    `, [cleanName, cleanCode, status || 'active', cleanActiveDays]);

    const newDeptId = inserted.lastInsertRowid;

    // Seed default settings for the new department
    await db.query(`
      INSERT INTO teacher_selection_settings (department_id, is_open, is_timetable_published, allow_edit, min_periods, max_periods, active_days)
      VALUES ($1, true, true, true, 2, 3, $2)
      ON CONFLICT (department_id) DO NOTHING
    `, [newDeptId, cleanActiveDays]);

    // Seed default period settings for the new department (Sunday - Saturday 1-9)
    const timeSlots = {
      1: '7:30–8:15', 2: '8:15–9:00', 3: '9:00–9:45', 4: '10:00–10:45',
      5: '10:45–11:30', 6: '11:30–12:15', 7: '1:30–2:15', 8: '2:15–3:00', 9: '3:00–3:45'
    };

    const allDays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    for (const day of allDays) {
      for (let p = 1; p <= 9; p++) {
        await db.query(`
          INSERT INTO teacher_selection_period_settings (department_id, day, period, time_slot, is_enabled)
          VALUES ($1, $2, $3, $4, true)
          ON CONFLICT (department_id, day, period) DO NOTHING
        `, [newDeptId, day, p, timeSlots[p] || '']);
      }
    }

    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Created Department: ${cleanName} (${cleanCode}) with Active Days: ${cleanActiveDays}`, { id: newDeptId }, newDeptId);
    res.json({ message: 'Department created successfully', id: newDeptId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/api/teaching/admin/departments/:id', async (req, res) => {
  const deptId = parseInt(req.params.id);
  const { name, code, status, active_days, admin_id, admin_name } = req.body;
  if (!deptId) return res.status(400).json({ error: 'Valid department ID required' });

  try {
    const cleanName = name ? name.trim() : undefined;
    const cleanCode = code ? code.trim().toUpperCase() : undefined;

    const existing = await db.get(`SELECT id FROM departments WHERE id = $1`, [deptId]);
    if (!existing) return res.status(404).json({ error: 'Department not found' });

    let sql = 'UPDATE departments SET updated_at = CURRENT_TIMESTAMP';
    const params = [];

    if (cleanName) {
      params.push(cleanName);
      sql += `, name = $${params.length}`;
    }
    if (cleanCode) {
      params.push(cleanCode);
      sql += `, code = $${params.length}`;
    }
    if (status) {
      params.push(status);
      sql += `, status = $${params.length}`;
    }
    if (active_days) {
      params.push(active_days);
      sql += `, active_days = $${params.length}`;
      await db.query(`UPDATE teacher_selection_settings SET active_days = $1, updated_at = CURRENT_TIMESTAMP WHERE department_id = $2`, [active_days, deptId]);
    }

    params.push(deptId);
    sql += ` WHERE id = $${params.length}`;

    await db.run(sql, params);
    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Updated Department ID: ${deptId}`, { name: cleanName, code: cleanCode, status, active_days }, deptId);
    res.json({ message: 'Department updated successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/api/teaching/admin/departments/:id', async (req, res) => {
  const deptId = parseInt(req.params.id);
  const { admin_id, admin_name } = req.body;
  if (!deptId) return res.status(400).json({ error: 'Valid department ID required' });
  if (deptId === 1) return res.status(400).json({ error: 'Default MEDIA department cannot be deleted' });

  try {
    const [teachers, slots, selections] = await Promise.all([
      db.get(`SELECT count(*)::int as count FROM users WHERE department_id = $1 AND role = 'teacher'`, [deptId]),
      db.get(`SELECT count(*)::int as count FROM teacher_selection_timetable WHERE department_id = $1`, [deptId]),
      db.get(`SELECT count(*)::int as count FROM teacher_selections WHERE department_id = $1`, [deptId])
    ]);

    const totalUsage = (teachers?.count || 0) + (slots?.count || 0) + (selections?.count || 0);
    if (totalUsage > 0) {
      return res.status(400).json({
        error: `Cannot delete department: It currently contains ${teachers?.count || 0} teachers, ${slots?.count || 0} timetable slots, and ${selections?.count || 0} selections. Please remove or reassign these first.`
      });
    }

    await db.query(`DELETE FROM teacher_selection_period_settings WHERE department_id = $1`, [deptId]);
    await db.query(`DELETE FROM teacher_selection_settings WHERE department_id = $1`, [deptId]);
    await db.query(`DELETE FROM teacher_selection_classes WHERE department_id = $1`, [deptId]);
    await db.query(`DELETE FROM teacher_selection_subjects WHERE department_id = $1`, [deptId]);
    await db.query(`DELETE FROM departments WHERE id = $1`, [deptId]);

    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Deleted Department ID: ${deptId}`, {}, deptId);
    res.json({ message: 'Department deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get(['/api/departments/:id/classes', '/api/teaching/admin/departments/:id/classes'], async (req, res) => {
  const deptId = parseInt(req.params.id);
  if (!deptId) return res.status(400).json({ error: 'Valid department ID required' });

  try {
    const dept = await db.get(`SELECT id, name, code FROM departments WHERE id = $1`, [deptId]);
    if (!dept) return res.status(404).json({ error: 'Department not found' });

    // Fetch all master classes joined with department_classes for this department
    const allClasses = await db.all(`
      SELECT 
        c.id, 
        c.name,
        COALESCE(dc.status, 'inactive') as status,
        CASE WHEN dc.status = 'active' THEN true ELSE false END as is_assigned,
        (SELECT COUNT(*)::int FROM teacher_selection_timetable t WHERE t.department_id = $1 AND LOWER(TRIM(t.class_name)) = LOWER(TRIM(c.name))) as timetable_usage_count,
        (SELECT COUNT(*)::int FROM teacher_selections s WHERE s.department_id = $1 AND LOWER(TRIM(s.class_name)) = LOWER(TRIM(c.name))) as allocation_usage_count
      FROM classes c
      LEFT JOIN department_classes dc ON c.id = dc.class_id AND dc.department_id = $1
      ORDER BY c.id ASC, c.name ASC
    `, [deptId]);

    const assignedClasses = allClasses.filter(c => c.is_assigned);
    const assignedCount = assignedClasses.length;

    res.json({
      department: dept,
      department_id: dept.id,
      department_name: dept.name,
      department_code: dept.code,
      total_classes: allClasses.length,
      assigned_count: assignedCount,
      classes: allClasses,
      master_classes: allClasses,
      assigned_classes: assignedClasses
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post(['/api/departments/:id/classes', '/api/teaching/admin/departments/:id/classes'], async (req, res) => {
  const deptId = parseInt(req.params.id);
  const { class_ids, admin_id, admin_name } = req.body;
  if (!deptId) return res.status(400).json({ error: 'Valid department ID required' });
  if (!Array.isArray(class_ids)) {
    return res.status(400).json({ error: 'class_ids array is required' });
  }

  try {
    const dept = await db.get(`SELECT id, name, code FROM departments WHERE id = $1`, [deptId]);
    if (!dept) return res.status(404).json({ error: 'Department not found' });

    // 1. Mark existing mappings not in class_ids as inactive (preserve historical records safely!)
    if (class_ids.length > 0) {
      await db.query(`
        UPDATE department_classes 
        SET status = 'inactive', updated_at = CURRENT_TIMESTAMP 
        WHERE department_id = $1 AND NOT (class_id = ANY($2))
      `, [deptId, class_ids]);
    } else {
      await db.query(`
        UPDATE department_classes 
        SET status = 'inactive', updated_at = CURRENT_TIMESTAMP 
        WHERE department_id = $1
      `, [deptId]);
    }

    // 2. Insert or activate selected classes
    for (const cId of class_ids) {
      const classIdNum = parseInt(cId);
      if (isNaN(classIdNum)) continue;

      await db.query(`
        INSERT INTO department_classes (department_id, class_id, status, updated_at)
        VALUES ($1, $2, 'active', CURRENT_TIMESTAMP)
        ON CONFLICT (department_id, class_id)
        DO UPDATE SET status = 'active', updated_at = CURRENT_TIMESTAMP
      `, [deptId, classIdNum]);

      // Keep teacher_selection_classes in sync for legacy compatibility
      const masterClass = await db.get(`SELECT name FROM classes WHERE id = $1`, [classIdNum]);
      if (masterClass) {
        await db.query(`
          INSERT INTO teacher_selection_classes (department_id, name, status)
          VALUES ($1, $2, 'active')
          ON CONFLICT (department_id, name)
          DO UPDATE SET status = 'active'
        `, [deptId, masterClass.name.trim()]);
      }
    }

    // 3. Deactivate unassigned classes in teacher_selection_classes
    if (class_ids.length > 0) {
      const activeMasterClassNames = await db.all(`SELECT name FROM classes WHERE id = ANY($1)`, [class_ids]);
      const activeNames = activeMasterClassNames.map(c => c.name.trim());
      if (activeNames.length > 0) {
        await db.query(`
          UPDATE teacher_selection_classes
          SET status = 'inactive'
          WHERE department_id = $1 AND NOT (name = ANY($2))
        `, [deptId, activeNames]);
      }
    } else {
      await db.query(`UPDATE teacher_selection_classes SET status = 'inactive' WHERE department_id = $1`, [deptId]);
    }

    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Updated Class Assignments for Dept ${dept.name} (${class_ids.length} classes assigned)`, {
      department_id: deptId,
      assigned_class_ids: class_ids
    }, deptId);

    res.json({
      message: `Successfully assigned ${class_ids.length} classes to ${dept.name} Department.`,
      department_id: deptId,
      assigned_count: class_ids.length
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/api/teaching/settings', async (req, res) => {
  try {
    let departmentId = req.query.department_id ? parseInt(req.query.department_id) : null;
    const teacherId = req.query.teacher_id ? parseInt(req.query.teacher_id) : null;

    if (!departmentId && teacherId) {
      const teacher = await db.get(`SELECT department_id FROM users WHERE id = $1`, [teacherId]);
      if (teacher && teacher.department_id) {
        departmentId = teacher.department_id;
      }
    }
    if (!departmentId) departmentId = 1;

    const [status, dept, rule4, rule5] = await Promise.all([
      getDepartmentSelectionStatus(departmentId),
      db.get(`SELECT name, code, active_days FROM departments WHERE id = $1`, [departmentId]),
      getDepartmentRule4Settings(departmentId),
      getDepartmentRule5Settings(departmentId)
    ]);
    let settings = status.settings;

    const activeDays = (settings && settings.active_days) || (dept && dept.active_days) || 'Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday';

    res.json({
      ...settings,
      is_open: status.isOpen,
      is_closed: status.isClosed,
      selection_status: status.isOpen ? 'OPEN' : 'CLOSED',
      status_code: status.code,
      status_reason: status.reason,
      status_message: status.message,
      start_datetime: status.startDatetime,
      end_datetime: status.endDatetime,
      rule_4: rule4,
      rule_5: rule5,
      active_days: activeDays,
      department_name: dept ? dept.name : 'MEDIA',
      department_code: dept ? dept.code : 'MEDIA',
      server_time: new Date()
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Dedicated GET Endpoint for Selection Rules (Rule 1, 2, 3, 4, 5)
router.get('/api/teaching/rules', async (req, res) => {
  try {
    const departmentId = req.query.department_id ? parseInt(req.query.department_id) : 1;
    const [rule4, rule5] = await Promise.all([
      getDepartmentRule4Settings(departmentId),
      getDepartmentRule5Settings(departmentId)
    ]);
    res.json({
      ...rule4,
      rule_4: rule4,
      rule_5: rule5
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Dedicated POST Endpoint for Rule 5 Configuration (Mandatory Multi-Day Selection)
router.post('/api/teaching/admin/rules/rule5', async (req, res) => {
  const {
    department_id,
    rule_5_enabled,
    required_day_1,
    required_day_2,
    rule_5_day_1,
    rule_5_day_2,
    admin_id,
    admin_name
  } = req.body;

  const deptId = department_id ? parseInt(department_id) : 1;
  const isEnabled = Boolean(rule_5_enabled);

  try {
    const dept = await db.get(`SELECT id, name, code, active_days FROM departments WHERE id = $1`, [deptId]);
    if (!dept) {
      return res.status(404).json({ error: 'Department not found.' });
    }

    const rawDay1 = required_day_1 || rule_5_day_1;
    const rawDay2 = required_day_2 || rule_5_day_2;
    let day1 = rawDay1 ? rawDay1.trim() : null;
    let day2 = rawDay2 ? rawDay2.trim() : null;

    if (isEnabled) {
      if (!day1 || !day2) {
        return res.status(400).json({ error: 'Please configure both Required Selection Day 1 and Required Selection Day 2.' });
      }

      if (day1.toLowerCase() === day2.toLowerCase()) {
        return res.status(400).json({ error: 'Required selection days must be different days.' });
      }

      const validDays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      if (!validDays.includes(day1) || !validDays.includes(day2)) {
        return res.status(400).json({ error: 'Invalid day of week selected.' });
      }

      // Verify configured teaching days if active_days exists
      const activeDaysStr = dept.active_days || 'Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday';
      const activeDaysList = activeDaysStr.split(',').map(d => d.trim().toLowerCase());
      if (!activeDaysList.includes(day1.toLowerCase()) || !activeDaysList.includes(day2.toLowerCase())) {
        return res.status(400).json({ error: `Selected required days must exist in ${dept.name} department's configured teaching days (${activeDaysStr}).` });
      }
    }

    const existing = await db.get(`SELECT id FROM teacher_selection_settings WHERE department_id = $1 ORDER BY id DESC LIMIT 1`, [deptId]);
    if (existing) {
      await db.query(`
        UPDATE teacher_selection_settings
        SET rule_5_enabled = $1,
            rule_5_day_1 = $2,
            rule_5_day_2 = $3,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $4
      `, [isEnabled, day1, day2, existing.id]);
    } else {
      await db.query(`
        INSERT INTO teacher_selection_settings (department_id, rule_5_enabled, rule_5_day_1, rule_5_day_2)
        VALUES ($1, $2, $3, $4)
      `, [deptId, isEnabled, day1, day2]);
    }

    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Updated Rule 5 for Dept ${dept.name} (Rule 5: ${isEnabled ? 'ON' : 'OFF'}, Day 1: ${day1}, Day 2: ${day2})`, {
      department_id: deptId,
      rule_5_enabled: isEnabled,
      required_day_1: day1,
      required_day_2: day2
    }, deptId);

    const updatedRule5 = await getDepartmentRule5Settings(deptId);
    res.json({ message: 'Rule 5 configuration saved successfully', rule_5: updatedRule5 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin Rule 5 Teacher Progress & Emergency Overrides Table
router.get('/api/teaching/admin/rule5-progress', async (req, res) => {
  try {
    const departmentId = req.query.department_id ? parseInt(req.query.department_id) : 1;
    const [dept, rule5, teachers, overrides, allSelections] = await Promise.all([
      db.get(`SELECT id, name, code FROM departments WHERE id = $1`, [departmentId]),
      getDepartmentRule5Settings(departmentId),
      db.all(`SELECT id, username, full_name, email, phone, is_active FROM users WHERE role = 'teacher' AND department_id = $1 ORDER BY full_name ASC`, [departmentId]),
      db.all(`SELECT * FROM teacher_selection_rule5_overrides WHERE department_id = $1`, [departmentId]),
      db.all(`SELECT teacher_id, day, count(*)::int as count FROM teacher_selections WHERE department_id = $1 GROUP BY teacher_id, day`, [departmentId])
    ]);

    const overrideMap = new Map();
    (overrides || []).forEach(o => overrideMap.set(o.teacher_id, o));

    const selectionsByTeacher = new Map();
    (allSelections || []).forEach(s => {
      if (!selectionsByTeacher.has(s.teacher_id)) selectionsByTeacher.set(s.teacher_id, {});
      selectionsByTeacher.get(s.teacher_id)[s.day] = s.count;
    });

    const day1 = rule5.required_day_1 || 'Monday';
    const day2 = rule5.required_day_2 || 'Tuesday';

    let countNotStarted = 0;
    let countDay1Completed = 0;
    let countBothCompleted = 0;
    let countEmergencyOverrides = 0;

    const teacherProgress = teachers.map(t => {
      const tSelections = selectionsByTeacher.get(t.id) || {};
      const day1Count = tSelections[day1] || 0;
      const day2Count = tSelections[day2] || 0;
      const override = overrideMap.get(t.id);
      const hasOverride = Boolean(override);

      if (hasOverride) countEmergencyOverrides++;

      const day1Completed = day1Count > 0;
      const day2Completed = day2Count > 0;
      const day2Unlocked = day1Completed || day2Count > 0 || hasOverride;
      const bothCompleted = day1Completed && day2Completed;

      let status = 'Not Started';
      if (bothCompleted) {
        status = 'Completed';
        countBothCompleted++;
      } else if (day1Completed) {
        status = '1/2 Days';
        countDay1Completed++;
      } else if (hasOverride) {
        status = 'Emergency Override';
      } else {
        countNotStarted++;
      }

      return {
        teacher_id: t.id,
        username: t.username,
        full_name: t.full_name,
        is_active: t.is_active,
        day1,
        day2,
        day1_count: day1Count,
        day1_completed: day1Completed,
        day2_count: day2Count,
        day2_unlocked: day2Unlocked,
        day2_completed: day2Completed,
        has_override: hasOverride,
        override_reason: override ? override.reason : null,
        override_by: override ? override.unlocked_by_name : null,
        override_date: override ? override.created_at : null,
        status
      };
    });

    res.json({
      department_id: departmentId,
      department_name: dept ? dept.name : 'MEDIA',
      rule_5: rule5,
      rule_5_day_1: day1,
      rule_5_day_2: day2,
      stats: {
        total_teachers: teachers.length,
        not_started: countNotStarted,
        day1_completed: countDay1Completed,
        both_completed: countBothCompleted,
        emergency_overrides: countEmergencyOverrides,
        overrides: countEmergencyOverrides
      },
      teachers: teacherProgress
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin Emergency Unlock Required Day 2 for a specific teacher
router.post('/api/teaching/admin/rule5-emergency-unlock', async (req, res) => {
  const { teacher_id, department_id, day, reason, admin_id, admin_name } = req.body;
  if (!teacher_id) return res.status(400).json({ error: 'Teacher ID is required' });
  if (!reason || !reason.trim()) return res.status(400).json({ error: 'Reason for emergency unlock is mandatory.' });

  try {
    const teacher = await db.get(`SELECT id, full_name, department_id FROM users WHERE id = $1 AND role = 'teacher'`, [teacher_id]);
    if (!teacher) return res.status(404).json({ error: 'Teacher not found' });

    const deptId = department_id ? parseInt(department_id) : (teacher.department_id || 1);
    const rule5 = await getDepartmentRule5Settings(deptId);
    const unlockDay = day ? day.trim() : (rule5.required_day_2 || 'Tuesday');

    await db.query(`
      INSERT INTO teacher_selection_rule5_overrides (department_id, teacher_id, day, unlocked_by, unlocked_by_name, reason)
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (teacher_id, day)
      DO UPDATE SET
        reason = EXCLUDED.reason,
        unlocked_by = EXCLUDED.unlocked_by,
        unlocked_by_name = EXCLUDED.unlocked_by_name,
        created_at = CURRENT_TIMESTAMP
    `, [deptId, teacher_id, unlockDay, admin_id || null, admin_name || 'Admin', reason.trim()]);

    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Emergency Unlocked ${unlockDay} for Teacher: ${teacher.full_name}`, {
      teacher_id: teacher.id,
      teacher_name: teacher.full_name,
      department_id: deptId,
      day: unlockDay,
      reason: reason.trim()
    }, deptId);

    res.json({
      success: true,
      message: `Successfully granted emergency unlock on ${unlockDay} for ${teacher.full_name}.`,
      teacher_id,
      day: unlockDay
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin Remove Emergency Unlock Override
router.post('/api/teaching/admin/rule5-remove-override', async (req, res) => {
  const { teacher_id, admin_id, admin_name } = req.body;
  if (!teacher_id) return res.status(400).json({ error: 'Teacher ID is required' });
  try {
    const teacher = await db.get(`SELECT id, full_name, department_id FROM users WHERE id = $1`, [teacher_id]);
    await db.query(`DELETE FROM teacher_selection_rule5_overrides WHERE teacher_id = $1`, [teacher_id]);

    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Removed emergency unlock for Teacher: ${teacher ? teacher.full_name : teacher_id}`, {
      teacher_id,
      department_id: teacher ? teacher.department_id : null
    }, teacher ? teacher.department_id : null);

    res.json({ success: true, message: 'Emergency unlock override removed successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Dedicated POST Endpoint for Selection Rules (Rule 4 Configuration)
router.post('/api/teaching/admin/rules', async (req, res) => {
  const {
    department_id,
    rule_4_enabled,
    group_a_start_class_id,
    group_a_end_class_id,
    group_b_start_class_id,
    group_b_end_class_id,
    admin_id,
    admin_name
  } = req.body;

  const deptId = department_id ? parseInt(department_id) : 1;
  const isEnabled = Boolean(rule_4_enabled);

  try {
    const dept = await db.get(`SELECT id, name FROM departments WHERE id = $1`, [deptId]);
    if (!dept) {
      return res.status(404).json({ error: 'Department not found.' });
    }

    const gAStart = group_a_start_class_id ? parseInt(group_a_start_class_id) : null;
    const gAEnd = group_a_end_class_id ? parseInt(group_a_end_class_id) : null;
    const gBStart = group_b_start_class_id ? parseInt(group_b_start_class_id) : null;
    const gBEnd = group_b_end_class_id ? parseInt(group_b_end_class_id) : null;

    if (isEnabled) {
      if (!gAStart || !gAEnd || !gBStart || !gBEnd) {
        return res.status(400).json({ error: 'Please select valid start and end classes for both Group A and Group B.' });
      }

      const classes = await getDepartmentAssignedClasses(deptId);

      if (classes.length === 0) {
        return res.status(400).json({ error: 'No classes found for this department. Please assign classes first.' });
      }

      const classIndexMap = new Map();
      classes.forEach((c, idx) => classIndexMap.set(c.id, idx));

      const idxAStart = classIndexMap.get(gAStart);
      const idxAEnd = classIndexMap.get(gAEnd);
      const idxBStart = classIndexMap.get(gBStart);
      const idxBEnd = classIndexMap.get(gBEnd);

      if (idxAStart === undefined || idxAEnd === undefined) {
        return res.status(400).json({ error: 'Selected Group A classes do not belong to this department.' });
      }
      if (idxBStart === undefined || idxBEnd === undefined) {
        return res.status(400).json({ error: 'Selected Group B classes do not belong to this department.' });
      }

      if (idxAStart > idxAEnd) {
        return res.status(400).json({ error: 'Group A Start class must not come after Group A End class.' });
      }
      if (idxBStart > idxBEnd) {
        return res.status(400).json({ error: 'Group B Start class must not come after Group B End class.' });
      }

      // Overlap check
      const minA = Math.min(idxAStart, idxAEnd);
      const maxA = Math.max(idxAStart, idxAEnd);
      const minB = Math.min(idxBStart, idxBEnd);
      const maxB = Math.max(idxBStart, idxBEnd);

      if (maxA >= minB && maxB >= minA) {
        return res.status(400).json({ error: 'Group A and Group B class ranges cannot overlap.' });
      }
    }

    const existing = await db.get(`SELECT id FROM teacher_selection_settings WHERE department_id = $1 ORDER BY id DESC LIMIT 1`, [deptId]);
    if (existing) {
      await db.run(`
        UPDATE teacher_selection_settings
        SET rule_4_enabled = $1,
            group_a_start_class_id = $2,
            group_a_end_class_id = $3,
            group_b_start_class_id = $4,
            group_b_end_class_id = $5,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $6
      `, [isEnabled, gAStart, gAEnd, gBStart, gBEnd, existing.id]);
    } else {
      await db.run(`
        INSERT INTO teacher_selection_settings (department_id, rule_4_enabled, group_a_start_class_id, group_a_end_class_id, group_b_start_class_id, group_b_end_class_id)
        VALUES ($1, $2, $3, $4, $5, $6)
      `, [deptId, isEnabled, gAStart, gAEnd, gBStart, gBEnd]);
    }

    await db.query(`
      INSERT INTO student_selection_rule_settings (department_id, rule_4_enabled, group_a_start_class_id, group_a_end_class_id, group_b_start_class_id, group_b_end_class_id, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
      ON CONFLICT (department_id)
      DO UPDATE SET
        rule_4_enabled = EXCLUDED.rule_4_enabled,
        group_a_start_class_id = EXCLUDED.group_a_start_class_id,
        group_a_end_class_id = EXCLUDED.group_a_end_class_id,
        group_b_start_class_id = EXCLUDED.group_b_start_class_id,
        group_b_end_class_id = EXCLUDED.group_b_end_class_id,
        updated_at = CURRENT_TIMESTAMP
    `, [deptId, isEnabled, gAStart, gAEnd, gBStart, gBEnd]);

    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Updated Selection Rules for Dept ${dept.name} (Rule 4: ${isEnabled ? 'ON' : 'OFF'})`, {
      department_id: deptId,
      rule_4_enabled: isEnabled,
      group_a_start_class_id: gAStart,
      group_a_end_class_id: gAEnd,
      group_b_start_class_id: gBStart,
      group_b_end_class_id: gBEnd
    }, deptId);

    const updatedRule4 = await getDepartmentRule4Settings(deptId);
    res.json({ message: 'Selection rules saved successfully', rule_4: updatedRule4 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/api/teaching/admin/settings', async (req, res) => {
  const {
    department_id,
    start_datetime,
    end_datetime,
    is_open,
    is_locked,
    is_timetable_published,
    allow_edit,
    min_periods,
    max_periods,
    active_days,
    rule_4_enabled,
    group_a_start_class_id,
    group_a_end_class_id,
    group_b_start_class_id,
    group_b_end_class_id,
    admin_name,
    admin_id
  } = req.body;
  const deptId = department_id ? parseInt(department_id) : 1;
  const cleanActiveDays = active_days || 'Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday';

  try {
    const existing = await db.get(`SELECT id, is_locked, rule_4_enabled, group_a_start_class_id, group_a_end_class_id, group_b_start_class_id, group_b_end_class_id FROM teacher_selection_settings WHERE department_id = $1 ORDER BY id DESC LIMIT 1`, [deptId]);
    const r4Enabled = rule_4_enabled !== undefined ? Boolean(rule_4_enabled) : (existing ? existing.rule_4_enabled : false);
    const isLockedVal = is_locked !== undefined ? Boolean(is_locked) : (existing ? Boolean(existing.is_locked) : false);
    const gAStart = group_a_start_class_id !== undefined ? (group_a_start_class_id ? parseInt(group_a_start_class_id) : null) : (existing ? existing.group_a_start_class_id : null);
    const gAEnd = group_a_end_class_id !== undefined ? (group_a_end_class_id ? parseInt(group_a_end_class_id) : null) : (existing ? existing.group_a_end_class_id : null);
    const gBStart = group_b_start_class_id !== undefined ? (group_b_start_class_id ? parseInt(group_b_start_class_id) : null) : (existing ? existing.group_b_start_class_id : null);
    const gBEnd = group_b_end_class_id !== undefined ? (group_b_end_class_id ? parseInt(group_b_end_class_id) : null) : (existing ? existing.group_b_end_class_id : null);

    if (existing) {
      await db.run(`
        UPDATE teacher_selection_settings
        SET start_datetime = $1, end_datetime = $2, is_open = $3, is_timetable_published = $4,
            allow_edit = $5, min_periods = $6, max_periods = $7, active_days = $8,
            rule_4_enabled = $9, group_a_start_class_id = $10, group_a_end_class_id = $11, group_b_start_class_id = $12, group_b_end_class_id = $13,
            is_locked = $14, updated_at = CURRENT_TIMESTAMP
        WHERE id = $15
      `, [
        start_datetime || null,
        end_datetime || null,
        is_open !== undefined ? is_open : true,
        is_timetable_published !== undefined ? is_timetable_published : true,
        allow_edit !== undefined ? allow_edit : true,
        min_periods || 2,
        max_periods || 3,
        cleanActiveDays,
        r4Enabled,
        gAStart,
        gAEnd,
        gBStart,
        gBEnd,
        isLockedVal,
        existing.id
      ]);
    } else {
      await db.run(`
        INSERT INTO teacher_selection_settings (department_id, start_datetime, end_datetime, is_open, is_timetable_published, allow_edit, min_periods, max_periods, active_days, rule_4_enabled, group_a_start_class_id, group_a_end_class_id, group_b_start_class_id, group_b_end_class_id, is_locked)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
      `, [
        deptId,
        start_datetime || null,
        end_datetime || null,
        is_open !== undefined ? is_open : true,
        is_timetable_published !== undefined ? is_timetable_published : true,
        allow_edit !== undefined ? allow_edit : true,
        min_periods || 2,
        max_periods || 3,
        cleanActiveDays,
        r4Enabled,
        gAStart,
        gAEnd,
        gBStart,
        gBEnd,
        isLockedVal
      ]);
    }

    // Sync to departments table as well
    await db.query(`UPDATE departments SET active_days = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`, [cleanActiveDays, deptId]);

    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Updated Selection Settings for Dept ${deptId} (Locked: ${isLockedVal}, Active Days: ${cleanActiveDays})`, {
      department_id: deptId, start_datetime, end_datetime, is_open, is_locked: isLockedVal, is_timetable_published, min_periods, max_periods, active_days: cleanActiveDays
    }, deptId);

    res.json({ message: 'Settings saved successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/api/teaching/admin/toggle-status', async (req, res) => {
  const { department_id, is_open, admin_id, admin_name } = req.body;
  try {
    const isOpenBool = Boolean(is_open);
    const targetDeptId = (department_id && department_id !== 'all') ? parseInt(department_id) : null;

    if (targetDeptId && !isNaN(targetDeptId)) {
      if (isOpenBool) {
        await db.query(`
          INSERT INTO teacher_selection_settings (department_id, is_open, is_timetable_published, allow_edit, min_periods, max_periods, start_datetime, updated_at)
          VALUES ($1, true, true, true, 2, 3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
          ON CONFLICT (department_id)
          DO UPDATE SET 
            is_open = true,
            start_datetime = CASE WHEN teacher_selection_settings.start_datetime > CURRENT_TIMESTAMP THEN CURRENT_TIMESTAMP ELSE teacher_selection_settings.start_datetime END,
            end_datetime = CASE WHEN teacher_selection_settings.end_datetime < CURRENT_TIMESTAMP THEN NULL ELSE teacher_selection_settings.end_datetime END,
            updated_at = CURRENT_TIMESTAMP
        `, [targetDeptId]);
      } else {
        await db.query(`
          INSERT INTO teacher_selection_settings (department_id, is_open, is_timetable_published, allow_edit, min_periods, max_periods, updated_at)
          VALUES ($1, false, true, true, 2, 3, CURRENT_TIMESTAMP)
          ON CONFLICT (department_id)
          DO UPDATE SET is_open = false, updated_at = CURRENT_TIMESTAMP
        `, [targetDeptId]);
      }
    } else {
      const depts = await db.all(`SELECT id FROM departments`);
      if (depts && depts.length > 0) {
        for (const d of depts) {
          if (isOpenBool) {
            await db.query(`
              INSERT INTO teacher_selection_settings (department_id, is_open, is_timetable_published, allow_edit, min_periods, max_periods, start_datetime, updated_at)
              VALUES ($1, true, true, true, 2, 3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
              ON CONFLICT (department_id)
              DO UPDATE SET 
                is_open = true,
                start_datetime = CASE WHEN teacher_selection_settings.start_datetime > CURRENT_TIMESTAMP THEN CURRENT_TIMESTAMP ELSE teacher_selection_settings.start_datetime END,
                end_datetime = CASE WHEN teacher_selection_settings.end_datetime < CURRENT_TIMESTAMP THEN NULL ELSE teacher_selection_settings.end_datetime END,
                updated_at = CURRENT_TIMESTAMP
            `, [d.id]);
          } else {
            await db.query(`
              INSERT INTO teacher_selection_settings (department_id, is_open, is_timetable_published, allow_edit, min_periods, max_periods, updated_at)
              VALUES ($1, false, true, true, 2, 3, CURRENT_TIMESTAMP)
              ON CONFLICT (department_id)
              DO UPDATE SET is_open = false, updated_at = CURRENT_TIMESTAMP
            `, [d.id]);
          }
        }
      } else {
        await db.query(`UPDATE teacher_selection_settings SET is_open = $1, updated_at = CURRENT_TIMESTAMP`, [isOpenBool]);
      }
    }

    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', isOpenBool ? 'Opened Subject Selection' : 'Closed Subject Selection', { department_id }, targetDeptId);
    res.json({ success: true, is_open: isOpenBool, message: `Subject Selection is now ${isOpenBool ? 'OPEN' : 'CLOSED'}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/api/teaching/admin/toggle-lock', async (req, res) => {
  const { department_id, is_locked, admin_id, admin_name } = req.body;
  try {
    const isLockedBool = Boolean(is_locked);
    const targetDeptId = (department_id && department_id !== 'all') ? parseInt(department_id) : null;

    if (targetDeptId && !isNaN(targetDeptId)) {
      await db.query(`
        INSERT INTO teacher_selection_settings (department_id, is_locked, is_open, is_timetable_published, allow_edit, min_periods, max_periods, updated_at)
        VALUES ($1, $2, true, true, true, 2, 3, CURRENT_TIMESTAMP)
        ON CONFLICT (department_id)
        DO UPDATE SET is_locked = $2, updated_at = CURRENT_TIMESTAMP
      `, [targetDeptId, isLockedBool]);
    } else {
      const depts = await db.all(`SELECT id FROM departments`);
      if (depts && depts.length > 0) {
        for (const d of depts) {
          await db.query(`
            INSERT INTO teacher_selection_settings (department_id, is_locked, is_open, is_timetable_published, allow_edit, min_periods, max_periods, updated_at)
            VALUES ($1, $2, true, true, true, 2, 3, CURRENT_TIMESTAMP)
            ON CONFLICT (department_id)
            DO UPDATE SET is_locked = $2, updated_at = CURRENT_TIMESTAMP
          `, [d.id, isLockedBool]);
        }
      } else {
        await db.query(`UPDATE teacher_selection_settings SET is_locked = $1, updated_at = CURRENT_TIMESTAMP`, [isLockedBool]);
      }
    }

    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', isLockedBool ? 'Locked Subject Selections (Allocations Frozen)' : 'Unlocked Subject Selections (Modifications Allowed)', { department_id }, targetDeptId);
    res.json({ success: true, is_locked: isLockedBool, message: `Subject Selection is now ${isLockedBool ? 'LOCKED' : 'UNLOCKED'}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------
// 2. PERIOD SETTINGS (DEPARTMENT-SCOPED)
// -------------------------------------------------------------
router.get('/api/teaching/period-settings', async (req, res) => {
  try {
    let departmentId = req.query.department_id ? parseInt(req.query.department_id) : null;
    const teacherId = req.query.teacher_id ? parseInt(req.query.teacher_id) : null;

    if (!departmentId && teacherId) {
      const teacher = await db.get(`SELECT department_id FROM users WHERE id = $1`, [teacherId]);
      if (teacher && teacher.department_id) {
        departmentId = teacher.department_id;
      }
    }
    if (!departmentId || isNaN(departmentId)) departmentId = 1;

    const dbSettings = await db.all(`
      SELECT day, period, time_slot, is_enabled, department_id
      FROM teacher_selection_period_settings
      WHERE department_id = $1
      ORDER BY 
        CASE day 
          WHEN 'Sunday' THEN 1 
          WHEN 'Monday' THEN 2 
          WHEN 'Tuesday' THEN 3 
          WHEN 'Wednesday' THEN 4 
          WHEN 'Thursday' THEN 5 
          WHEN 'Friday' THEN 6 
          WHEN 'Saturday' THEN 7 
          ELSE 8 
        END, period ASC
    `, [departmentId]);

    const timeSlots = {
      1: '7:30–8:15', 2: '8:15–9:00', 3: '9:00–9:45', 4: '10:30–11:15',
      5: '11:25–12:10', 6: '12:10–12:55', 7: '2:00–2:40', 8: '2:40–3:20', 9: '3:30–4:10'
    };
    const allDays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const fullSettings = [];

    for (const day of allDays) {
      for (let p = 1; p <= 9; p++) {
        const existing = (dbSettings || []).find(s => s.day === day && s.period === p);
        if (existing) {
          fullSettings.push({
            day,
            period: p,
            time_slot: existing.time_slot || timeSlots[p] || '',
            is_enabled: existing.is_enabled !== false,
            department_id: departmentId
          });
        } else {
          fullSettings.push({
            day,
            period: p,
            time_slot: timeSlots[p] || '',
            is_enabled: true,
            department_id: departmentId
          });
        }
      }
    }

    res.json(fullSettings);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/api/teaching/admin/period-settings/toggle', async (req, res) => {
  const { department_id, day, period, is_enabled, admin_id, admin_name } = req.body;
  const deptId = (department_id && department_id !== 'all') ? parseInt(department_id) : 1;
  if (!day || period === undefined || is_enabled === undefined) {
    return res.status(400).json({ error: 'Missing day, period, or is_enabled status' });
  }
  try {
    const periodNum = parseInt(period);
    const existing = await db.get(
      `SELECT id FROM teacher_selection_period_settings WHERE department_id = $1 AND day = $2 AND period = $3`,
      [deptId, day, periodNum]
    );
    if (existing) {
      await db.query(
        `UPDATE teacher_selection_period_settings SET is_enabled = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
        [Boolean(is_enabled), existing.id]
      );
    } else {
      await db.query(
        `INSERT INTO teacher_selection_period_settings (department_id, day, period, is_enabled) VALUES ($1, $2, $3, $4)`,
        [deptId, day, periodNum, Boolean(is_enabled)]
      );
    }

    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Dept ${deptId} Period ${day} P${period} ${is_enabled ? 'Enabled' : 'Disabled'}`, {}, deptId);
    res.json({ message: `Period ${day} P${period} is now ${is_enabled ? 'AVAILABLE' : 'DISABLED'}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/api/teaching/admin/period-settings/bulk', async (req, res) => {
  const { department_id, settings, admin_id, admin_name } = req.body;
  const deptId = (department_id && department_id !== 'all') ? parseInt(department_id) : 1;
  if (!Array.isArray(settings)) {
    return res.status(400).json({ error: 'Settings array required' });
  }
  try {
    for (const item of settings) {
      const periodNum = parseInt(item.period);
      const existing = await db.get(
        `SELECT id FROM teacher_selection_period_settings WHERE department_id = $1 AND day = $2 AND period = $3`,
        [deptId, item.day, periodNum]
      );
      if (existing) {
        await db.query(
          `UPDATE teacher_selection_period_settings SET is_enabled = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
          [Boolean(item.is_enabled), existing.id]
        );
      } else {
        await db.query(
          `INSERT INTO teacher_selection_period_settings (department_id, day, period, is_enabled) VALUES ($1, $2, $3, $4)`,
          [deptId, item.day, periodNum, Boolean(item.is_enabled)]
        );
      }
    }
    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Bulk updated period settings for Dept ${deptId}`, {}, deptId);
    res.json({ message: 'Period settings updated successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------
// 3. TEACHER MANAGEMENT (DEPARTMENT-SCOPED)
// -------------------------------------------------------------
router.get('/api/teaching/admin/teachers', async (req, res) => {
  try {
    const departmentId = req.query.department_id ? parseInt(req.query.department_id) : null;
    let whereClause = `WHERE u.role = 'teacher'`;
    const params = [];

    if (departmentId && !isNaN(departmentId)) {
      params.push(departmentId);
      whereClause += ` AND u.department_id = $${params.length}`;
    }

    const teachers = await db.all(`
      SELECT 
        u.id, 
        u.username, 
        u.full_name, 
        u.email, 
        u.phone,
        u.department_id,
        COALESCE(d.name, 'MEDIA') as department_name,
        COALESCE(d.code, 'MEDIA') as department_code,
        COALESCE(u.is_active, true) as is_active, 
        u.created_at,
        COUNT(ts.id)::int as selected_count,
        COALESCE(
          json_agg(
            json_build_object(
              'id', ts.id,
              'day', ts.day,
              'period', ts.period,
              'class_name', ts.class_name,
              'subject', ts.subject,
              'selected_at', ts.selected_at
            )
          ) FILTER (WHERE ts.id IS NOT NULL), '[]'::json
        ) as selections
      FROM users u
      LEFT JOIN departments d ON u.department_id = d.id
      LEFT JOIN teacher_selections ts ON u.id = ts.teacher_id
      ${whereClause}
      GROUP BY u.id, d.name, d.code
      ORDER BY u.full_name ASC
    `, params);

    const result = teachers.map(t => {
      let status = 'Pending';
      if (t.selected_count >= 2) {
        status = 'Completed';
      } else if (t.selected_count > 0) {
        status = 'In Progress';
      }
      return {
        ...t,
        status
      };
    });

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/api/teaching/admin/teachers', async (req, res) => {
  const { department_id, username, password, full_name, email, phone, admin_id, admin_name } = req.body;
  const deptId = department_id ? parseInt(department_id) : 1;

  if (!username || !password || !full_name) {
    return res.status(400).json({ error: 'Username, password, and full name are required' });
  }
  try {
    const cleanUsername = username.trim().toLowerCase();
    const existing = await db.get(`SELECT id FROM users WHERE LOWER(username) = $1`, [cleanUsername]);
    if (existing) {
      return res.status(400).json({ error: 'A user with this username already exists' });
    }

    const inserted = await db.run(`
      INSERT INTO users (username, password, full_name, email, phone, role, department_id, is_active)
      VALUES ($1, $2, $3, $4, $5, 'teacher', $6, true)
      RETURNING id
    `, [cleanUsername, password.trim(), full_name.trim(), email || `${cleanUsername}@school.com`, phone || '', deptId]);

    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Added Teacher: ${full_name} to Dept ${deptId}`, {}, deptId);
    res.json({ message: 'Teacher added successfully', id: inserted.lastInsertRowid });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/api/teaching/admin/teachers/:id', async (req, res) => {
  const teacherId = req.params.id;
  const { department_id, username, password, full_name, email, phone, is_active, admin_id, admin_name } = req.body;
  try {
    let sql = `UPDATE users SET full_name = $1, email = $2, phone = $3, is_active = $4`;
    const params = [full_name.trim(), email || '', phone || '', is_active !== undefined ? Boolean(is_active) : true];

    if (department_id) {
      params.push(parseInt(department_id));
      sql += `, department_id = $${params.length}`;
    }

    if (username && username.trim() !== '') {
      sql += `, username = $${params.length + 1}`;
      params.push(username.trim().toLowerCase());
    }
    if (password && password.trim() !== '') {
      sql += `, password = $${params.length + 1}`;
      params.push(password.trim());
    }

    sql += ` WHERE id = $${params.length + 1} AND role = 'teacher'`;
    params.push(teacherId);

    await db.run(sql, params);
    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Updated Teacher: ${full_name} (ID: ${teacherId})`, {}, department_id ? parseInt(department_id) : null);
    res.json({ message: 'Teacher updated successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/api/teaching/admin/teachers/:id', async (req, res) => {
  const teacherId = req.params.id;
  const { admin_id, admin_name } = req.body;
  try {
    const teacher = await db.get(`SELECT full_name, department_id FROM users WHERE id = $1 AND role = 'teacher'`, [teacherId]);
    await db.query(`DELETE FROM teacher_selections WHERE teacher_id = $1`, [teacherId]);
    await db.query(`DELETE FROM users WHERE id = $1 AND role = 'teacher'`, [teacherId]);
    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Deleted Teacher: ${teacher ? teacher.full_name : teacherId}`, {}, teacher ? teacher.department_id : null);
    res.json({ message: 'Teacher deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Bulk Import Teachers from CSV (Department-aware)
router.post('/api/teaching/admin/teachers/import-csv', async (req, res) => {
  const { teachers, department_id, admin_id, admin_name } = req.body;
  if (!Array.isArray(teachers) || teachers.length === 0) {
    return res.status(400).json({ error: 'No teacher rows provided for import.' });
  }

  const defaultDeptId = department_id ? parseInt(department_id) : 1;
  const deptMap = {};
  const allDepts = await db.all(`SELECT id, name, code FROM departments`);
  allDepts.forEach(d => {
    deptMap[d.code.toUpperCase()] = d.id;
    deptMap[d.name.toUpperCase()] = d.id;
    deptMap[d.id] = d.id;
  });

  let importedCount = 0;
  let updatedCount = 0;
  let errors = [];

  try {
    const cleanRows = [];
    const candidateUsernames = [];
    for (let i = 0; i < teachers.length; i++) {
      const row = teachers[i];
      const fullName = (row.full_name || row.name || row.fullname || row.teacher_name || '').trim();
      let username = (row.username || row.user_name || '').trim().toLowerCase();
      const password = (row.password || 'teacher123').trim();
      const email = (row.email || (username ? `${username}@school.com` : '')).trim();
      const phone = (row.phone || row.mobile || row.contact || '').trim();

      let rowDept = (row.department || row.Department || row.dept || row.dept_code || '').toString().trim().toUpperCase();
      let teacherDeptId = defaultDeptId;
      if (rowDept && deptMap[rowDept]) {
        teacherDeptId = deptMap[rowDept];
      }

      if (!fullName) {
        errors.push(`Row ${i + 1}: Missing teacher name, skipped.`);
        continue;
      }

      if (!username) {
        username = fullName.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (!username) username = `teacher${Date.now() % 10000}_${i}`;
      }

      cleanRows.push({ fullName, username, password, email, phone, teacherDeptId });
      candidateUsernames.push(username);
    }

    if (cleanRows.length > 0) {
      await db.transaction(async (tx) => {
        const existingUsers = await tx.all(
          `SELECT id, LOWER(username) as uname FROM users WHERE LOWER(username) = ANY($1::text[])`,
          [candidateUsernames]
        );
        const existingMap = new Map(existingUsers.map(u => [u.uname, u.id]));
        const toInsert = [];

        for (const r of cleanRows) {
          const existingId = existingMap.get(r.username);
          if (existingId) {
            await tx.run(
              `UPDATE users SET full_name = $1, email = $2, phone = $3, department_id = $4, role = 'teacher', is_active = true WHERE id = $5`,
              [r.fullName, r.email, r.phone, r.teacherDeptId, existingId]
            );
            updatedCount++;
          } else {
            existingMap.set(r.username, -1); // avoid duplicate inserts inside same CSV
            toInsert.push(r);
          }
        }

        const chunkSize = 100;
        for (let i = 0; i < toInsert.length; i += chunkSize) {
          const chunk = toInsert.slice(i, i + chunkSize);
          const vals = [];
          const params = [];
          let pIdx = 1;
          for (const t of chunk) {
            vals.push(`($${pIdx}, $${pIdx + 1}, $${pIdx + 2}, $${pIdx + 3}, $${pIdx + 4}, 'teacher', $${pIdx + 5}, true)`);
            params.push(t.username, t.password, t.fullName, t.email, t.phone, t.teacherDeptId);
            pIdx += 6;
          }
          await tx.query(`
            INSERT INTO users (username, password, full_name, email, phone, role, department_id, is_active)
            VALUES ${vals.join(', ')}
          `, params);
          importedCount += chunk.length;
        }
      });
    }

    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Imported ${importedCount} and updated ${updatedCount} teachers via CSV.`);
    res.json({
      message: `Successfully processed ${importedCount + updatedCount} teacher(s) (${importedCount} new, ${updatedCount} updated).`,
      importedCount,
      updatedCount,
      errors: errors.length > 0 ? errors : undefined
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Clear All Teachers (Scoped to department if provided)
router.delete('/api/teaching/admin/teachers-clear-all', async (req, res) => {
  const { department_id, admin_id, admin_name } = req.body;
  try {
    if (department_id && department_id !== 'all') {
      const deptId = parseInt(department_id);
      await db.query(`DELETE FROM teacher_selections WHERE department_id = $1`, [deptId]);
      const del = await db.query(`DELETE FROM users WHERE role = 'teacher' AND department_id = $1`, [deptId]);
      invalidateCache('/api/teaching');
      await logTeacherAction(admin_id, admin_name || 'Admin', `Cleared teachers for department ID: ${deptId}`, {}, deptId);
      res.json({ message: `Successfully cleared ${del.rowCount || 0} teacher records for this department.` });
    } else {
      await db.query(`DELETE FROM teacher_selections`);
      const del = await db.query(`DELETE FROM users WHERE role = 'teacher'`);
      invalidateCache('/api/teaching');
      await logTeacherAction(admin_id, admin_name || 'Admin', `Cleared all teachers from all departments.`);
      res.json({ message: `Successfully cleared ${del.rowCount || 0} teacher records across all departments.` });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------
// 4. CLASSES & SUBJECTS MANAGEMENT (DEPARTMENT-SCOPED)
// -------------------------------------------------------------
router.get('/api/teaching/admin/classes', async (req, res) => {
  try {
    const departmentId = req.query.department_id ? parseInt(req.query.department_id) : null;
    if (departmentId && !isNaN(departmentId)) {
      // 1. Fetch assigned classes from department_classes mapping
      const classes = await db.all(`
        SELECT 
          c.id,
          c.name,
          COALESCE(d.name, 'MEDIA') as department_name,
          dc.department_id,
          dc.status,
          c.id as sort_order
        FROM department_classes dc
        JOIN classes c ON dc.class_id = c.id
        LEFT JOIN departments d ON dc.department_id = d.id
        WHERE dc.department_id = $1 AND dc.status = 'active'
        ORDER BY c.id ASC, c.name ASC
      `, [departmentId]);

      if (classes && classes.length > 0) {
        return res.json(classes);
      }

      // 2. Fallback to teacher_selection_classes
      const legacyClasses = await db.all(`
        SELECT c.id, c.name, COALESCE(d.name, 'MEDIA') as department_name, c.department_id, c.status, c.sort_order
        FROM teacher_selection_classes c
        LEFT JOIN departments d ON c.department_id = d.id
        WHERE c.department_id = $1 AND c.status = 'active'
        ORDER BY c.sort_order ASC, c.name ASC
      `, [departmentId]);
      return res.json(legacyClasses || []);
    }

    const classes = await db.all(`
      SELECT 
        c.id,
        c.name,
        COALESCE(d.name, 'MEDIA') as department_name,
        dc.department_id,
        dc.status,
        c.id as sort_order
      FROM department_classes dc
      JOIN classes c ON dc.class_id = c.id
      LEFT JOIN departments d ON dc.department_id = d.id
      WHERE dc.status = 'active'
      ORDER BY dc.department_id ASC, c.id ASC, c.name ASC
    `);
    res.json(classes);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/api/teaching/admin/classes', async (req, res) => {
  const { department_id, name, sort_order } = req.body;
  const deptId = department_id ? parseInt(department_id) : 1;
  if (!name) return res.status(400).json({ error: 'Class name is required' });
  try {
    const cleanName = name.trim();
    // 1. Ensure master class exists in classes table
    let masterClass = await db.get(`SELECT id FROM classes WHERE LOWER(TRIM(name)) = LOWER($1)`, [cleanName]);
    if (!masterClass) {
      const insertedMaster = await db.run(`INSERT INTO classes (name) VALUES ($1) RETURNING id`, [cleanName]);
      masterClass = { id: insertedMaster.lastInsertRowid };
    }

    // 2. Assign to department_classes
    await db.query(`
      INSERT INTO department_classes (department_id, class_id, status, updated_at)
      VALUES ($1, $2, 'active', CURRENT_TIMESTAMP)
      ON CONFLICT (department_id, class_id)
      DO UPDATE SET status = 'active', updated_at = CURRENT_TIMESTAMP
    `, [deptId, masterClass.id]);

    // 3. Keep teacher_selection_classes in sync
    await db.query(`
      INSERT INTO teacher_selection_classes (department_id, name, sort_order, status)
      VALUES ($1, $2, $3, 'active')
      ON CONFLICT (department_id, name)
      DO UPDATE SET status = 'active'
    `, [deptId, cleanName, sort_order || 0]);

    invalidateCache('/api/teaching');
    res.json({ message: 'Class added and assigned successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/api/teaching/admin/classes/:id', async (req, res) => {
  try {
    const classId = parseInt(req.params.id);
    await db.query(`UPDATE department_classes SET status = 'inactive', updated_at = CURRENT_TIMESTAMP WHERE class_id = $1`, [classId]);
    await db.query(`UPDATE teacher_selection_classes SET status = 'inactive' WHERE id = $1`, [classId]);
    invalidateCache('/api/teaching');
    res.json({ message: 'Class assignment removed successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/api/teaching/admin/subjects', async (req, res) => {
  try {
    const departmentId = req.query.department_id ? parseInt(req.query.department_id) : null;
    let sql = `
      SELECT s.*, COALESCE(d.name, 'MEDIA') as department_name
      FROM teacher_selection_subjects s
      LEFT JOIN departments d ON s.department_id = d.id
    `;
    const params = [];
    if (departmentId && !isNaN(departmentId)) {
      params.push(departmentId);
      sql += ` WHERE s.department_id = $1`;
    }
    sql += ` ORDER BY s.department_id ASC, s.name ASC`;

    const subjects = await db.all(sql, params);
    res.json(subjects);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/api/teaching/admin/subjects', async (req, res) => {
  const { department_id, name, code } = req.body;
  const deptId = department_id ? parseInt(department_id) : 1;
  if (!name) return res.status(400).json({ error: 'Subject name is required' });
  try {
    await db.query(`
      INSERT INTO teacher_selection_subjects (department_id, name, code, status)
      VALUES ($1, $2, $3, 'active')
      ON CONFLICT (department_id, name) DO NOTHING
    `, [deptId, name.trim(), (code || name).trim()]);
    res.json({ message: 'Subject added successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/api/teaching/admin/subjects/:id', async (req, res) => {
  try {
    await db.query(`DELETE FROM teacher_selection_subjects WHERE id = $1`, [req.params.id]);
    res.json({ message: 'Subject deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------
// 5. TIMETABLE MANAGEMENT & IMPORT (DEPARTMENT-SCOPED)
// -------------------------------------------------------------
router.get('/api/teaching/timetable', async (req, res) => {
  try {
    const departmentId = req.query.department_id ? parseInt(req.query.department_id) : null;
    let whereClause = `WHERE 1=1`;
    const params = [];

    if (departmentId && !isNaN(departmentId)) {
      params.push(departmentId);
      whereClause += ` AND t.department_id = $${params.length}`;
    }

    const timetable = await db.all(`
      SELECT 
        t.*, 
        COALESCE(d.name, 'MEDIA') as department_name,
        COALESCE(d.code, 'MEDIA') as department_code,
        ps.is_enabled as is_period_enabled
      FROM teacher_selection_timetable t
      LEFT JOIN departments d ON t.department_id = d.id
      LEFT JOIN teacher_selection_period_settings ps ON t.department_id = ps.department_id AND t.day = ps.day AND t.period = ps.period
      ${whereClause}
      ORDER BY t.department_id ASC, 
        CASE t.day 
          WHEN 'Sunday' THEN 1 
          WHEN 'Monday' THEN 2 
          WHEN 'Tuesday' THEN 3 
          WHEN 'Wednesday' THEN 4 
          WHEN 'Thursday' THEN 5 
          WHEN 'Friday' THEN 6 
          WHEN 'Saturday' THEN 7 
          ELSE 8 
        END, t.period ASC, t.class_name ASC
    `, params);

    res.json(timetable);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/api/teaching/admin/timetable/preview-import', async (req, res) => {
  const { rows, department_id } = req.body;
  if (!Array.isArray(rows) || rows.length === 0) {
    return res.status(400).json({ error: 'No timetable rows provided' });
  }

  const defaultDeptId = department_id ? parseInt(department_id) : 1;
  const deptMap = {};
  const allDepts = await db.all(`SELECT id, name, code FROM departments`);
  allDepts.forEach(d => {
    deptMap[d.code.toUpperCase()] = d.id;
    deptMap[d.name.toUpperCase()] = d.id;
    deptMap[d.id] = d.id;
  });

  const targetDept = allDepts.find(d => d.id === defaultDeptId) || { id: 1, name: 'MEDIA', code: 'MEDIA' };

  // Pre-fetch assigned classes for all departments concurrently
  const deptAssignedClassesMap = {};
  const assignedPerDept = await Promise.all(allDepts.map(d => getDepartmentAssignedClasses(d.id)));
  allDepts.forEach((d, idx) => {
    deptAssignedClassesMap[d.id] = new Set((assignedPerDept[idx] || []).map(c => c.name.trim().toLowerCase()));
  });

  const validatedRows = [];
  const errors = [];
  const seenKeys = new Set();

  rows.forEach((r, idx) => {
    const rowNum = idx + 1;
    const rowErrors = [];

    const rawDept = (r.department || r.Department || r.dept || r.dept_code || '').toString().trim().toUpperCase();
    let rowDeptId = defaultDeptId;
    if (rawDept && deptMap[rawDept]) {
      rowDeptId = deptMap[rawDept];
    }

    const rawDay = (r.day || r.Day || '').toString().trim();
    const rawPeriod = (r.period || r.Period || '').toString().trim().replace(/^P/i, '');
    const rawClass = (r.class_name || r.class || r.Class || r.Standard || '').toString().trim();
    const rawSubject = (r.subject || r.Subject || '').toString().trim();
    const rawTime = (r.time_slot || r.time || r.Time || '').toString().trim();

    // 1. Department match validation
    if (rawDept) {
      const parsedDeptId = deptMap[rawDept];
      if (parsedDeptId && parsedDeptId !== defaultDeptId) {
        rowErrors.push(`Department mismatch: Expected ${targetDept.name} (${targetDept.code}), Found ${rawDept}`);
      } else if (!parsedDeptId && rawDept !== targetDept.name.toUpperCase() && rawDept !== targetDept.code.toUpperCase()) {
        rowErrors.push(`Department mismatch: Expected ${targetDept.name} (${targetDept.code}), Found ${rawDept}`);
      }
    }

    // 2. Day validation (Sunday to Saturday)
    let day = '';
    if (/^sun/i.test(rawDay)) day = 'Sunday';
    else if (/^mon/i.test(rawDay)) day = 'Monday';
    else if (/^tue/i.test(rawDay)) day = 'Tuesday';
    else if (/^wed/i.test(rawDay)) day = 'Wednesday';
    else if (/^thu/i.test(rawDay)) day = 'Thursday';
    else if (/^fri/i.test(rawDay)) day = 'Friday';
    else if (/^sat/i.test(rawDay)) day = 'Saturday';
    else rowErrors.push('Day must be Sunday, Monday, Tuesday, Wednesday, Thursday, Friday, or Saturday');

    // 3. Period validation
    const period = parseInt(rawPeriod);
    if (isNaN(period) || period < 1 || period > 9) {
      rowErrors.push('Period must be a number between 1 and 9');
    }

    // 4. Class assignment validation
    const deptObj = allDepts.find(d => d.id === rowDeptId);
    const deptDisplayName = deptObj ? deptObj.name : targetDept.name;

    if (!rawClass) {
      rowErrors.push('Class is required');
    } else {
      const assignedSet = deptAssignedClassesMap[rowDeptId] || new Set();
      if (assignedSet.size === 0) {
        rowErrors.push(`No classes are assigned to ${deptDisplayName} Department. Please assign classes first.`);
      } else if (!assignedSet.has(rawClass.trim().toLowerCase())) {
        rowErrors.push(`Class "${rawClass}" is not assigned to ${deptDisplayName} Department.`);
      }
    }

    // 5. Subject validation
    if (!rawSubject) rowErrors.push('Subject is required');

    // 6. Duplicate slot check scoped to department
    const key = `${rowDeptId}_${day}_${period}_${rawClass.toLowerCase()}`;
    if (day && period && rawClass) {
      if (seenKeys.has(key)) {
        rowErrors.push('Duplicate slot in uploaded file for this department');
      } else {
        seenKeys.add(key);
      }
    }

    if (rowErrors.length > 0) {
      errors.push(`Row ${rowNum}: ${rowErrors.join(', ')}`);
    }

    validatedRows.push({
      row_number: rowNum,
      department_id: rowDeptId,
      department_name: deptDisplayName,
      day: day || rawDay,
      period: isNaN(period) ? rawPeriod : period,
      class_name: rawClass,
      subject: rawSubject,
      time_slot: rawTime,
      valid: rowErrors.length === 0,
      errors: rowErrors
    });
  });

  res.json({
    total_rows: rows.length,
    valid_rows: validatedRows.filter(r => r.valid).length,
    invalid_rows: validatedRows.filter(r => !r.valid).length,
    errors,
    preview: validatedRows
  });
});

router.post('/api/teaching/admin/timetable/confirm-import', async (req, res) => {
  const { rows, mode, department_id, admin_id, admin_name } = req.body;
  if (!Array.isArray(rows) || rows.length === 0) {
    return res.status(400).json({ error: 'No rows to import' });
  }

  const defaultDeptId = department_id ? parseInt(department_id) : 1;

  try {
    // Validate that all rows have assigned classes
    const assignedClasses = await getDepartmentAssignedClasses(defaultDeptId);
    const assignedNamesSet = new Set(assignedClasses.map(c => c.name.trim().toLowerCase()));

    // Deduplicate valid rows by (department_id, day, period, class_name) so batched ON CONFLICT DO UPDATE is safe
    const dedupMap = new Map();
    const subjectPairsMap = new Map();

    for (const r of rows) {
      if (!r.day || !r.period || !r.class_name || !r.subject) continue;
      const period = parseInt(r.period, 10);
      if (isNaN(period)) continue;

      const rowDeptId = r.department_id ? parseInt(r.department_id, 10) : defaultDeptId;
      const cleanClassName = r.class_name.trim();
      const cleanDay = r.day.trim();
      const cleanSubject = r.subject.trim();

      if (assignedNamesSet.size > 0 && !assignedNamesSet.has(cleanClassName.toLowerCase())) {
        continue;
      }

      const key = `${rowDeptId}::${cleanDay}::${period}::${cleanClassName.toLowerCase()}`;
      dedupMap.set(key, {
        deptId: rowDeptId,
        className: cleanClassName,
        day: cleanDay,
        period,
        timeSlot: r.time_slot || '',
        subject: cleanSubject
      });

      const subjKey = `${rowDeptId}::${cleanSubject}`;
      if (!subjectPairsMap.has(subjKey)) {
        subjectPairsMap.set(subjKey, { deptId: rowDeptId, name: cleanSubject });
      }
    }

    const validEntries = Array.from(dedupMap.values());
    const uniqueSubjects = Array.from(subjectPairsMap.values());
    let importedCount = 0;

    await db.transaction(async (tx) => {
      if (mode === 'replace') {
        if (department_id && department_id !== 'all') {
          await tx.query(`DELETE FROM teacher_selection_timetable WHERE department_id = $1`, [defaultDeptId]);
        } else {
          await tx.query(`DELETE FROM teacher_selection_timetable`);
        }
      }

      const chunkSize = 150;
      for (let i = 0; i < validEntries.length; i += chunkSize) {
        const chunk = validEntries.slice(i, i + chunkSize);
        const vals = [];
        const params = [];
        let pIdx = 1;
        for (const e of chunk) {
          vals.push(`($${pIdx}, $${pIdx + 1}, $${pIdx + 2}, $${pIdx + 3}, $${pIdx + 4}, $${pIdx + 5}, 'active')`);
          params.push(e.deptId, e.className, e.day, e.period, e.timeSlot, e.subject);
          pIdx += 6;
        }
        await tx.query(`
          INSERT INTO teacher_selection_timetable (department_id, class_name, day, period, time_slot, subject, status)
          VALUES ${vals.join(', ')}
          ON CONFLICT (department_id, day, period, class_name)
          DO UPDATE SET subject = EXCLUDED.subject, time_slot = COALESCE(EXCLUDED.time_slot, teacher_selection_timetable.time_slot)
        `, params);
        importedCount += chunk.length;
      }

      for (let i = 0; i < uniqueSubjects.length; i += chunkSize) {
        const chunk = uniqueSubjects.slice(i, i + chunkSize);
        const vals = [];
        const params = [];
        let pIdx = 1;
        for (const s of chunk) {
          vals.push(`($${pIdx}, $${pIdx + 1}, $${pIdx + 1}, 'active')`);
          params.push(s.deptId, s.name);
          pIdx += 2;
        }
        await tx.query(`
          INSERT INTO teacher_selection_subjects (department_id, name, code, status)
          VALUES ${vals.join(', ')}
          ON CONFLICT (department_id, name) DO NOTHING
        `, params);
      }
    });

    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Imported Timetable (${importedCount} rows, mode: ${mode || 'merge'}, dept: ${defaultDeptId})`, {}, defaultDeptId);
    res.json({ message: `Successfully imported ${importedCount} timetable entries` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/api/teaching/admin/timetable/entry', async (req, res) => {
  const { id, department_id, day, period, class_name, subject, time_slot, admin_id, admin_name } = req.body;
  const deptId = department_id ? parseInt(department_id) : 1;
  if (!day || !period || !class_name || !subject) {
    return res.status(400).json({ error: 'Day, Period, Class, and Subject are required' });
  }
  try {
    const periodNum = parseInt(period);
    const cleanClassName = class_name.trim();

    // Verify class is assigned to this department
    const assignedClasses = await getDepartmentAssignedClasses(deptId);
    const assignedNamesSet = new Set(assignedClasses.map(c => c.name.trim().toLowerCase()));

    if (assignedClasses.length > 0 && !assignedNamesSet.has(cleanClassName.toLowerCase())) {
      return res.status(400).json({ error: `Class "${cleanClassName}" is not assigned to this department. Please assign it in Department Class Assignment first.` });
    }

    if (id) {
      const slotId = parseInt(id);
      // Check if another slot in this department conflicts with new day/period/class
      const conflict = await db.get(
        `SELECT id FROM teacher_selection_timetable WHERE department_id = $1 AND day = $2 AND period = $3 AND class_name = $4 AND id != $5`,
        [deptId, day.trim(), periodNum, cleanClassName, slotId]
      );
      if (conflict) {
        return res.status(400).json({ error: `A slot for ${day.trim()}, Period ${periodNum}, and Class "${cleanClassName}" already exists in this department.` });
      }

      await db.query(`
        UPDATE teacher_selection_timetable 
        SET department_id = $1, class_name = $2, day = $3, period = $4, time_slot = $5, subject = $6
        WHERE id = $7
      `, [deptId, cleanClassName, day.trim(), periodNum, time_slot || '', subject.trim(), slotId]);

      // Sync teacher_selections if any
      await db.query(`
        UPDATE teacher_selections
        SET department_id = $1, day = $2, period = $3, class_name = $4, subject = $5
        WHERE timetable_id = $6
      `, [deptId, day.trim(), periodNum, cleanClassName, subject.trim(), slotId]);

      // Ensure subject exists
      await db.query(`INSERT INTO teacher_selection_subjects (department_id, name, code, status) VALUES ($1, $2, $2, 'active') ON CONFLICT (department_id, name) DO NOTHING`, [deptId, subject.trim()]);

      invalidateCache('/api/teaching');
      await logTeacherAction(admin_id, admin_name || 'Admin', `Updated timetable slot #${slotId} (Dept ${deptId}): ${day} P${periodNum} ${cleanClassName} - ${subject}`, {}, deptId);
      return res.json({ message: 'Timetable entry updated successfully' });
    }

    await db.query(`
      INSERT INTO teacher_selection_timetable (department_id, class_name, day, period, time_slot, subject, status)
      VALUES ($1, $2, $3, $4, $5, $6, 'active')
      ON CONFLICT (department_id, day, period, class_name)
      DO UPDATE SET subject = EXCLUDED.subject, time_slot = EXCLUDED.time_slot;
    `, [deptId, cleanClassName, day.trim(), periodNum, time_slot || '', subject.trim()]);

    // Ensure subject exists
    await db.query(`INSERT INTO teacher_selection_subjects (department_id, name, code, status) VALUES ($1, $2, $2, 'active') ON CONFLICT (department_id, name) DO NOTHING`, [deptId, subject.trim()]);

    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Added/Updated timetable slot (Dept ${deptId}): ${day} P${periodNum} ${cleanClassName} - ${subject}`, {}, deptId);
    res.json({ message: 'Timetable entry saved successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/api/teaching/admin/timetable/entry/:id', async (req, res) => {
  req.body.id = req.params.id;
  const { id, department_id, day, period, class_name, subject, time_slot, admin_id, admin_name } = req.body;
  const deptId = department_id ? parseInt(department_id) : 1;
  if (!day || !period || !class_name || !subject) {
    return res.status(400).json({ error: 'Day, Period, Class, and Subject are required' });
  }
  try {
    const slotId = parseInt(id);
    const periodNum = parseInt(period);
    const cleanClassName = class_name.trim();

    const conflict = await db.get(
      `SELECT id FROM teacher_selection_timetable WHERE department_id = $1 AND day = $2 AND period = $3 AND class_name = $4 AND id != $5`,
      [deptId, day.trim(), periodNum, cleanClassName, slotId]
    );
    if (conflict) {
      return res.status(400).json({ error: `A slot for ${day.trim()}, Period ${periodNum}, and Class "${cleanClassName}" already exists in this department.` });
    }

    await db.query(`
      UPDATE teacher_selection_timetable 
      SET department_id = $1, class_name = $2, day = $3, period = $4, time_slot = $5, subject = $6
      WHERE id = $7
    `, [deptId, cleanClassName, day.trim(), periodNum, time_slot || '', subject.trim(), slotId]);

    await db.query(`
      UPDATE teacher_selections
      SET department_id = $1, day = $2, period = $3, class_name = $4, subject = $5
      WHERE timetable_id = $6
    `, [deptId, day.trim(), periodNum, cleanClassName, subject.trim(), slotId]);

    await db.query(`INSERT INTO teacher_selection_subjects (department_id, name, code, status) VALUES ($1, $2, $2, 'active') ON CONFLICT (department_id, name) DO NOTHING`, [deptId, subject.trim()]);

    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Updated timetable slot #${slotId} (Dept ${deptId}): ${day} P${periodNum} ${cleanClassName} - ${subject}`, {}, deptId);
    res.json({ message: 'Timetable entry updated successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/api/teaching/admin/timetable/entry/:id', async (req, res) => {
  const { admin_id, admin_name } = req.body;
  try {
    const entry = await db.get(`SELECT * FROM teacher_selection_timetable WHERE id = $1`, [req.params.id]);
    await db.query(`DELETE FROM teacher_selection_timetable WHERE id = $1`, [req.params.id]);
    invalidateCache('/api/teaching');
    await logTeacherAction(admin_id, admin_name || 'Admin', `Deleted timetable slot ID: ${req.params.id}`, {}, entry ? entry.department_id : null);
    res.json({ message: 'Timetable slot deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Clear All / Bulk Delete Master Timetable (Scoped to selected department if provided)
router.delete(['/api/teaching/admin/timetable-clear-all', '/api/teaching/admin/timetable/clear-all'], async (req, res) => {
  const { department_id, admin_id, admin_name } = req.body;
  try {
    if (department_id && department_id !== 'all') {
      const deptId = parseInt(department_id);
      const dept = await db.get(`SELECT id, name, code FROM departments WHERE id = $1`, [deptId]);
      const deptName = dept ? `${dept.name} (${dept.code})` : `Dept #${deptId}`;

      // Delete associated teacher selections for this department
      await db.query(`DELETE FROM teacher_selections WHERE department_id = $1`, [deptId]);
      // Delete all timetable entries for this department
      const del = await db.query(`DELETE FROM teacher_selection_timetable WHERE department_id = $1`, [deptId]);

      invalidateCache('/api/teaching');
      await logTeacherAction(admin_id, admin_name || 'Admin', `Cleared master timetable (${del.rowCount || 0} slots removed) for department: ${deptName}`, {}, deptId);
      res.json({ message: `Successfully cleared ${del.rowCount || 0} timetable slots for ${deptName}.`, count: del.rowCount || 0 });
    } else {
      // Delete all selections across all departments
      await db.query(`DELETE FROM teacher_selections`);
      // Delete all timetable slots across all departments
      const del = await db.query(`DELETE FROM teacher_selection_timetable`);

      invalidateCache('/api/teaching');
      await logTeacherAction(admin_id, admin_name || 'Admin', `Cleared master timetable (${del.rowCount || 0} slots removed) across all departments.`);
      res.json({ message: `Successfully cleared ${del.rowCount || 0} timetable slots across all departments.`, count: del.rowCount || 0 });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------
// 6. TEACHER SELECTION FLOW & REAL-TIME CLASH PREVENTION ENGINE
// -------------------------------------------------------------
router.get('/api/teaching/slots', async (req, res) => {
  const teacherId = parseInt(req.query.teacher_id);
  try {
    let departmentId = req.query.department_id ? parseInt(req.query.department_id) : null;
    let teacherDeptName = 'MEDIA';

    if (teacherId) {
      const teacher = await db.get(`
        SELECT u.id, u.full_name, u.department_id, COALESCE(d.name, 'MEDIA') as department_name
        FROM users u
        LEFT JOIN departments d ON u.department_id = d.id
        WHERE u.id = $1
      `, [teacherId]);

      if (teacher && teacher.department_id) {
        departmentId = teacher.department_id;
        teacherDeptName = teacher.department_name;
      }
    }

    if (!departmentId) departmentId = 1;

    // Check if department has assigned classes
    const assignedClasses = await getDepartmentAssignedClasses(departmentId);
    if (!assignedClasses || assignedClasses.length === 0) {
      const dept = await db.get(`SELECT name, code FROM departments WHERE id = $1`, [departmentId]);
      return res.json({
        is_open: false,
        is_closed: true,
        has_classes: false,
        code: 'NO_CLASSES_ASSIGNED',
        reason: 'NO_CLASSES_ASSIGNED',
        message: 'No classes have been assigned to your department yet. Please contact the administrator.',
        department_id: departmentId,
        department_name: dept ? dept.name : teacherDeptName,
        server_time: new Date(),
        slots: [],
        period_settings: [],
        settings: {
          is_open: false,
          is_closed: true,
          has_classes: false,
          selection_status: 'NO_CLASSES',
          message: 'No classes have been assigned to your department yet.'
        }
      });
    }

    // Check Department Selection Status First (Closed State Protection & Data Privacy)
    const selectionStatus = await getDepartmentSelectionStatus(departmentId);
    if (!selectionStatus.isOpen) {
      const dept = await db.get(`SELECT name, code FROM departments WHERE id = $1`, [departmentId]);
      return res.json({
        is_open: false,
        is_closed: true,
        has_classes: true,
        code: 'SELECTION_CLOSED',
        reason: selectionStatus.reason,
        message: selectionStatus.message || 'Subject selection is currently closed.',
        department_id: departmentId,
        department_name: dept ? dept.name : teacherDeptName,
        start_datetime: selectionStatus.startDatetime,
        end_datetime: selectionStatus.endDatetime,
        server_time: new Date(),
        slots: [],
        period_settings: [],
        settings: {
          ...(selectionStatus.settings || {}),
          is_open: false,
          is_closed: true,
          selection_status: 'CLOSED'
        }
      });
    }

    const assignedNamesSet = new Set(assignedClasses.map(c => c.name.trim().toLowerCase()));

    const [slots, periodSettings, settings, dept, rule4, rule5Status] = await Promise.all([
      db.all(`
        SELECT 
          t.id, 
          t.department_id,
          t.day, 
          t.period, 
          t.time_slot, 
          t.class_name, 
          t.subject,
          ts.id as selection_id,
          ts.teacher_id as selected_teacher_id,
          u.full_name as selected_teacher_name,
          ps.is_enabled as is_period_enabled
        FROM teacher_selection_timetable t
        LEFT JOIN teacher_selections ts ON t.department_id = ts.department_id AND t.day = ts.day AND t.period = ts.period AND t.class_name = ts.class_name
        LEFT JOIN users u ON ts.teacher_id = u.id
        LEFT JOIN teacher_selection_period_settings ps ON t.department_id = ps.department_id AND t.day = ps.day AND t.period = ps.period
        WHERE t.department_id = $1 AND t.status = 'active'
        ORDER BY 
          CASE t.day 
            WHEN 'Sunday' THEN 1 
            WHEN 'Monday' THEN 2 
            WHEN 'Tuesday' THEN 3 
            WHEN 'Wednesday' THEN 4 
            WHEN 'Thursday' THEN 5 
            WHEN 'Friday' THEN 6 
            WHEN 'Saturday' THEN 7 
            ELSE 8 
          END, t.period ASC, t.class_name ASC
      `, [departmentId]),
      db.all(`SELECT day, period, time_slot, is_enabled FROM teacher_selection_period_settings WHERE department_id = $1`, [departmentId]),
      db.get(`SELECT * FROM teacher_selection_settings WHERE department_id = $1 ORDER BY id DESC LIMIT 1`, [departmentId]),
      db.get(`SELECT name, code FROM departments WHERE id = $1`, [departmentId]),
      getDepartmentRule4Settings(departmentId),
      teacherId ? getTeacherRule5Status(teacherId, departmentId) : getDepartmentRule5Settings(departmentId)
    ]);

    // Only return timetable slots for assigned classes
    const filteredSlots = slots.filter(s => assignedNamesSet.has(s.class_name.trim().toLowerCase()));

    const formattedSlots = filteredSlots.map(s => {
      let status = 'available';
      const isPeriodEnabled = s.is_period_enabled !== false;

      if (!isPeriodEnabled) {
        status = 'disabled_by_admin';
      } else if (s.selected_teacher_id) {
        if (teacherId && s.selected_teacher_id === teacherId) {
          status = 'selected_by_me';
        } else {
          status = 'locked_by_other';
        }
      } else if (rule5Status && (rule5Status.enabled || rule5Status.rule_5_enabled) && s.day === (rule5Status.day2 || rule5Status.required_day_2) && !rule5Status.day2_unlocked) {
        status = 'day_locked_rule5';
      }

      return {
        id: s.id,
        department_id: s.department_id,
        day: s.day,
        period: s.period,
        time_slot: s.time_slot,
        class_name: s.class_name,
        subject: s.subject,
        status,
        class_group: rule4 ? rule4.getClassGroup(s.class_name) : null,
        is_period_enabled: isPeriodEnabled,
        selected_by_name: status === 'locked_by_other' ? s.selected_teacher_name : null,
        my_selection_id: status === 'selected_by_me' ? s.selection_id : null
      };
    });

    const activeDays = (settings && settings.active_days) || (dept && dept.active_days) || 'Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday';

    res.json({
      is_open: true,
      is_closed: false,
      has_classes: true,
      code: 'SELECTION_OPEN',
      department_id: departmentId,
      department_name: dept ? dept.name : teacherDeptName,
      active_days: activeDays,
      slots: formattedSlots,
      period_settings: periodSettings,
      rule_4: rule4,
      rule_5: rule5Status,
      settings: {
        ...(settings || {}),
        is_open: true,
        is_closed: false,
        has_classes: true,
        active_days: activeDays,
        rule_4_enabled: rule4 ? rule4.rule_4_enabled : false,
        group_a_start_class_id: rule4 ? rule4.group_a_start_class_id : null,
        group_a_end_class_id: rule4 ? rule4.group_a_end_class_id : null,
        group_b_start_class_id: rule4 ? rule4.group_b_start_class_id : null,
        group_b_end_class_id: rule4 ? rule4.group_b_end_class_id : null,
        rule_5_enabled: rule5Status ? rule5Status.enabled : false,
        rule_5_day_1: rule5Status ? rule5Status.day1 : null,
        rule_5_day_2: rule5Status ? rule5Status.day2 : null
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Select Slot with full atomic Department-Isolated clash prevention (Optimized Parallel Execution)
router.post('/api/teaching/select', async (req, res) => {
  const { teacher_id, timetable_id } = req.body;
  if (!teacher_id || !timetable_id) {
    return res.status(400).json({ error: 'Missing teacher ID or timetable slot ID' });
  }

  try {
    // 1. Concurrent initial lookups: Authenticate teacher and fetch slot in parallel
    const [teacher, slot] = await Promise.all([
      db.get(`
        SELECT u.id, u.full_name, u.role, u.is_active, u.department_id, COALESCE(d.name, 'MEDIA') as department_name
        FROM users u
        LEFT JOIN departments d ON u.department_id = d.id
        WHERE u.id = $1 AND u.role = 'teacher'
      `, [teacher_id]),
      db.get(`SELECT * FROM teacher_selection_timetable WHERE id = $1 AND status = 'active'`, [timetable_id])
    ]);

    if (!teacher || teacher.is_active === false) {
      return res.status(403).json({ error: 'Teacher account is inactive or not authorized.' });
    }

    if (!slot) {
      return res.status(404).json({ error: 'Timetable slot does not exist or is inactive.' });
    }

    const teacherDeptId = teacher.department_id || 1;

    if (slot.department_id !== teacherDeptId) {
      return res.status(403).json({ error: 'Forbidden: You can only select timetable slots from your own department.' });
    }

    // 2. Parallel validation query batch (All remaining checks in 1 single roundtrip)
    const [
      assignedClasses,
      selectionStatus,
      rule4,
      periodSetting,
      existingSelections,
      classClash
    ] = await Promise.all([
      getDepartmentAssignedClasses(teacherDeptId),
      getDepartmentSelectionStatus(teacherDeptId),
      getDepartmentRule4Settings(teacherDeptId),
      db.get(`SELECT is_enabled FROM teacher_selection_period_settings WHERE department_id = $1 AND day = $2 AND period = $3`, [teacherDeptId, slot.day, slot.period]),
      db.all(`SELECT id, class_name, subject, day, period, selected_at FROM teacher_selections WHERE teacher_id = $1 ORDER BY selected_at ASC, id ASC`, [teacher_id]),
      db.get(`
        SELECT s.id, u.full_name as teacher_name
        FROM teacher_selections s
        JOIN users u ON s.teacher_id = u.id
        WHERE s.department_id = $1 AND s.day = $2 AND s.period = $3 AND s.class_name = $4
      `, [teacherDeptId, slot.day, slot.period, slot.class_name])
    ]);

    // 2.5 Strict Validation: Ensure class is assigned to teacher's department
    const assignedNamesSet = new Set(assignedClasses.map(c => c.name.trim().toLowerCase()));
    if (!assignedNamesSet.has(slot.class_name.trim().toLowerCase())) {
      return res.status(403).json({ error: 'This class is not assigned to your department.' });
    }

    // 3. Selection Lock & Window Validation
    if (selectionStatus.isLocked) {
      return res.status(403).json({
        success: false,
        code: 'SELECTION_LOCKED',
        error: 'Subject selection is currently locked by the administrator. New selections are not allowed.',
        message: 'Subject selection is currently locked by the administrator.'
      });
    }
    if (!selectionStatus.isOpen) {
      return res.status(400).json({
        success: false,
        code: 'SELECTION_CLOSED',
        error: selectionStatus.message || 'Subject selection is currently closed for your department.',
        message: selectionStatus.message || 'Subject selection is currently closed for your department.'
      });
    }

    // 4. Period Enabled Validation
    if (periodSetting && periodSetting.is_enabled === false) {
      return res.status(400).json({ error: `This period (${slot.day} Period ${slot.period}) has been disabled by the administrator.` });
    }

    // 5. Selection Count Limit Validation
    const currentCount = existingSelections ? existingSelections.length : 0;
    const settings = selectionStatus.settings;
    const maxPeriods = settings ? (settings.max_periods || 3) : 3;
    if (currentCount >= maxPeriods) {
      return res.status(400).json({ error: `You have reached the maximum limit of ${maxPeriods} periods.` });
    }

    // 6. RULE 1 — TEACHER CLASH (Same teacher, same day, same period)
    const teacherClash = (existingSelections || []).find(s => s.day === slot.day && s.period === slot.period);
    if (teacherClash) {
      return res.status(400).json({ error: `You have already selected a class (${teacherClash.class_name} - ${teacherClash.subject}) for ${slot.day} Period ${slot.period}.` });
    }

    // 7. RULE 2 — CLASS CLASH (Same department, same day, same period, same class already taken by another teacher)
    if (classClash) {
      return res.status(409).json({ error: `This class has already been selected by ${classClash.teacher_name} for this period.` });
    }

    // 8. RULE 4 — CLASS GROUP RESTRICTION (Department-Specific)
    if (rule4 && rule4.rule_4_enabled) {
      const selectionIndex = currentCount; // 0 for 1st selection, 1 for 2nd selection, 2 for 3rd selection
      const candidateGroup = rule4.getClassGroup(slot.class_name);

      if (selectionIndex === 1) {
        // Second selection — CORE RULE:
        const firstSelection = existingSelections[0];
        const firstGroup = rule4.getClassGroup(firstSelection.class_name);

        if (firstGroup === 'A' && candidateGroup === 'A') {
          return res.status(400).json({
            error: 'You cannot select another subject from this class group.\n\nYour first selection is from Group A.\nFor your second selection, please choose a subject from Group B.'
          });
        }

        if (firstGroup === 'B' && candidateGroup === 'B') {
          return res.status(400).json({
            error: 'You cannot select another subject from this class group.\n\nYour first selection is from Group B.\nFor your second selection, please choose a subject from Group A.'
          });
        }

        if (firstGroup === 'A' && candidateGroup !== 'B') {
          return res.status(400).json({
            error: 'Your first selection is from Group A.\nFor your second selection, please choose a subject from Group B.'
          });
        }

        if (firstGroup === 'B' && candidateGroup !== 'A') {
          return res.status(400).json({
            error: 'Your first selection is from Group B.\nFor your second selection, please choose a subject from Group A.'
          });
        }
      }
    }

    // 8.5 RULE 5 — MANDATORY MULTI-DAY TEACHER SELECTION
    const rule5 = await getDepartmentRule5Settings(teacherDeptId);
    if (rule5 && rule5.rule_5_enabled && rule5.required_day_1 && rule5.required_day_2) {
      const day1 = rule5.required_day_1;
      const day2 = rule5.required_day_2;

      if (slot.day === day2) {
        const teacherStatus = await getTeacherRule5Status(teacher_id, teacherDeptId, existingSelections);
        if (!teacherStatus.day2_unlocked) {
          return res.status(403).json({
            code: 'RULE5_DAY_LOCKED',
            error: `Complete at least one selection on ${day1} before selecting ${day2}.`,
            message: `Complete at least one selection on ${day1} before selecting ${day2}.`
          });
        }
      }
    }

    // 9. Atomic Insert into teacher_selections (Guarded by unique constraints)
    const inserted = await db.run(`
      INSERT INTO teacher_selections (teacher_id, timetable_id, department_id, day, period, class_name, subject, status)
      VALUES ($1, $2, $3, $4, $5, $6, $7, 'confirmed')
      RETURNING id
    `, [teacher_id, slot.id, teacherDeptId, slot.day, slot.period, slot.class_name, slot.subject]);

    invalidateCache('/api/teaching');
    
    // Log asynchronously without delaying client response
    logTeacherAction(teacher_id, teacher.full_name, `Selected: ${slot.day} P${slot.period} ${slot.class_name} (${slot.subject})`, {}, teacherDeptId).catch(() => {});

    res.json({
      success: true,
      message: 'Period selected successfully',
      selection_id: inserted.lastInsertRowid,
      selected_count: currentCount + 1
    });
  } catch (err) {
    if (err.message && (err.message.includes('uq_ts_teacher_day_period') || err.message.includes('unique_teacher_day_period'))) {
      return res.status(400).json({ error: 'You already selected a class for this period.' });
    }
    if (err.message && (err.message.includes('uq_ts_class_dept_day_period') || err.message.includes('uq_ts_class_day_period'))) {
      return res.status(409).json({ error: 'This slot was just selected by another teacher in your department.' });
    }
    res.status(500).json({ error: err.message });
  }
});

// Teacher Remove Selection (Optimized)
router.post('/api/teaching/remove', async (req, res) => {
  const { teacher_id, selection_id } = req.body;
  if (!teacher_id || !selection_id) {
    return res.status(400).json({ error: 'Teacher ID and Selection ID are required' });
  }
  try {
    const selection = await db.get(`
      SELECT s.*, u.full_name as teacher_name
      FROM teacher_selections s
      JOIN users u ON s.teacher_id = u.id
      WHERE s.id = $1 AND s.teacher_id = $2
    `, [selection_id, teacher_id]);

    if (!selection) {
      return res.status(404).json({ error: 'Selection not found or unauthorized' });
    }

    // Check if locked
    const selectionStatus = await getDepartmentSelectionStatus(selection.department_id);
    if (selectionStatus.isLocked) {
      return res.status(403).json({
        success: false,
        code: 'SELECTION_LOCKED',
        error: 'Subject selection is currently locked by the administrator. Selections cannot be removed.',
        message: 'Subject selection is currently locked by the administrator.'
      });
    }

    // Check if selection window is open for this department
    if (!selectionStatus.isOpen) {
      return res.status(400).json({
        success: false,
        code: 'SELECTION_CLOSED',
        error: 'Subject selection is currently closed. Edits are no longer allowed.',
        message: 'Subject selection is currently closed. Edits are no longer allowed.'
      });
    }

    await db.query(`DELETE FROM teacher_selections WHERE id = $1`, [selection_id]);
    invalidateCache('/api/teaching');
    logTeacherAction(teacher_id, selection.teacher_name, `Removed Selection: ${selection.day} P${selection.period} ${selection.class_name} (${selection.subject})`, {}, selection.department_id).catch(() => {});

    res.json({ success: true, message: 'Selection removed successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin Individual Remove Selection (Completely deletes from database)
router.post('/api/teaching/admin/remove-selection', async (req, res) => {
  const { selection_id, admin_id, admin_name } = req.body;
  if (!selection_id) return res.status(400).json({ error: 'Selection ID is required' });
  try {
    const selection = await db.get(`
      SELECT s.*, u.full_name as teacher_name, COALESCE(d.name, 'MEDIA') as department_name
      FROM teacher_selections s
      LEFT JOIN users u ON s.teacher_id = u.id
      LEFT JOIN departments d ON s.department_id = d.id
      WHERE s.id = $1
    `, [selection_id]);

    if (!selection) {
      return res.status(404).json({ error: 'Selection not found or already removed' });
    }

    // Check if locked
    const status = await getDepartmentSelectionStatus(selection.department_id);
    if (status.isLocked) {
      return res.status(403).json({
        error: 'Subject selection is currently locked. You cannot delete or modify allocations until you unlock them in settings.',
        is_locked: true
      });
    }

    // Completely remove from database
    await db.query(`DELETE FROM teacher_selections WHERE id = $1`, [selection_id]);
    invalidateCache('/api/teaching');
    logTeacherAction(admin_id, admin_name || 'Admin', `Admin Removed Selection #${selection_id}: ${selection.teacher_name || 'Teacher'} -> ${selection.day} P${selection.period} ${selection.class_name} (${selection.subject})`, {}, selection.department_id).catch(() => {});

    res.json({ success: true, message: 'Selection completely removed from database successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin Clear All Selections (Scoped to department, teacher, or all)
router.post(['/api/teaching/admin/clear-selections', '/api/teaching/admin/selections-clear-all'], async (req, res) => {
  const { department_id, teacher_id, admin_id, admin_name } = req.body;
  try {
    const targetDeptId = (department_id && department_id !== 'all') ? parseInt(department_id) : null;
    const targetTeacherId = teacher_id ? parseInt(teacher_id) : null;

    if (targetDeptId) {
      const status = await getDepartmentSelectionStatus(targetDeptId);
      if (status.isLocked) {
        return res.status(403).json({
          error: 'Subject selections for this department are currently locked. Please unlock allocations in settings before clearing.',
          is_locked: true
        });
      }
    } else if (targetTeacherId) {
      const teacher = await db.get(`SELECT department_id, full_name FROM users WHERE id = $1`, [targetTeacherId]);
      const deptId = teacher ? (teacher.department_id || 1) : 1;
      const status = await getDepartmentSelectionStatus(deptId);
      if (status.isLocked) {
        return res.status(403).json({
          error: 'Subject selections are currently locked. Please unlock allocations in settings before clearing.',
          is_locked: true
        });
      }
    } else {
      // Check if any department is locked
      const lockedDept = await db.get(`
        SELECT d.name 
        FROM teacher_selection_settings s 
        JOIN departments d ON s.department_id = d.id 
        WHERE s.is_locked = true 
        LIMIT 1
      `);
      if (lockedDept) {
        return res.status(403).json({
          error: `Selections are currently locked for department "${lockedDept.name}". Please unlock allocations before clearing all.`,
          is_locked: true
        });
      }
    }

    let del;
    let logMsg = '';
    if (targetTeacherId) {
      const teacher = await db.get(`SELECT full_name, department_id FROM users WHERE id = $1`, [targetTeacherId]);
      del = await db.query(`DELETE FROM teacher_selections WHERE teacher_id = $1`, [targetTeacherId]);
      logMsg = `Admin Cleared all selections (${del.rowCount || 0}) for teacher: ${teacher ? teacher.full_name : targetTeacherId}`;
    } else if (targetDeptId) {
      const dept = await db.get(`SELECT name FROM departments WHERE id = $1`, [targetDeptId]);
      del = await db.query(`DELETE FROM teacher_selections WHERE department_id = $1`, [targetDeptId]);
      logMsg = `Admin Cleared all subject selections (${del.rowCount || 0}) for department: ${dept ? dept.name : targetDeptId}`;
    } else {
      del = await db.query(`DELETE FROM teacher_selections`);
      logMsg = `Admin Cleared all subject selections (${del.rowCount || 0}) across all departments`;
    }

    invalidateCache('/api/teaching');
    logTeacherAction(admin_id, admin_name || 'Admin', logMsg, {}, targetDeptId).catch(() => {});

    res.json({
      success: true,
      message: `Successfully cleared ${del.rowCount || 0} selection(s) from database.`,
      count: del.rowCount || 0
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Submit Selection (Optimized Parallel Execution)
router.post('/api/teaching/submit', async (req, res) => {
  const { teacher_id } = req.body;
  if (!teacher_id) return res.status(400).json({ error: 'Teacher ID is required' });

  try {
    const [teacher, countRes] = await Promise.all([
      db.get(`SELECT id, full_name, department_id FROM users WHERE id = $1 AND role = 'teacher'`, [teacher_id]),
      db.get(`SELECT count(*)::int as count FROM teacher_selections WHERE teacher_id = $1`, [teacher_id])
    ]);

    if (!teacher) return res.status(404).json({ error: 'Teacher not found' });

    const deptId = teacher.department_id || 1;
    const selectionStatus = await getDepartmentSelectionStatus(deptId);
    if (!selectionStatus.isOpen) {
      return res.status(400).json({
        success: false,
        code: 'SELECTION_CLOSED',
        error: 'Subject selection is currently closed. Submissions are not accepted.',
        message: 'Subject selection is currently closed. Submissions are not accepted.'
      });
    }

    const settings = selectionStatus.settings;
    const minPeriods = settings ? (settings.min_periods || 2) : 2;
    const count = countRes ? countRes.count : 0;

    if (count < minPeriods) {
      return res.status(400).json({ error: `Please select at least ${minPeriods} periods before submitting (Current: ${count}).` });
    }

    // Verify Rule 5 requirement if enabled
    const rule5 = await getDepartmentRule5Settings(deptId);
    if (rule5 && rule5.rule_5_enabled && rule5.required_day_1 && rule5.required_day_2) {
      const teacherStatus = await getTeacherRule5Status(teacher_id, deptId);
      if (!teacherStatus.is_completed && !teacherStatus.has_override) {
        return res.status(400).json({
          error: `Rule 5 Requirement Incomplete: You must have at least one valid selection on both ${rule5.required_day_1} and ${rule5.required_day_2} before final submission.`
        });
      }
    }

    await db.query(`
      UPDATE teacher_selections
      SET status = 'confirmed', submitted_at = CURRENT_TIMESTAMP
      WHERE teacher_id = $1
    `, [teacher_id]);

    invalidateCache('/api/teaching');
    logTeacherAction(teacher_id, teacher.full_name, `Finalized and submitted ${count} teaching periods.`, {}, deptId).catch(() => {});

    res.json({
      success: true,
      message: 'Selections submitted successfully!',
      selected_count: count
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Teacher's own selections
router.get('/api/teaching/my-selections', async (req, res) => {
  const teacherId = parseInt(req.query.teacher_id);
  if (!teacherId) return res.status(400).json({ error: 'Teacher ID required' });
  try {
    const teacher = await db.get(`
      SELECT u.id, u.department_id, COALESCE(d.name, 'MEDIA') as department_name
      FROM users u
      LEFT JOIN departments d ON u.department_id = d.id
      WHERE u.id = $1
    `, [teacherId]);

    const deptId = teacher ? (teacher.department_id || 1) : 1;

    const [selections, settings] = await Promise.all([
      db.all(`
        SELECT s.*, t.time_slot, COALESCE(d.name, 'MEDIA') as department_name
        FROM teacher_selections s
        LEFT JOIN teacher_selection_timetable t ON s.timetable_id = t.id
        LEFT JOIN departments d ON s.department_id = d.id
        WHERE s.teacher_id = $1
        ORDER BY 
          CASE s.day 
            WHEN 'Sunday' THEN 1 
            WHEN 'Monday' THEN 2 
            WHEN 'Tuesday' THEN 3 
            WHEN 'Wednesday' THEN 4 
            WHEN 'Thursday' THEN 5 
            WHEN 'Friday' THEN 6 
            WHEN 'Saturday' THEN 7 
            ELSE 8 
          END, s.period ASC
      `, [teacherId]),
      db.get(`SELECT * FROM teacher_selection_settings WHERE department_id = $1 ORDER BY id DESC LIMIT 1`, [deptId])
    ]);

    res.json({
      department_id: deptId,
      department_name: teacher ? teacher.department_name : 'MEDIA',
      selections,
      total_selected: selections.length,
      is_submitted: selections.length >= 2,
      settings: settings || {}
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------
// 7. ADMIN REPORTS & DASHBOARD METRICS (DEPARTMENT-SCOPED)
// -------------------------------------------------------------
router.get('/api/teaching/admin/dashboard-stats', async (req, res) => {
  try {
    const departmentId = req.query.department_id && req.query.department_id !== 'all' ? parseInt(req.query.department_id) : null;

    let teacherWhere = `WHERE u.role = 'teacher' AND COALESCE(u.is_active, true) = true`;
    let slotWhere = `WHERE status = 'active'`;
    let selectWhere = `WHERE 1=1`;
    let periodWhere = `WHERE is_enabled = false`;
    const params = [];

    if (departmentId && !isNaN(departmentId)) {
      params.push(departmentId);
      teacherWhere += ` AND u.department_id = $1`;
      slotWhere += ` AND department_id = $1`;
      selectWhere += ` AND department_id = $1`;
      periodWhere += ` AND department_id = $1`;
    }

    const targetDept = (departmentId && !isNaN(departmentId)) ? departmentId : 1;
    const deptStatus = await getDepartmentSelectionStatus(targetDept);

    const [
      totalTeachersRes,
      totalTimetableSlotsRes,
      totalAllocationsRes,
      disabledPeriodsRes,
      departmentsSummary
    ] = await Promise.all([
      db.get(`SELECT count(*)::int as count FROM users u ${teacherWhere}`, params),
      db.get(`SELECT count(*)::int as count FROM teacher_selection_timetable ${slotWhere}`, params),
      db.get(`SELECT count(*)::int as count FROM teacher_selections ${selectWhere}`, params),
      db.get(`SELECT count(*)::int as count FROM teacher_selection_period_settings ${periodWhere}`, params),
      db.all(`
        SELECT 
          d.id, d.name, d.code,
          COUNT(DISTINCT u.id)::int as teacher_count,
          COUNT(DISTINCT t.id)::int as slot_count,
          COUNT(DISTINCT s.id)::int as allocation_count
        FROM departments d
        LEFT JOIN users u ON d.id = u.department_id AND u.role = 'teacher' AND COALESCE(u.is_active, true) = true
        LEFT JOIN teacher_selection_timetable t ON d.id = t.department_id AND t.status = 'active'
        LEFT JOIN teacher_selections s ON d.id = s.department_id
        GROUP BY d.id
        ORDER BY d.id ASC
      `)
    ]);

    // Teacher completion breakdown
    let teacherCountSql = `
      SELECT u.id, count(ts.id)::int as count
      FROM users u
      LEFT JOIN teacher_selections ts ON u.id = ts.teacher_id
      ${teacherWhere}
      GROUP BY u.id
    `;
    const teacherCounts = await db.all(teacherCountSql, params);

    let completed = 0;
    let inProgress = 0;
    let notStarted = 0;

    teacherCounts.forEach(t => {
      if (t.count >= 2) completed++;
      else if (t.count > 0) inProgress++;
      else notStarted++;
    });

    const totalTeachers = totalTeachersRes ? totalTeachersRes.count : 0;
    const totalSlots = totalTimetableSlotsRes ? totalTimetableSlotsRes.count : 0;
    const totalAllocations = totalAllocationsRes ? totalAllocationsRes.count : 0;
    const disabledPeriods = disabledPeriodsRes ? disabledPeriodsRes.count : 0;
    const remainingSlots = Math.max(0, totalSlots - totalAllocations);
    const pendingTotal = inProgress + notStarted;

    res.json({
      department_id: departmentId || 'all',
      total_teachers: totalTeachers,
      completed_teachers: completed,
      in_progress_teachers: inProgress,
      not_started_teachers: notStarted,
      pending_teachers: pendingTotal,
      total_allocations: totalAllocations,
      total_slots: totalSlots,
      remaining_slots: remainingSlots,
      disabled_periods_count: disabledPeriods,
      is_open: deptStatus.isOpen,
      is_closed: deptStatus.isClosed,
      is_locked: deptStatus.isLocked,
      selection_status: deptStatus.isOpen ? 'OPEN' : 'CLOSED',
      status_code: deptStatus.code,
      status_message: deptStatus.message,
      settings: deptStatus.settings || {},
      departments_summary: departmentsSummary
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Teacher-Wise Report (Department-scoped)
router.get('/api/teaching/admin/reports/teacher-wise', async (req, res) => {
  try {
    const departmentId = req.query.department_id && req.query.department_id !== 'all' ? parseInt(req.query.department_id) : null;
    let whereClause = `WHERE u.role = 'teacher'`;
    const params = [];

    if (departmentId && !isNaN(departmentId)) {
      params.push(departmentId);
      whereClause += ` AND u.department_id = $${params.length}`;
    }

    const data = await db.all(`
      SELECT 
        u.id as teacher_id, 
        u.full_name as teacher_name, 
        u.username,
        u.phone,
        u.department_id,
        COALESCE(d.name, 'MEDIA') as department_name,
        COALESCE(d.code, 'MEDIA') as department_code,
        COALESCE(
          json_agg(
            json_build_object(
              'id', s.id,
              'day', s.day,
              'period', s.period,
              'class_name', s.class_name,
              'subject', s.subject,
              'time_slot', t.time_slot,
              'selected_at', s.selected_at
            ) ORDER BY 
                CASE s.day 
                  WHEN 'Sunday' THEN 1 
                  WHEN 'Monday' THEN 2 
                  WHEN 'Tuesday' THEN 3 
                  WHEN 'Wednesday' THEN 4 
                  WHEN 'Thursday' THEN 5 
                  WHEN 'Friday' THEN 6 
                  WHEN 'Saturday' THEN 7 
                  ELSE 8 
                END, s.period ASC
          ) FILTER (WHERE s.id IS NOT NULL), '[]'::json
        ) as periods,
        COUNT(s.id)::int as total_periods
      FROM users u
      LEFT JOIN departments d ON u.department_id = d.id
      LEFT JOIN teacher_selections s ON u.id = s.teacher_id
      LEFT JOIN teacher_selection_timetable t ON s.timetable_id = t.id
      ${whereClause}
      GROUP BY u.id, d.name, d.code
      ORDER BY d.name ASC, u.full_name ASC
    `, params);

    const result = data.map(item => ({
      ...item,
      status: item.total_periods >= 2 ? 'Completed' : (item.total_periods > 0 ? 'In Progress' : 'Pending')
    }));

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Class-Wise Report (Department-scoped)
router.get('/api/teaching/admin/reports/class-wise', async (req, res) => {
  try {
    const departmentId = req.query.department_id && req.query.department_id !== 'all' ? parseInt(req.query.department_id) : null;
    let whereClause = `WHERE 1=1`;
    const params = [];

    if (departmentId && !isNaN(departmentId)) {
      params.push(departmentId);
      whereClause += ` AND t.department_id = $${params.length}`;
    }

    const data = await db.all(`
      SELECT 
        t.class_name,
        t.department_id,
        COALESCE(d.name, 'MEDIA') as department_name,
        t.day,
        t.period,
        t.time_slot,
        t.subject,
        s.id as selection_id,
        u.full_name as teacher_name,
        ps.is_enabled as is_period_enabled
      FROM teacher_selection_timetable t
      LEFT JOIN departments d ON t.department_id = d.id
      LEFT JOIN teacher_selections s ON t.department_id = s.department_id AND t.day = s.day AND t.period = s.period AND t.class_name = s.class_name
      LEFT JOIN users u ON s.teacher_id = u.id
      LEFT JOIN teacher_selection_period_settings ps ON t.department_id = ps.department_id AND t.day = ps.day AND t.period = ps.period
      ${whereClause}
      ORDER BY d.name ASC, t.class_name ASC, 
        CASE t.day 
          WHEN 'Sunday' THEN 1 
          WHEN 'Monday' THEN 2 
          WHEN 'Tuesday' THEN 3 
          WHEN 'Wednesday' THEN 4 
          WHEN 'Thursday' THEN 5 
          WHEN 'Friday' THEN 6 
          WHEN 'Saturday' THEN 7 
          ELSE 8 
        END, t.period ASC
    `, params);

    // Group by class_name or department + class_name
    const classMap = {};
    data.forEach(row => {
      const groupKey = departmentId ? row.class_name : `${row.class_name} (${row.department_name})`;
      if (!classMap[groupKey]) {
        classMap[groupKey] = [];
      }
      classMap[groupKey].push(row);
    });

    res.json(classMap);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Timetable Matrix Grid Report (Department-scoped)
router.get('/api/teaching/admin/reports/timetable-grid', async (req, res) => {
  try {
    const departmentId = req.query.department_id && req.query.department_id !== 'all' ? parseInt(req.query.department_id) : 1;

    const [slots, classes, periodSettings, dept, deptStatus] = await Promise.all([
      db.all(`
        SELECT 
          t.day,
          t.period,
          t.class_name,
          t.subject,
          t.time_slot,
          t.department_id,
          COALESCE(d.name, 'MEDIA') as department_name,
          s.id as selection_id,
          u.full_name as teacher_name,
          ps.is_enabled as is_period_enabled
        FROM teacher_selection_timetable t
        LEFT JOIN departments d ON t.department_id = d.id
        LEFT JOIN teacher_selections s ON t.department_id = s.department_id AND t.day = s.day AND t.period = s.period AND t.class_name = s.class_name
        LEFT JOIN users u ON s.teacher_id = u.id
        LEFT JOIN teacher_selection_period_settings ps ON t.department_id = ps.department_id AND t.day = ps.day AND t.period = ps.period
        WHERE t.department_id = $1
        ORDER BY 
          CASE t.day 
            WHEN 'Sunday' THEN 1 
            WHEN 'Monday' THEN 2 
            WHEN 'Tuesday' THEN 3 
            WHEN 'Wednesday' THEN 4 
            WHEN 'Thursday' THEN 5 
            WHEN 'Friday' THEN 6 
            WHEN 'Saturday' THEN 7 
            ELSE 8 
          END, t.period ASC, t.class_name ASC
      `, [departmentId]),
      getDepartmentAssignedClasses(departmentId),
      db.all(`SELECT day, period, time_slot, is_enabled FROM teacher_selection_period_settings WHERE department_id = $1 ORDER BY period ASC`, [departmentId]),
      db.get(`SELECT name, code, active_days FROM departments WHERE id = $1`, [departmentId]),
      getDepartmentSelectionStatus(departmentId)
    ]);

    res.json({
      department_id: departmentId,
      department_name: dept ? dept.name : 'MEDIA',
      active_days: dept ? dept.active_days : 'Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday',
      is_locked: deptStatus ? deptStatus.isLocked : false,
      slots,
      classes: classes.map(c => c.name),
      period_settings: periodSettings
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Audit Logs (Department-scoped)
router.get(['/api/teaching/admin/audit-logs', '/api/teaching/admin/logs'], async (req, res) => {
  try {
    const departmentId = req.query.department_id && req.query.department_id !== 'all' ? parseInt(req.query.department_id) : null;
    let sql = `
      SELECT a.*, COALESCE(d.name, 'MEDIA') as department_name
      FROM teacher_selection_audit_logs a
      LEFT JOIN departments d ON a.department_id = d.id
    `;
    const params = [];
    if (departmentId && !isNaN(departmentId)) {
      params.push(departmentId);
      sql += ` WHERE a.department_id = $1`;
    }
    sql += ` ORDER BY a.created_at DESC LIMIT 100`;

    const logs = await db.all(sql, params);
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


router.get('/api/teaching/super-admin/departments', async (req, res) => {
  const auth = await verifySuperAdminUser(req);
  if (!auth.authorized) {
    return res.status(403).json({ error: auth.error });
  }

  try {
    const depts = await db.all(`
      SELECT 
        d.id, 
        d.name, 
        d.code, 
        COALESCE(d.status, 'active') as status, 
        COALESCE(d.active_days, st.active_days, 'Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday') as active_days,
        COUNT(DISTINCT u.id)::int as teacher_count,
        COUNT(DISTINCT s.id)::int as total_selections
      FROM departments d
      LEFT JOIN users u ON d.id = u.department_id AND u.role = 'teacher' AND u.is_active = true
      LEFT JOIN teacher_selections s ON d.id = s.department_id
      LEFT JOIN teacher_selection_settings st ON d.id = st.department_id
      WHERE d.status = 'active' OR d.status IS NULL
      GROUP BY d.id, d.name, d.code, d.status, d.active_days, st.active_days
      ORDER BY d.name ASC
    `);
    res.json({ success: true, departments: depts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. Super Admin: List Teachers for a Department (Department-Isolated)
router.get('/api/teaching/super-admin/teachers', async (req, res) => {
  const auth = await verifySuperAdminUser(req);
  if (!auth.authorized) {
    return res.status(403).json({ error: auth.error });
  }

  const deptId = req.query.department_id ? parseInt(req.query.department_id) : null;
  if (!deptId || isNaN(deptId)) {
    return res.status(400).json({ error: 'Valid department_id query parameter is required.' });
  }

  try {
    const dept = await db.get(`SELECT id, name FROM departments WHERE id = $1`, [deptId]);
    if (!dept) {
      return res.status(404).json({ error: 'Department not found.' });
    }

    const teachers = await db.all(`
      SELECT 
        u.id, 
        u.username, 
        u.full_name, 
        u.email, 
        u.phone, 
        u.department_id,
        $1::int as expected_department_id,
        COALESCE(d.name, 'MEDIA') as department_name,
        COUNT(ts.id)::int as selection_count,
        MAX(ts.submitted_at) as last_submitted_at
      FROM users u
      LEFT JOIN departments d ON u.department_id = d.id
      LEFT JOIN teacher_selections ts ON u.id = ts.teacher_id AND ts.department_id = $1
      WHERE u.role = 'teacher' AND u.department_id = $1 AND u.is_active = true
      GROUP BY u.id, u.username, u.full_name, u.email, u.phone, u.department_id, d.name
      ORDER BY u.full_name ASC
    `, [deptId]);

    res.json({
      success: true,
      department: dept,
      teachers
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. Super Admin: Form Data for Department (Classes, Subjects, Days, Periods)
router.get('/api/teaching/super-admin/form-data', async (req, res) => {
  const auth = await verifySuperAdminUser(req);
  if (!auth.authorized) {
    return res.status(403).json({ error: auth.error });
  }

  const deptId = req.query.department_id ? parseInt(req.query.department_id) : null;
  if (!deptId || isNaN(deptId)) {
    return res.status(400).json({ error: 'Valid department_id is required.' });
  }

  try {
    const [dept, assignedClasses, subjects, observerGen] = await Promise.all([
      db.get(`SELECT id, name, code, active_days FROM departments WHERE id = $1`, [deptId]),
      getDepartmentAssignedClasses(deptId),
      db.all(`SELECT id, name, code FROM teacher_selection_subjects WHERE department_id = $1 AND status = 'active' ORDER BY name ASC`, [deptId]),
      db.get(`SELECT status, locked_at FROM observer_generation WHERE department_id = $1 ORDER BY generation_version DESC, id DESC LIMIT 1`, [deptId])
    ]);

    if (!dept) return res.status(404).json({ error: 'Department not found.' });

    let activeDays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    if (dept.active_days && typeof dept.active_days === 'string') {
      const list = dept.active_days.split(',').map(d => d.trim()).filter(Boolean);
      if (list.length > 0) activeDays = list;
    }

    const isObserverLocked = (observerGen && observerGen.status === 'locked');

    res.json({
      success: true,
      department: dept,
      classes: assignedClasses,
      subjects: subjects && subjects.length > 0 ? subjects : [{ id: 1, name: 'General' }],
      active_days: activeDays,
      periods: [1, 2, 3, 4, 5, 6, 7],
      is_observer_locked: isObserverLocked,
      observer_locked_at: observerGen ? observerGen.locked_at : null
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. Super Admin: Get Teacher Active Selections (Department-Isolated)
router.get('/api/teaching/super-admin/selections', async (req, res) => {
  const auth = await verifySuperAdminUser(req);
  if (!auth.authorized) {
    return res.status(403).json({ error: auth.error });
  }

  const deptId = req.query.department_id ? parseInt(req.query.department_id) : null;
  const teacherId = req.query.teacher_id ? parseInt(req.query.teacher_id) : null;

  if (!deptId || !teacherId || isNaN(deptId) || isNaN(teacherId)) {
    return res.status(400).json({ error: 'Both department_id and teacher_id query parameters are required.' });
  }

  try {
    const [teacher, dept, selections, observerGen, selectionStatus] = await Promise.all([
      db.get(`SELECT id, username, full_name, email, phone, role, department_id FROM users WHERE id = $1 AND role = 'teacher'`, [teacherId]),
      db.get(`SELECT id, name, code FROM departments WHERE id = $1`, [deptId]),
      db.all(`
        SELECT 
          ts.id, 
          ts.department_id, 
          ts.teacher_id, 
          ts.timetable_id, 
          ts.day, 
          ts.period, 
          ts.class_name, 
          ts.subject, 
          COALESCE(ts.status, 'confirmed') as status, 
          ts.selected_at, 
          ts.submitted_at,
          COALESCE(d.name, 'MEDIA') as department_name,
          u.full_name as teacher_name
        FROM teacher_selections ts
        LEFT JOIN departments d ON ts.department_id = d.id
        LEFT JOIN users u ON ts.teacher_id = u.id
        WHERE ts.teacher_id = $1 AND ts.department_id = $2
        ORDER BY 
          CASE ts.day 
            WHEN 'Sunday' THEN 1 
            WHEN 'Monday' THEN 2 
            WHEN 'Tuesday' THEN 3 
            WHEN 'Wednesday' THEN 4 
            WHEN 'Thursday' THEN 5 
            WHEN 'Friday' THEN 6 
            WHEN 'Saturday' THEN 7 
            ELSE 8 
          END,
          ts.period ASC,
          ts.id ASC
      `, [teacherId, deptId]),
      db.get(`SELECT status, locked_at FROM observer_generation WHERE department_id = $1 ORDER BY generation_version DESC, id DESC LIMIT 1`, [deptId]),
      getDepartmentSelectionStatus(deptId)
    ]);

    if (!dept) return res.status(404).json({ error: 'Department not found.' });
    if (!teacher) return res.status(404).json({ error: 'Teacher not found.' });

    // Enforce Backend Department Isolation
    if (teacher.department_id !== deptId) {
      return res.status(400).json({ error: 'Teacher does not belong to this department.' });
    }

    const isObserverLocked = (observerGen && observerGen.status === 'locked');

    res.json({
      success: true,
      teacher,
      department: dept,
      selections,
      selection_count: selections.length,
      is_observer_locked: isObserverLocked,
      observer_locked_at: observerGen ? observerGen.locked_at : null,
      selection_window: {
        is_open: selectionStatus.isOpen,
        is_locked: selectionStatus.isLocked,
        message: selectionStatus.message
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Helper: Ensure Timetable Slot exists for Department + Day + Period + Class + Subject
async function ensureTimetableSlot(client, deptId, day, period, className, subject) {
  let slot = await client.query(`
    SELECT id FROM teacher_selection_timetable 
    WHERE department_id = $1 AND day = $2 AND period = $3 AND LOWER(TRIM(class_name)) = LOWER(TRIM($4))
    LIMIT 1
  `, [deptId, day, period, className]);

  if (slot.rows.length > 0) {
    // Optionally update subject if needed
    if (subject) {
      await client.query(`
        UPDATE teacher_selection_timetable 
        SET subject = $1, status = 'active'
        WHERE id = $2
      `, [subject, slot.rows[0].id]);
    }
    return slot.rows[0].id;
  }

  // Create slot if it doesn't exist
  const newSlot = await client.query(`
    INSERT INTO teacher_selection_timetable (department_id, day, period, class_name, subject, status)
    VALUES ($1, $2, $3, $4, $5, 'active')
    ON CONFLICT (department_id, day, period, class_name) 
    DO UPDATE SET subject = EXCLUDED.subject, status = 'active'
    RETURNING id
  `, [deptId, day, period, className, subject || 'General']);

  return newSlot.rows[0].id;
}

// 5. Super Admin: Add Selection (Atomic Database Transaction)
router.post('/api/teaching/super-admin/add-selection', async (req, res) => {
  const auth = await verifySuperAdminUser(req);
  if (!auth.authorized) {
    return res.status(403).json({ error: auth.error });
  }

  const {
    department_id,
    teacher_id,
    day,
    period,
    class_name,
    subject,
    reason,
    confirm_locked_override
  } = req.body;

  const deptId = parseInt(department_id);
  const teacherId = parseInt(teacher_id);
  const periodNum = parseInt(period);
  const cleanDay = (day || '').trim();
  const cleanClass = (class_name || '').trim();
  const cleanSubject = (subject || '').trim();
  const cleanReason = (reason || 'Super Admin manual addition').trim();

  // Basic Validation
  if (!deptId || !teacherId || !cleanDay || !periodNum || !cleanClass || !cleanSubject) {
    return res.status(400).json({ error: 'All fields (Department, Teacher, Day, Period, Class, Subject) are required.' });
  }

  if (isNaN(periodNum) || periodNum < 1 || periodNum > 10) {
    return res.status(400).json({ error: 'Invalid period number.' });
  }

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Verify Teacher and Department Isolation
    const teacherRes = await client.query(`
      SELECT u.id, u.full_name, u.role, u.department_id, COALESCE(d.name, 'MEDIA') as department_name
      FROM users u
      LEFT JOIN departments d ON u.department_id = d.id
      WHERE u.id = $1 AND u.role = 'teacher' AND u.is_active = true
      FOR UPDATE OF u
    `, [teacherId]);

    if (teacherRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Teacher not found or is inactive.' });
    }

    const teacher = teacherRes.rows[0];
    if (teacher.department_id !== deptId) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Teacher does not belong to the selected department.' });
    }

    // 2. Validate Class & Department association
    const assignedClasses = await getDepartmentAssignedClasses(deptId);
    const assignedNames = new Set(assignedClasses.map(c => c.name.trim().toLowerCase()));
    if (!assignedNames.has(cleanClass.toLowerCase())) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Class "${cleanClass}" is not assigned to this department.` });
    }

    // 3. Ensure Timetable relationship
    const timetableId = await ensureTimetableSlot(client, deptId, cleanDay, periodNum, cleanClass, cleanSubject);

    // 4. Check for duplicate active selection
    const dupCheck = await client.query(`
      SELECT id FROM teacher_selections 
      WHERE teacher_id = $1 AND department_id = $2 AND day = $3 AND period = $4 AND LOWER(TRIM(class_name)) = LOWER(TRIM($5)) AND LOWER(TRIM(subject)) = LOWER(TRIM($6))
    `, [teacherId, deptId, cleanDay, periodNum, cleanClass, cleanSubject]);

    if (dupCheck.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This exact selection already exists for this teacher.' });
    }

    // 5. Check Teacher Clash on same Day + Period
    const teacherClash = await client.query(`
      SELECT id, class_name, subject FROM teacher_selections 
      WHERE teacher_id = $1 AND day = $2 AND period = $3
    `, [teacherId, cleanDay, periodNum]);

    if (teacherClash.rows.length > 0) {
      await client.query('ROLLBACK');
      const tc = teacherClash.rows[0];
      return res.status(400).json({
        error: `Teacher already has a selection (${tc.class_name} - ${tc.subject}) for ${cleanDay} Period ${periodNum}. Use Edit to replace it.`
      });
    }

    // 6. Check Class Clash (Class already selected by another teacher in this department for this Day + Period)
    const classClash = await client.query(`
      SELECT s.id, u.full_name as teacher_name 
      FROM teacher_selections s 
      JOIN users u ON s.teacher_id = u.id 
      WHERE s.department_id = $1 AND s.day = $2 AND s.period = $3 AND LOWER(TRIM(s.class_name)) = LOWER(TRIM($4))
    `, [deptId, cleanDay, periodNum, cleanClass]);

    if (classClash.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: `Class "${cleanClass}" is already selected by ${classClash.rows[0].teacher_name} for ${cleanDay} Period ${periodNum}.`
      });
    }

    // 7. Check Locked Observer Schedule Impact
    const obsGenRes = await client.query(`
      SELECT status, locked_at FROM observer_generation 
      WHERE department_id = $1 
      ORDER BY generation_version DESC, id DESC LIMIT 1
    `, [deptId]);

    const isLocked = obsGenRes.rows.length > 0 && obsGenRes.rows[0].status === 'locked';
    if (isLocked && confirm_locked_override !== true) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        code: 'LOCKED_SCHEDULE_WARNING',
        requires_confirmation: true,
        warning: 'LOCKED_SCHEDULE_IMPACT',
        message: 'Warning: This selection is already used by a locked/finalized Observer Schedule. Adding a selection may affect schedule consistency. Explicit confirmation is required to proceed.'
      });
    }

    // 8. Atomic Insert into teacher_selections
    const insertRes = await client.query(`
      INSERT INTO teacher_selections (teacher_id, timetable_id, department_id, day, period, class_name, subject, status, selected_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, 'confirmed', CURRENT_TIMESTAMP)
      RETURNING id
    `, [teacherId, timetableId, deptId, cleanDay, periodNum, cleanClass, cleanSubject]);

    const newSelectionId = insertRes.rows[0].id;

    // 9. Atomic Insert into Audit Log
    const auditDetails = {
      action: 'SUPER_ADMIN_OVERRIDE_ADD',
      super_admin_id: auth.user.id,
      super_admin_name: auth.user.full_name || auth.user.username,
      teacher_id: teacher.id,
      teacher_name: teacher.full_name,
      department_id: deptId,
      department_name: teacher.department_name,
      added_selection: {
        id: newSelectionId,
        day: cleanDay,
        period: periodNum,
        class_name: cleanClass,
        subject: cleanSubject,
        timetable_id: timetableId
      },
      reason: cleanReason,
      locked_schedule_impact: isLocked,
      timestamp: new Date().toISOString()
    };

    await client.query(`
      INSERT INTO teacher_selection_audit_logs (department_id, user_id, user_name, action, details, created_at)
      VALUES ($1, $2, $3, 'SUPER_ADMIN_OVERRIDE_ADD', $4, CURRENT_TIMESTAMP)
    `, [deptId, auth.user.id, auth.user.full_name || auth.user.username, JSON.stringify(auditDetails)]);

    await client.query('COMMIT');
    invalidateCache('/api/teaching');

    res.json({
      success: true,
      message: 'Selection added successfully via Super Admin override.',
      selection_id: newSelectionId,
      locked_schedule_impact: isLocked
    });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'Database transaction error: ' + err.message });
  } finally {
    client.release();
  }
});

// 6. Super Admin: Edit Selection (Complete Replacement in Atomic Transaction)
router.post('/api/teaching/super-admin/edit-selection', async (req, res) => {
  const auth = await verifySuperAdminUser(req);
  if (!auth.authorized) {
    return res.status(403).json({ error: auth.error });
  }

  const {
    department_id,
    teacher_id,
    selection_id,
    new_day,
    new_period,
    new_class_name,
    new_subject,
    reason,
    confirm_locked_override
  } = req.body;

  const deptId = parseInt(department_id);
  const teacherId = parseInt(teacher_id);
  const selectionId = parseInt(selection_id);
  const newPeriodNum = parseInt(new_period);
  const cleanNewDay = (new_day || '').trim();
  const cleanNewClass = (new_class_name || '').trim();
  const cleanNewSubject = (new_subject || '').trim();
  const cleanReason = (reason || 'Super Admin manual edit replacement').trim();

  if (!deptId || !teacherId || !selectionId || !cleanNewDay || !newPeriodNum || !cleanNewClass || !cleanNewSubject) {
    return res.status(400).json({ error: 'All fields (Department, Teacher, Selection ID, New Day, New Period, New Class, New Subject) are required.' });
  }

  if (isNaN(newPeriodNum) || newPeriodNum < 1 || newPeriodNum > 10) {
    return res.status(400).json({ error: 'Invalid period number.' });
  }

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Fetch and Lock existing selection record
    const oldSelRes = await client.query(`
      SELECT s.*, u.full_name as teacher_name, COALESCE(d.name, 'MEDIA') as department_name
      FROM teacher_selections s
      JOIN users u ON s.teacher_id = u.id
      LEFT JOIN departments d ON s.department_id = d.id
      WHERE s.id = $1 AND s.teacher_id = $2 AND s.department_id = $3
      FOR UPDATE OF s
    `, [selectionId, teacherId, deptId]);

    if (oldSelRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Selection record not found or does not belong to this teacher and department.' });
    }

    const oldSelection = oldSelRes.rows[0];

    // 2. Validate New Class is assigned to department
    const assignedClasses = await getDepartmentAssignedClasses(deptId);
    const assignedNames = new Set(assignedClasses.map(c => c.name.trim().toLowerCase()));
    if (!assignedNames.has(cleanNewClass.toLowerCase())) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `New Class "${cleanNewClass}" is not assigned to this department.` });
    }

    // 3. Ensure Timetable relationship for target slot
    const newTimetableId = await ensureTimetableSlot(client, deptId, cleanNewDay, newPeriodNum, cleanNewClass, cleanNewSubject);

    // 4. Check Clash for Teacher (Another selection for this teacher on target Day + Period)
    const teacherClash = await client.query(`
      SELECT id, class_name, subject FROM teacher_selections 
      WHERE teacher_id = $1 AND day = $2 AND period = $3 AND id != $4
    `, [teacherId, cleanNewDay, newPeriodNum, selectionId]);

    if (teacherClash.rows.length > 0) {
      await client.query('ROLLBACK');
      const tc = teacherClash.rows[0];
      return res.status(400).json({
        error: `Teacher already has another active selection (${tc.class_name} - ${tc.subject}) on ${cleanNewDay} Period ${newPeriodNum}.`
      });
    }

    // 5. Check Class Clash (Class on target Day + Period taken by another teacher)
    const classClash = await client.query(`
      SELECT s.id, u.full_name as teacher_name 
      FROM teacher_selections s 
      JOIN users u ON s.teacher_id = u.id 
      WHERE s.department_id = $1 AND s.day = $2 AND s.period = $3 AND LOWER(TRIM(s.class_name)) = LOWER(TRIM($4)) AND s.id != $5
    `, [deptId, cleanNewDay, newPeriodNum, cleanNewClass, selectionId]);

    if (classClash.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: `Class "${cleanNewClass}" is already selected by ${classClash.rows[0].teacher_name} for ${cleanNewDay} Period ${newPeriodNum}.`
      });
    }

    // 6. Check Locked Observer Schedule Impact
    const obsGenRes = await client.query(`
      SELECT status, locked_at FROM observer_generation 
      WHERE department_id = $1 
      ORDER BY generation_version DESC, id DESC LIMIT 1
    `, [deptId]);

    const isLocked = obsGenRes.rows.length > 0 && obsGenRes.rows[0].status === 'locked';
    if (isLocked && confirm_locked_override !== true) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        code: 'LOCKED_SCHEDULE_WARNING',
        requires_confirmation: true,
        warning: 'LOCKED_SCHEDULE_IMPACT',
        message: 'Warning: This selection is already used by a locked/finalized Observer Schedule. Changing it may affect schedule consistency. Explicit confirmation is required to proceed.'
      });
    }

    // 7. COMPLETE REPLACEMENT: Update canonical record in-place inside transaction
    await client.query(`
      UPDATE teacher_selections
      SET 
        timetable_id = $1,
        day = $2,
        period = $3,
        class_name = $4,
        subject = $5,
        status = 'confirmed',
        selected_at = CURRENT_TIMESTAMP
      WHERE id = $6
    `, [newTimetableId, cleanNewDay, newPeriodNum, cleanNewClass, cleanNewSubject, selectionId]);

    // 8. Insert Complete Before/After Audit Log
    const auditDetails = {
      action: 'SUPER_ADMIN_OVERRIDE_EDIT',
      super_admin_id: auth.user.id,
      super_admin_name: auth.user.full_name || auth.user.username,
      teacher_id: oldSelection.teacher_id,
      teacher_name: oldSelection.teacher_name,
      department_id: deptId,
      department_name: oldSelection.department_name,
      before: {
        id: oldSelection.id,
        day: oldSelection.day,
        period: oldSelection.period,
        class_name: oldSelection.class_name,
        subject: oldSelection.subject,
        timetable_id: oldSelection.timetable_id
      },
      after: {
        id: selectionId,
        day: cleanNewDay,
        period: newPeriodNum,
        class_name: cleanNewClass,
        subject: cleanNewSubject,
        timetable_id: newTimetableId
      },
      reason: cleanReason,
      locked_schedule_impact: isLocked,
      timestamp: new Date().toISOString()
    };

    await client.query(`
      INSERT INTO teacher_selection_audit_logs (department_id, user_id, user_name, action, details, created_at)
      VALUES ($1, $2, $3, 'SUPER_ADMIN_OVERRIDE_EDIT', $4, CURRENT_TIMESTAMP)
    `, [deptId, auth.user.id, auth.user.full_name || auth.user.username, JSON.stringify(auditDetails)]);

    await client.query('COMMIT');
    invalidateCache('/api/teaching');

    res.json({
      success: true,
      message: 'Selection completely replaced successfully via Super Admin override.',
      selection_id: selectionId,
      locked_schedule_impact: isLocked
    });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'Database transaction error: ' + err.message });
  } finally {
    client.release();
  }
});

// 7. Super Admin: Remove Selection (Atomic Transaction with Audit Preservation)
router.post('/api/teaching/super-admin/remove-selection', async (req, res) => {
  const auth = await verifySuperAdminUser(req);
  if (!auth.authorized) {
    return res.status(403).json({ error: auth.error });
  }

  const {
    department_id,
    teacher_id,
    selection_id,
    reason,
    confirm_locked_override
  } = req.body;

  const deptId = parseInt(department_id);
  const teacherId = parseInt(teacher_id);
  const selectionId = parseInt(selection_id);
  const cleanReason = (reason || 'Super Admin manual removal').trim();

  if (!deptId || !teacherId || !selectionId) {
    return res.status(400).json({ error: 'Department ID, Teacher ID, and Selection ID are required.' });
  }

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Fetch and Lock existing selection record
    const selRes = await client.query(`
      SELECT s.*, u.full_name as teacher_name, COALESCE(d.name, 'MEDIA') as department_name
      FROM teacher_selections s
      JOIN users u ON s.teacher_id = u.id
      LEFT JOIN departments d ON s.department_id = d.id
      WHERE s.id = $1 AND s.teacher_id = $2 AND s.department_id = $3
      FOR UPDATE OF s
    `, [selectionId, teacherId, deptId]);

    if (selRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Selection record not found or already removed.' });
    }

    const selection = selRes.rows[0];

    // 2. Check Locked Observer Schedule Impact
    const obsGenRes = await client.query(`
      SELECT status, locked_at FROM observer_generation 
      WHERE department_id = $1 
      ORDER BY generation_version DESC, id DESC LIMIT 1
    `, [deptId]);

    const isLocked = obsGenRes.rows.length > 0 && obsGenRes.rows[0].status === 'locked';
    if (isLocked && confirm_locked_override !== true) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        code: 'LOCKED_SCHEDULE_WARNING',
        requires_confirmation: true,
        warning: 'LOCKED_SCHEDULE_IMPACT',
        message: 'Warning: This selection is already used by a locked/finalized Observer Schedule. Removing it may affect schedule consistency. Explicit confirmation is required to proceed.'
      });
    }

    // 3. Remove from teacher_selections
    await client.query(`DELETE FROM teacher_selections WHERE id = $1`, [selectionId]);

    // 4. Insert Audit Log preserving complete removed record
    const auditDetails = {
      action: 'SUPER_ADMIN_OVERRIDE_REMOVE',
      super_admin_id: auth.user.id,
      super_admin_name: auth.user.full_name || auth.user.username,
      teacher_id: selection.teacher_id,
      teacher_name: selection.teacher_name,
      department_id: deptId,
      department_name: selection.department_name,
      removed_selection: {
        id: selection.id,
        day: selection.day,
        period: selection.period,
        class_name: selection.class_name,
        subject: selection.subject,
        timetable_id: selection.timetable_id,
        selected_at: selection.selected_at
      },
      reason: cleanReason,
      locked_schedule_impact: isLocked,
      timestamp: new Date().toISOString()
    };

    await client.query(`
      INSERT INTO teacher_selection_audit_logs (department_id, user_id, user_name, action, details, created_at)
      VALUES ($1, $2, $3, 'SUPER_ADMIN_OVERRIDE_REMOVE', $4, CURRENT_TIMESTAMP)
    `, [deptId, auth.user.id, auth.user.full_name || auth.user.username, JSON.stringify(auditDetails)]);

    await client.query('COMMIT');
    invalidateCache('/api/teaching');

    res.json({
      success: true,
      message: 'Selection removed successfully via Super Admin override.',
      removed_selection_id: selectionId,
      locked_schedule_impact: isLocked
    });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'Database transaction error: ' + err.message });
  } finally {
    client.release();
  }
});

// 8. Super Admin: Retrieve Override Audit Logs (Department/Teacher scoped)
router.get('/api/teaching/super-admin/audit-logs', async (req, res) => {
  const auth = await verifySuperAdminUser(req);
  if (!auth.authorized) {
    return res.status(403).json({ error: auth.error });
  }

  const deptId = req.query.department_id && req.query.department_id !== 'all' ? parseInt(req.query.department_id) : null;
  const teacherId = req.query.teacher_id && req.query.teacher_id !== 'all' ? parseInt(req.query.teacher_id) : null;

  try {
    let sql = `
      SELECT 
        a.id, 
        a.department_id, 
        a.user_id, 
        a.user_name, 
        a.action, 
        a.details, 
        a.created_at,
        COALESCE(d.name, 'MEDIA') as department_name
      FROM teacher_selection_audit_logs a
      LEFT JOIN departments d ON a.department_id = d.id
      WHERE a.action LIKE 'SUPER_ADMIN_OVERRIDE_%'
    `;
    const params = [];

    if (deptId && !isNaN(deptId)) {
      params.push(deptId);
      sql += ` AND a.department_id = $${params.length}`;
    }

    if (teacherId && !isNaN(teacherId)) {
      params.push(teacherId);
      sql += ` AND (a.details->>'teacher_id')::int = $${params.length}`;
    }

    sql += ` ORDER BY a.created_at DESC LIMIT 100`;

    const logs = await db.all(sql, params);
    res.json({ success: true, logs });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// CSV Export Endpoint (Department-aware)
router.get('/api/teaching/admin/export/:type', async (req, res) => {
  const { type } = req.params;
  const departmentId = req.query.department_id && req.query.department_id !== 'all' ? parseInt(req.query.department_id) : null;

  try {
    if (type === 'teacher-wise') {
      let sql = `
        SELECT 
          COALESCE(d.name, 'MEDIA') as "Department",
          u.full_name as "Teacher Name",
          u.username as "Username",
          u.phone as "Phone",
          s.day as "Day",
          s.period as "Period",
          s.class_name as "Class",
          s.subject as "Subject",
          s.selected_at as "Selected Time"
        FROM users u
        LEFT JOIN departments d ON u.department_id = d.id
        LEFT JOIN teacher_selections s ON u.id = s.teacher_id
        WHERE u.role = 'teacher'
      `;
      const params = [];
      if (departmentId) {
        params.push(departmentId);
        sql += ` AND u.department_id = $1`;
      }
      sql += ` ORDER BY d.name ASC, u.full_name ASC, 
        CASE s.day 
          WHEN 'Sunday' THEN 1 
          WHEN 'Monday' THEN 2 
          WHEN 'Tuesday' THEN 3 
          WHEN 'Wednesday' THEN 4 
          WHEN 'Thursday' THEN 5 
          WHEN 'Friday' THEN 6 
          WHEN 'Saturday' THEN 7 
          ELSE 8 
        END, s.period ASC`;

      const data = await db.all(sql, params);

      let csv = 'Department,Teacher Name,Username,Phone,Day,Period,Class,Subject,Selected Time\n';
      data.forEach(r => {
        csv += `"${r['Department'] || ''}","${r['Teacher Name'] || ''}","${r['Username'] || ''}","${r['Phone'] || ''}","${r['Day'] || '—'}","${r['Period'] || '—'}","${r['Class'] || '—'}","${r['Subject'] || '—'}","${r['Selected Time'] || '—'}"\n`;
      });

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="Teacher_Wise_Allocations.csv"');
      return res.send(csv);
    }

    if (type === 'class-wise') {
      let sql = `
        SELECT 
          COALESCE(d.name, 'MEDIA') as "Department",
          t.class_name as "Class",
          t.day as "Day",
          t.period as "Period",
          t.time_slot as "Time Slot",
          t.subject as "Subject",
          COALESCE(u.full_name, 'Unassigned') as "Assigned Teacher"
        FROM teacher_selection_timetable t
        LEFT JOIN departments d ON t.department_id = d.id
        LEFT JOIN teacher_selections s ON t.department_id = s.department_id AND t.day = s.day AND t.period = s.period AND t.class_name = s.class_name
        LEFT JOIN users u ON s.teacher_id = u.id
      `;
      const params = [];
      if (departmentId) {
        params.push(departmentId);
        sql += ` WHERE t.department_id = $1`;
      }
      sql += ` ORDER BY d.name ASC, t.class_name ASC, 
        CASE t.day 
          WHEN 'Sunday' THEN 1 
          WHEN 'Monday' THEN 2 
          WHEN 'Tuesday' THEN 3 
          WHEN 'Wednesday' THEN 4 
          WHEN 'Thursday' THEN 5 
          WHEN 'Friday' THEN 6 
          WHEN 'Saturday' THEN 7 
          ELSE 8 
        END, t.period ASC`;

      const data = await db.all(sql, params);

      let csv = 'Department,Class,Day,Period,Time Slot,Subject,Assigned Teacher\n';
      data.forEach(r => {
        csv += `"${r['Department']}","${r['Class']}","${r['Day']}","${r['Period']}","${r['Time Slot']}","${r['Subject']}","${r['Assigned Teacher']}"\n`;
      });

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="Class_Wise_Allocations.csv"');
      return res.send(csv);
    }

    if (type === 'all-allocations') {
      let sql = `
        SELECT 
          s.id as "Allocation ID",
          COALESCE(d.name, 'MEDIA') as "Department",
          u.full_name as "Teacher",
          s.day as "Day",
          s.period as "Period",
          s.class_name as "Class",
          s.subject as "Subject",
          s.selected_at as "Timestamp"
        FROM teacher_selections s
        LEFT JOIN departments d ON s.department_id = d.id
        JOIN users u ON s.teacher_id = u.id
      `;
      const params = [];
      if (departmentId) {
        params.push(departmentId);
        sql += ` WHERE s.department_id = $1`;
      }
      sql += ` ORDER BY d.name ASC, 
        CASE s.day 
          WHEN 'Sunday' THEN 1 
          WHEN 'Monday' THEN 2 
          WHEN 'Tuesday' THEN 3 
          WHEN 'Wednesday' THEN 4 
          WHEN 'Thursday' THEN 5 
          WHEN 'Friday' THEN 6 
          WHEN 'Saturday' THEN 7 
          ELSE 8 
        END, s.period ASC, s.class_name ASC`;

      const data = await db.all(sql, params);

      let csv = 'Allocation ID,Department,Teacher,Day,Period,Class,Subject,Timestamp\n';
      data.forEach(r => {
        csv += `"${r['Allocation ID']}","${r['Department']}","${r['Teacher']}","${r['Day']}","${r['Period']}","${r['Class']}","${r['Subject']}","${r['Timestamp']}"\n`;
      });

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="All_Teaching_Allocations.csv"');
      return res.send(csv);
    }

    res.status(400).json({ error: 'Invalid export type. Supported: teacher-wise, class-wise, all-allocations' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
