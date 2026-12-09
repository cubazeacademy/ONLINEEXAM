/**
 * CUET Learning Platform — In-App Notifications, Daily Reminders & Audit/Activity Logging
 */
const db = require('../db');

async function logStudentActivity({
  studentId,
  studentName = '',
  username = '',
  activityType,
  subjectId = null,
  unitId = null,
  details = {}
}) {
  if (!studentId || !activityType) return;
  try {
    await db.run(
      `INSERT INTO cuet_student_activity_logs
       (student_id, student_name, username, activity_type, subject_id, unit_id, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        studentId,
        studentName || '',
        username || '',
        activityType,
        subjectId || null,
        unitId || null,
        JSON.stringify(details || {})
      ]
    );
  } catch (err) {
    console.error('CUET student activity log warning:', err.message);
  }
}

async function logAdminActivity(adminUser, {
  actionType,
  affectedRecord = '',
  previousValue = null,
  newValue = null
}) {
  if (!adminUser || !actionType) return;
  try {
    await db.run(
      `INSERT INTO cuet_admin_activity_logs
       (admin_id, admin_username, admin_source, action_type, affected_record, previous_value, new_value)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)`,
      [
        String(adminUser.id || ''),
        adminUser.username || 'admin',
        adminUser.identityType || 'admin',
        actionType,
        String(affectedRecord || ''),
        previousValue !== null && previousValue !== undefined ? JSON.stringify(previousValue) : null,
        newValue !== null && newValue !== undefined ? JSON.stringify(newValue) : null
      ]
    );
  } catch (err) {
    console.error('CUET admin activity log warning:', err.message);
  }
}

async function notifyAssignedStudents({
  subjectId = null,
  type,
  title,
  message,
  linkTarget = {}
}) {
  try {
    let students;
    if (subjectId) {
      students = await db.all(
        `SELECT DISTINCT u.id
         FROM cuet_users u
         LEFT JOIN cuet_student_subjects ss ON ss.student_id = u.id AND ss.subject_id = $1
         WHERE u.role = 'cuet_student'
           AND u.status = 'active'
           AND (u.assign_all_subjects = TRUE OR ss.subject_id IS NOT NULL)`,
        [subjectId]
      );
    } else {
      students = await db.all(
        `SELECT id FROM cuet_users WHERE role = 'cuet_student' AND status = 'active'`
      );
    }

    if (!students.length) return 0;

    const studentIds = students.map((s) => s.id);
    const linkJson = JSON.stringify(linkTarget || {});
    await db.run(
      `INSERT INTO cuet_notifications (student_id, type, title, message, link_target)
       SELECT sid, $2, $3, $4, $5::jsonb
       FROM UNNEST($1::int[]) AS sid`,
      [studentIds, type, title, message, linkJson]
    );
    return studentIds.length;
  } catch (err) {
    console.error('CUET notifyAssignedStudents warning:', err.message);
    return 0;
  }
}

const dailyReminderCache = new Set();

/**
 * Generates deduplicated daily reminders (max once per day per reminder type per student)
 * encouraging students to attend pending MCQ practice and complete unfinished units.
 */
async function ensureDailyRemindersForStudent(studentId, assignAllSubjects = false) {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const cacheKey = `${studentId}:${today}`;
    if (dailyReminderCache.has(cacheKey)) return;

    const dedupeKey = `daily_reminder_practice_${today}`;
    const alreadySent = await db.get(
      `SELECT 1 FROM cuet_notifications WHERE student_id = $1 AND dedupe_key = $2 LIMIT 1`,
      [studentId, dedupeKey]
    );
    if (alreadySent) {
      if (dailyReminderCache.size > 1000) dailyReminderCache.clear();
      dailyReminderCache.add(cacheKey);
      return;
    }

    const incompleteUnits = await db.all(
      `SELECT u.id AS unit_id, u.name AS unit_name, u.subject_id, s.name AS subject_name,
              COUNT(DISTINCT q.id)::int AS active_q_count,
              COUNT(DISTINCT m.question_id)::int AS mastered_q_count
       FROM cuet_units u
       JOIN cuet_subjects s ON s.id = u.subject_id
       JOIN cuet_questions q ON q.unit_id = u.id AND q.is_active = TRUE
       LEFT JOIN cuet_unit_mastery m ON m.unit_id = u.id AND m.question_id = q.id AND m.student_id = $1
       WHERE s.is_enabled = TRUE
         AND u.is_enabled = TRUE
         AND (
           $2::boolean = TRUE
           OR EXISTS (
             SELECT 1 FROM cuet_student_subjects ss
             WHERE ss.student_id = $1 AND ss.subject_id = s.id
           )
         )
       GROUP BY u.id, u.name, u.subject_id, s.name, s.sort_order, u.sort_order
       HAVING COUNT(DISTINCT q.id) > COUNT(DISTINCT m.question_id)
       ORDER BY s.sort_order ASC, u.sort_order ASC`,
      [studentId, Boolean(assignAllSubjects)]
    );

    if (!incompleteUnits.length) {
      if (dailyReminderCache.size > 1000) dailyReminderCache.clear();
      dailyReminderCache.add(cacheKey);
      return;
    }

    const totalPendingQuestions = incompleteUnits.reduce(
      (sum, row) => sum + Math.max(0, row.active_q_count - row.mastered_q_count),
      0
    );
    const firstUnit = incompleteUnits[0];

    await db.run(
      `INSERT INTO cuet_notifications (student_id, type, title, message, link_target, dedupe_key)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)
       ON CONFLICT (student_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
      [
        studentId,
        'daily_reminder_practice',
        'Daily Learning Reminder: Pending MCQ Practice',
        `You have ${totalPendingQuestions} MCQ question${totalPendingQuestions === 1 ? '' : 's'} remaining across ${incompleteUnits.length} unfinished unit${incompleteUnits.length === 1 ? '' : 's'}. Continue practicing "${firstUnit.subject_name} — ${firstUnit.unit_name}" today!`,
        JSON.stringify({
          view: 'practice',
          subject_id: firstUnit.subject_id,
          unit_id: firstUnit.unit_id
        }),
        dedupeKey
      ]
    );
    if (dailyReminderCache.size > 1000) dailyReminderCache.clear();
    dailyReminderCache.add(cacheKey);
  } catch (err) {
    console.error('CUET ensureDailyRemindersForStudent warning:', err.message);
  }
}

module.exports = {
  logStudentActivity,
  logAdminActivity,
  notifyAssignedStudents,
  ensureDailyRemindersForStudent
};
