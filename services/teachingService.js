/**
 * Shared Service Layer for System 2 (Subject Selection, Teacher Timetable, Observer Duty & Leader Portal)
 */
const db = require('../db');
const { getCache, setCache } = require('../lib/cache');

const STANDARD_PERIOD_TIMES = {
  1: { start: '07:30', end: '08:15', label: '7:30–8:15' },
  2: { start: '08:15', end: '09:00', label: '8:15–9:00' },
  3: { start: '09:00', end: '09:45', label: '9:00–9:45' },
  4: { start: '10:30', end: '11:15', label: '10:30–11:15' },
  5: { start: '11:25', end: '12:10', label: '11:25–12:10' },
  6: { start: '12:10', end: '12:55', label: '12:10–12:55' },
  7: { start: '14:00', end: '14:40', label: '2:00–2:40' },
  8: { start: '14:40', end: '15:20', label: '2:40–3:20' },
  9: { start: '15:30', end: '16:10', label: '3:30–4:10' }
};

async function logTeacherAction(userId, userName, action, details = {}, departmentId = null) {
  try {
    await db.query(`
      INSERT INTO teacher_selection_audit_logs (user_id, user_name, department_id, action, details)
      VALUES ($1, $2, $3, $4, $5)
    `, [userId || null, userName || 'System', departmentId || null, action, JSON.stringify(details)]);
  } catch (e) {
    console.error('Audit log error:', e.message);
  }
}

async function logObserverAction(userId, userName, action, details = {}, departmentId = null) {
  try {
    const deptId = departmentId ? parseInt(departmentId, 10) : null;
    await db.run(`
      INSERT INTO observer_audit_logs (user_id, user_name, action, details, department_id)
      VALUES ($1, $2, $3, $4, $5)
    `, [userId || null, userName || 'System', action, JSON.stringify(details), deptId]);
  } catch (e) {
    console.error('Observer Audit Log Error:', e.message);
  }
}

async function getDepartmentAssignedClasses(departmentId) {
  const deptId = departmentId ? parseInt(departmentId, 10) : 1;
  const cacheKey = `dept_assigned_classes_${deptId}`;
  const cached = getCache(cacheKey, 15000);
  if (cached) return cached;

  const assigned = await db.all(`
    SELECT c.id, c.name, dc.status, dc.department_id
    FROM department_classes dc
    JOIN classes c ON dc.class_id = c.id
    WHERE dc.department_id = $1 AND dc.status = 'active'
    ORDER BY c.id ASC, c.name ASC
  `, [deptId]);

  if (assigned && assigned.length > 0) {
    setCache(cacheKey, assigned);
    return assigned;
  }

  const fallback = await db.all(`
    SELECT id, name, status, department_id
    FROM teacher_selection_classes
    WHERE department_id = $1 AND status = 'active'
    ORDER BY sort_order ASC, id ASC
  `, [deptId]);
  const res = fallback || [];
  setCache(cacheKey, res);
  return res;
}

async function getDepartmentRule4Settings(departmentId) {
  const deptId = departmentId ? parseInt(departmentId, 10) : 1;
  const cacheKey = `dept_rule4_${deptId}`;
  const cached = getCache(cacheKey, 15000);
  if (cached) return cached;

  const [settings, classes, dept] = await Promise.all([
    db.get(`SELECT * FROM teacher_selection_settings WHERE department_id = $1 ORDER BY id DESC LIMIT 1`, [deptId]),
    getDepartmentAssignedClasses(deptId),
    db.get(`SELECT id, name, code FROM departments WHERE id = $1`, [deptId])
  ]);

  const rule_4_enabled = settings ? Boolean(settings.rule_4_enabled) : false;
  const group_a_start_class_id = settings ? settings.group_a_start_class_id : null;
  const group_a_end_class_id = settings ? settings.group_a_end_class_id : null;
  const group_b_start_class_id = settings ? settings.group_b_start_class_id : null;
  const group_b_end_class_id = settings ? settings.group_b_end_class_id : null;

  const classMap = new Map();
  classes.forEach((c, index) => {
    const classData = { ...c, rank: index + 1 };
    classMap.set(c.id, classData);
    classMap.set(c.name, classData);
  });

  const startA = group_a_start_class_id ? classMap.get(group_a_start_class_id) : null;
  const endA = group_a_end_class_id ? classMap.get(group_a_end_class_id) : null;
  const startB = group_b_start_class_id ? classMap.get(group_b_start_class_id) : null;
  const endB = group_b_end_class_id ? classMap.get(group_b_end_class_id) : null;

  const groupAClassIds = [];
  const groupAClassNames = [];
  const groupBClassIds = [];
  const groupBClassNames = [];

  if (startA && endA) {
    const minRank = Math.min(startA.rank, endA.rank);
    const maxRank = Math.max(startA.rank, endA.rank);
    classes.forEach((c, idx) => {
      const rank = idx + 1;
      if (rank >= minRank && rank <= maxRank) {
        groupAClassIds.push(c.id);
        groupAClassNames.push(c.name);
      }
    });
  }

  if (startB && endB) {
    const minRank = Math.min(startB.rank, endB.rank);
    const maxRank = Math.max(startB.rank, endB.rank);
    classes.forEach((c, idx) => {
      const rank = idx + 1;
      if (rank >= minRank && rank <= maxRank) {
        groupBClassIds.push(c.id);
        groupBClassNames.push(c.name);
      }
    });
  }

  function getClassGroup(classIdOrName) {
    if (!rule_4_enabled) return null;
    const c = classMap.get(classIdOrName);
    if (!c) return null;
    if (groupAClassIds.includes(c.id)) return 'A';
    if (groupBClassIds.includes(c.id)) return 'B';
    return null;
  }

  const result = {
    department_id: deptId,
    department_name: dept ? dept.name : 'MEDIA',
    rule_4_enabled,
    group_a_start_class_id,
    group_a_end_class_id,
    group_b_start_class_id,
    group_b_end_class_id,
    group_a_start_class_name: startA ? startA.name : null,
    group_a_end_class_name: endA ? endA.name : null,
    group_b_start_class_name: startB ? startB.name : null,
    group_b_end_class_name: endB ? endB.name : null,
    group_a_class_ids: groupAClassIds,
    group_a_class_names: groupAClassNames,
    group_b_class_ids: groupBClassIds,
    group_b_class_names: groupBClassNames,
    classes,
    getClassGroup
  };

  setCache(cacheKey, result);
  return result;
}

async function getDepartmentRule5Settings(departmentId) {
  const deptId = departmentId ? parseInt(departmentId, 10) : 1;
  const cacheKey = `dept_rule5_${deptId}`;
  const cached = getCache(cacheKey, 15000);
  if (cached) return cached;

  const [settings, dept] = await Promise.all([
    db.get(`SELECT * FROM teacher_selection_settings WHERE department_id = $1 ORDER BY id DESC LIMIT 1`, [deptId]),
    db.get(`SELECT id, name, code, active_days FROM departments WHERE id = $1`, [deptId])
  ]);

  const rule_5_enabled = settings ? Boolean(settings.rule_5_enabled) : false;
  const required_day_1 = settings && (settings.rule_5_day_1 || settings.required_day_1) ? (settings.rule_5_day_1 || settings.required_day_1).trim() : null;
  const required_day_2 = settings && (settings.rule_5_day_2 || settings.required_day_2) ? (settings.rule_5_day_2 || settings.required_day_2).trim() : null;

  const result = {
    department_id: deptId,
    department_name: dept ? dept.name : 'MEDIA',
    department_code: dept ? dept.code : 'MEDIA',
    enabled: rule_5_enabled,
    rule_5_enabled,
    day1: required_day_1,
    day2: required_day_2,
    required_day_1,
    required_day_2,
    active_days: (settings && settings.active_days) || (dept && dept.active_days) || 'Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday'
  };

  setCache(cacheKey, result);
  return result;
}

async function getTeacherRule5Status(teacherId, departmentId, preloadedSelections = null) {
  const deptId = departmentId ? parseInt(departmentId, 10) : 1;
  const rule5 = await getDepartmentRule5Settings(deptId);

  if (!rule5.rule_5_enabled || !rule5.required_day_1 || !rule5.required_day_2) {
    return {
      enabled: false,
      is_completed: true,
      day1: rule5.required_day_1,
      day2: rule5.required_day_2,
      day1_count: 0,
      day2_count: 0,
      day1_completed: true,
      day2_unlocked: true,
      day2_completed: true,
      status: 'DISABLED',
      message: 'Rule 5 is currently disabled.'
    };
  }

  const day1 = rule5.required_day_1;
  const day2 = rule5.required_day_2;

  const [selections, override] = await Promise.all([
    preloadedSelections
      ? Promise.resolve(preloadedSelections)
      : (teacherId
        ? db.all(`SELECT id, day, period, class_name, subject FROM teacher_selections WHERE teacher_id = $1`, [teacherId])
        : Promise.resolve([])),
    teacherId
      ? db.get(`SELECT * FROM teacher_selection_rule5_overrides WHERE teacher_id = $1 AND (day = $2 OR day = 'ALL')`, [teacherId, day2])
      : Promise.resolve(null)
  ]);

  const hasOverride = Boolean(override);
  const day1Count = (selections || []).filter(s => s.day === day1).length;
  const day2Count = (selections || []).filter(s => s.day === day2).length;

  const day1Completed = day1Count > 0;
  const day2Completed = day2Count > 0;
  const day2Unlocked = day1Completed || day2Count > 0 || hasOverride;
  const bothCompleted = day1Completed && day2Completed;

  let status = 'NOT_STARTED';
  let message = `Complete your ${day1} selection to unlock ${day2}.`;

  if (bothCompleted) {
    status = 'COMPLETED';
    message = 'Required 2-Day Selection Completed ✓. You can continue selecting additional subjects from either day.';
  } else if (day2Unlocked) {
    status = 'PARTIALLY_COMPLETED';
    message = `1 of 2 required days completed. ${day2} is now unlocked.`;
  }

  return {
    enabled: true,
    is_completed: bothCompleted,
    day1,
    day2,
    day1_count: day1Count,
    day2_count: day2Count,
    day1_completed: day1Completed,
    day2_unlocked: day2Unlocked,
    day2_completed: day2Completed,
    has_override: hasOverride,
    override_reason: override ? override.reason : null,
    override_by: override ? override.unlocked_by_name : null,
    override_date: override ? override.created_at : null,
    status,
    message
  };
}

async function getDepartmentSelectionStatus(departmentId) {
  const deptId = departmentId ? parseInt(departmentId, 10) : 1;
  const cacheKey = `dept_sel_status_${deptId}`;
  let settings = getCache(cacheKey, 5000);
  if (settings === null) {
    settings = await db.get(`SELECT * FROM teacher_selection_settings WHERE department_id = $1 ORDER BY id DESC LIMIT 1`, [deptId]);
    setCache(cacheKey, settings || false);
  }
  if (settings === false) settings = null;

  const now = new Date();
  const isLocked = Boolean(settings && settings.is_locked);

  if (!settings) {
    return {
      isOpen: true,
      isClosed: false,
      isLocked: false,
      is_locked: false,
      code: 'SELECTION_OPEN',
      reason: 'OPEN',
      message: 'Subject selection is currently open.',
      startDatetime: null,
      endDatetime: null,
      settings: {
        department_id: deptId,
        is_open: true,
        is_locked: false,
        is_timetable_published: true,
        allow_edit: true,
        min_periods: 2,
        max_periods: 3,
        start_datetime: null,
        end_datetime: null
      }
    };
  }

  if (settings.is_open === false) {
    return {
      isOpen: false,
      isClosed: true,
      isLocked,
      is_locked: isLocked,
      code: 'SELECTION_CLOSED',
      reason: 'MANUALLY_CLOSED',
      message: 'Subject selection is currently closed by the administrator.',
      startDatetime: settings.start_datetime,
      endDatetime: settings.end_datetime,
      settings
    };
  }

  if (settings.start_datetime && new Date(settings.start_datetime) > now) {
    return {
      isOpen: false,
      isClosed: true,
      isLocked,
      is_locked: isLocked,
      code: 'NOT_STARTED',
      reason: 'NOT_STARTED',
      message: `Subject selection will open at ${new Date(settings.start_datetime).toLocaleString()}.`,
      startDatetime: settings.start_datetime,
      endDatetime: settings.end_datetime,
      settings
    };
  }

  if (settings.end_datetime && new Date(settings.end_datetime) < now) {
    return {
      isOpen: false,
      isClosed: true,
      isLocked,
      is_locked: isLocked,
      code: 'EXPIRED',
      reason: 'DEADLINE_PASSED',
      message: 'Subject selection deadline has passed. Selections are closed.',
      startDatetime: settings.start_datetime,
      endDatetime: settings.end_datetime,
      settings
    };
  }

  if (settings.is_timetable_published === false) {
    return {
      isOpen: false,
      isClosed: true,
      isLocked,
      is_locked: isLocked,
      code: 'SELECTION_CLOSED',
      reason: 'TIMETABLE_NOT_PUBLISHED',
      message: 'Timetable has not been published yet.',
      startDatetime: settings.start_datetime,
      endDatetime: settings.end_datetime,
      settings
    };
  }

  return {
    isOpen: true,
    isClosed: false,
    isLocked,
    is_locked: isLocked,
    code: 'SELECTION_OPEN',
    reason: 'ACTIVE',
    message: 'Subject selection is open.',
    startDatetime: settings.start_datetime,
    endDatetime: settings.end_datetime,
    settings
  };
}

async function getDepartmentObserverSettings(departmentId) {
  const deptId = departmentId ? parseInt(departmentId, 10) : 1;
  const cacheKey = `dept_obs_settings_${deptId}`;
  const cached = getCache(cacheKey, 10000);
  if (cached) return cached;

  let settings = await db.get(`SELECT * FROM observer_settings WHERE department_id = $1 ORDER BY id DESC LIMIT 1`, [deptId]);
  if (!settings) {
    settings = {
      department_id: deptId,
      enabled: true,
      observers_per_class: 2,
      current_period_exclusion: true,
      next_period_exclusion: true,
      balanced_allocation: true,
      random_allocation: true,
      leader_required: true
    };
  }
  setCache(cacheKey, settings);
  return settings;
}

async function getDepartmentObserverLeader(departmentId) {
  const deptId = departmentId ? parseInt(departmentId, 10) : 1;
  return await db.get(`
    SELECT dol.*, u.full_name as teacher_name, u.username, u.email, u.phone, u.role
    FROM department_observer_leaders dol
    JOIN users u ON dol.teacher_id = u.id
    WHERE dol.department_id = $1 AND dol.status = 'active'
    ORDER BY dol.id DESC LIMIT 1
  `, [deptId]);
}

module.exports = {
  STANDARD_PERIOD_TIMES,
  logTeacherAction,
  logObserverAction,
  getDepartmentAssignedClasses,
  getDepartmentRule4Settings,
  getDepartmentRule5Settings,
  getTeacherRule5Status,
  getDepartmentSelectionStatus,
  getDepartmentObserverSettings,
  getDepartmentObserverLeader
};
