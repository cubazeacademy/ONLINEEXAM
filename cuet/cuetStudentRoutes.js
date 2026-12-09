/**
 * CUET Learning Platform — Student API Routes
 * Strictly isolated to authenticated `cuet_student` owning their data and assigned enabled subjects/units.
 */
const express = require('express');
const router = express.Router();
const db = require('../db');
const { shuffleArray } = require('./cuetCrypto');
const {
  requireCuetStudent,
  assertStudentSubjectAccess,
  assertStudentUnitAccess
} = require('./cuetAuth');
const {
  logStudentActivity,
  ensureDailyRemindersForStudent
} = require('./cuetNotifications');

router.use(requireCuetStudent);

function toInt(val) {
  const n = parseInt(val, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function round2(val) {
  return Math.round((Number(val) || 0) * 100) / 100;
}

const DAILY_QUOTES = [
  { quote: 'Success is the sum of small efforts, repeated day in and day out.', author: 'Robert Collier' },
  { quote: 'Education is the most powerful weapon which you can use to change the world.', author: 'Nelson Mandela' },
  { quote: 'The expert in anything was once a beginner.', author: 'Helen Hayes' },
  { quote: 'Consistency transforms average effort into extraordinary academic mastery.', author: 'CUET Learning Platform' },
  { quote: 'Push yourself, because no one else is going to do it for you.', author: 'CUET Learning Platform' },
  { quote: 'Discipline is choosing between what you want now and what you want most.', author: 'Abraham Lincoln' },
  { quote: 'Every question you practice today sharpens your confidence for exam day.', author: 'CUET Learning Platform' },
  { quote: 'Believe you can and you are halfway there.', author: 'Theodore Roosevelt' },
  { quote: 'Learning never exhausts the mind; it strengthens it.', author: 'Leonardo da Vinci' },
  { quote: 'Great results begin with a focused unit, a curious mind, and steady daily practice.', author: 'CUET Learning Platform' }
];

function getDailyQuote() {
  const dayNumber = Math.floor(Date.now() / (1000 * 60 * 60 * 24));
  return DAILY_QUOTES[dayNumber % DAILY_QUOTES.length];
}

// =========================================================================
// 1. STUDENT LEARNING DASHBOARD
// =========================================================================
router.get('/dashboard', async (req, res) => {
  try {
    const student = req.cuetUser;
    const prefetchedLastUnitId = student.last_visited_unit_id ? Number(student.last_visited_unit_id) : null;
    const [
      ,
      subjects,
      unitStatuses,
      practiceAgg,
      mockAgg,
      continueCheck,
      recentPractice,
      recentMocks,
      notifications,
      unreadRow,
      subjectMockStats,
      prefetchedLastUnitAttempts
    ] = await Promise.all([
      ensureDailyRemindersForStudent(student.id, student.assign_all_subjects),
      db.all(
        `SELECT s.id, s.name, s.slug, s.description, s.sort_order, s.is_enabled
         FROM cuet_subjects s
         WHERE ($2::boolean = TRUE OR EXISTS (
           SELECT 1 FROM cuet_student_subjects ss WHERE ss.student_id = $1 AND ss.subject_id = s.id
         ))
         ORDER BY s.sort_order ASC, s.id ASC`,
        [student.id, student.assign_all_subjects]
      ),
      db.all(
        `SELECT u.id, u.subject_id, s.name AS subject_name, s.is_enabled AS subject_enabled,
                u.unit_number, u.name, u.is_enabled,
                COALESCE(qagg.active_q, 0)::int AS active_q,
                COALESCE(magg.mastered_q, 0)::int AS mastered_q,
                COALESCE(pa.attempts_count, 0)::int AS attempts_count,
                COALESCE(pa.correct_attempts, 0)::int AS correct_attempts,
                COALESCE(pa.wrong_attempts, 0)::int AS wrong_attempts,
                pa.last_practiced_at
         FROM cuet_units u
         JOIN cuet_subjects s ON s.id = u.subject_id
         LEFT JOIN (
           SELECT unit_id, COUNT(*)::int AS active_q
           FROM cuet_questions
           WHERE is_active = TRUE
           GROUP BY unit_id
         ) qagg ON qagg.unit_id = u.id
         LEFT JOIN (
           SELECT m.unit_id, COUNT(DISTINCT m.question_id)::int AS mastered_q
           FROM cuet_unit_mastery m
           JOIN cuet_questions q ON q.id = m.question_id AND q.is_active = TRUE
           WHERE m.student_id = $1
           GROUP BY m.unit_id
         ) magg ON magg.unit_id = u.id
         LEFT JOIN (
           SELECT unit_id,
                  COUNT(*)::int AS attempts_count,
                  COUNT(*) FILTER (WHERE is_correct = TRUE)::int AS correct_attempts,
                  COUNT(*) FILTER (WHERE is_correct = FALSE)::int AS wrong_attempts,
                  MAX(answered_at) AS last_practiced_at
           FROM cuet_practice_attempts
           WHERE student_id = $1
           GROUP BY unit_id
         ) pa ON pa.unit_id = u.id
         WHERE ($2::boolean = TRUE OR EXISTS (
           SELECT 1 FROM cuet_student_subjects ss WHERE ss.student_id = $1 AND ss.subject_id = s.id
         ))
         ORDER BY s.sort_order ASC, u.sort_order ASC, u.unit_number ASC`,
        [student.id, student.assign_all_subjects]
      ),
      db.get(
        `SELECT COUNT(*)::int AS total_attempts,
                COUNT(*) FILTER (WHERE is_correct = TRUE)::int AS correct_answers,
                COUNT(*) FILTER (WHERE is_correct = FALSE)::int AS wrong_answers
         FROM cuet_practice_attempts
         WHERE student_id = $1`,
        [student.id]
      ),
      db.get(
        `SELECT COUNT(*)::int AS total_mocks,
                COALESCE(ROUND(AVG(accuracy), 1), 0) AS avg_mock_accuracy,
                COALESCE(MAX(score), 0)::numeric(8,2) AS best_score
         FROM cuet_mock_test_attempts
         WHERE student_id = $1 AND status = 'completed'`,
        [student.id]
      ),
      prefetchedLastUnitId && student.last_visited_subject_id
        ? assertStudentUnitAccess(student, prefetchedLastUnitId, true)
        : Promise.resolve({ allowed: false }),
      db.all(
        `SELECT pa.id, pa.unit_id, pa.subject_id, pa.is_correct, pa.selected_option, pa.answered_at,
                pa.question_snapshot->>'question_text' AS question_text,
                s.name AS subject_name, u.name AS unit_name
         FROM cuet_practice_attempts pa
         LEFT JOIN cuet_subjects s ON s.id = pa.subject_id
         LEFT JOIN cuet_units u ON u.id = pa.unit_id
         WHERE pa.student_id = $1
         ORDER BY pa.answered_at DESC
         LIMIT 6`,
        [student.id]
      ),
      db.all(
        `SELECT mta.id, mta.mock_test_id, mta.test_name, mta.score, mta.total_questions,
                mta.total_possible_marks, mta.positive_marks_earned, mta.negative_marks_deducted,
                mta.correct_count, mta.wrong_count, mta.accuracy, mta.submitted_at,
                s.name AS subject_name
         FROM cuet_mock_test_attempts mta
         LEFT JOIN cuet_subjects s ON s.id = mta.subject_id
         WHERE mta.student_id = $1 AND mta.status = 'completed'
         ORDER BY mta.submitted_at DESC NULLS LAST
         LIMIT 5`,
        [student.id]
      ),
      db.all(
        `SELECT id, type, title, message, link_target, is_read, created_at
         FROM cuet_notifications
         WHERE student_id = $1
         ORDER BY created_at DESC
         LIMIT 6`,
        [student.id]
      ),
      db.get(
        `SELECT COUNT(*)::int AS unread FROM cuet_notifications WHERE student_id = $1 AND is_read = FALSE`,
        [student.id]
      ),
      db.all(
        `SELECT subject_id, COUNT(*)::int AS mock_count,
                COALESCE(ROUND(AVG(accuracy), 1), 0) AS avg_mock_accuracy
         FROM cuet_mock_test_attempts
         WHERE student_id = $1 AND status = 'completed'
         GROUP BY subject_id`,
        [student.id]
      ),
      prefetchedLastUnitId
        ? db.all(
            `SELECT pa.id, pa.selected_option, pa.is_correct, pa.answered_at,
                    pa.question_snapshot->>'question_text' AS question_text,
                    pa.question_snapshot->>'option_a' AS option_a,
                    pa.question_snapshot->>'option_b' AS option_b,
                    pa.question_snapshot->>'option_c' AS option_c,
                    pa.question_snapshot->>'option_d' AS option_d,
                    pa.question_snapshot->>'correct_option' AS correct_option,
                    pa.question_snapshot->>'quick_note' AS quick_note
             FROM cuet_practice_attempts pa
             WHERE pa.student_id = $1 AND pa.unit_id = $2
             ORDER BY pa.answered_at DESC
             LIMIT 6`,
            [student.id, prefetchedLastUnitId]
          )
        : Promise.resolve([])
    ]);

    const mockStatsBySubj = new Map((subjectMockStats || []).map((m) => [m.subject_id, m]));

    const enrichedUnits = unitStatuses.map((u) => {
      const att = Number(u.attempts_count || 0);
      const cor = Number(u.correct_attempts || 0);
      const isCompleted = u.active_q > 0 && u.mastered_q >= u.active_q;
      const pct = u.active_q > 0 ? Math.min(100, Math.round((u.mastered_q / u.active_q) * 100)) : 0;
      return {
        ...u,
        locked: !u.subject_enabled || !u.is_enabled,
        is_completed: isCompleted,
        completion_percentage: pct,
        accuracy: att > 0 ? Number(((cor / att) * 100).toFixed(1)) : 0
      };
    });

    const enrichedSubjects = subjects.map((sub) => {
      const subUnits = enrichedUnits.filter((u) => u.subject_id === sub.id);
      const totalUnits = subUnits.length;
      const enabledUnits = subUnits.filter((u) => u.is_enabled).length;
      const totalQuestions = subUnits.reduce((sum, u) => sum + (u.is_enabled ? Number(u.active_q || 0) : 0), 0);
      const masteredQuestions = subUnits.reduce((sum, u) => sum + Number(u.mastered_q || 0), 0);
      const completedUnits = subUnits.filter((u) => u.is_completed).length;
      const pendingUnits = Math.max(0, totalUnits - completedUnits);
      const progressPct = totalQuestions > 0
        ? Math.min(100, Math.round((masteredQuestions / totalQuestions) * 100))
        : (completedUnits > 0 && totalUnits > 0 ? Math.round((completedUnits / totalUnits) * 100) : 0);
      const pAttempts = subUnits.reduce((sum, u) => sum + Number(u.attempts_count || 0), 0);
      const pCorrect = subUnits.reduce((sum, u) => sum + Number(u.correct_attempts || 0), 0);
      const pWrong = subUnits.reduce((sum, u) => sum + Number(u.wrong_attempts || 0), 0);
      const mStat = mockStatsBySubj.get(sub.id);
      return {
        ...sub,
        total_units: totalUnits,
        enabled_units: enabledUnits,
        total_questions: totalQuestions,
        mastered_questions: masteredQuestions,
        completed_units: completedUnits,
        pending_units: pendingUnits,
        progress_percentage: progressPct,
        practice_attempts: pAttempts,
        practice_correct: pCorrect,
        practice_wrong: pWrong,
        practice_accuracy: pAttempts > 0 ? Number(((pCorrect / pAttempts) * 100).toFixed(1)) : 0,
        mock_count: mStat ? Number(mStat.mock_count || 0) : 0,
        avg_mock_accuracy: mStat ? Number(mStat.avg_mock_accuracy || 0) : 0,
        units: subUnits
      };
    });

    const continueLearning = continueCheck && continueCheck.allowed ? {
      subject_id: continueCheck.subject.id,
      subject_name: continueCheck.subject.name,
      unit_id: continueCheck.unit.id,
      unit_number: continueCheck.unit.unit_number,
      unit_name: continueCheck.unit.name
    } : null;

    // Last Attended Unit Review (uses last visited unit or most recently attempted unit if accessible)
    const lastUnitCandidateId = (continueLearning && continueLearning.unit_id) ||
      (recentPractice[0] && recentPractice[0].unit_id) ||
      null;
    let lastAttendedUnitReview = null;
    if (lastUnitCandidateId) {
      const unitInfo = enrichedUnits.find((u) => u.id === lastUnitCandidateId && !u.locked);
      if (unitInfo) {
        const lastUnitAttempts = prefetchedLastUnitId === unitInfo.id
          ? prefetchedLastUnitAttempts
          : await db.all(
              `SELECT pa.id, pa.selected_option, pa.is_correct, pa.answered_at,
                      pa.question_snapshot->>'question_text' AS question_text,
                      pa.question_snapshot->>'option_a' AS option_a,
                      pa.question_snapshot->>'option_b' AS option_b,
                      pa.question_snapshot->>'option_c' AS option_c,
                      pa.question_snapshot->>'option_d' AS option_d,
                      pa.question_snapshot->>'correct_option' AS correct_option,
                      pa.question_snapshot->>'quick_note' AS quick_note
               FROM cuet_practice_attempts pa
               WHERE pa.student_id = $1 AND pa.unit_id = $2
               ORDER BY pa.answered_at DESC
               LIMIT 6`,
              [student.id, unitInfo.id]
            );
        lastAttendedUnitReview = {
          subject_id: unitInfo.subject_id,
          subject_name: unitInfo.subject_name,
          unit_id: unitInfo.id,
          unit_number: unitInfo.unit_number,
          unit_name: unitInfo.name,
          active_q: unitInfo.active_q,
          mastered_q: unitInfo.mastered_q,
          attempts_count: unitInfo.attempts_count,
          correct_attempts: unitInfo.correct_attempts,
          wrong_attempts: unitInfo.wrong_attempts,
          accuracy: unitInfo.accuracy,
          is_completed: unitInfo.is_completed,
          completion_percentage: unitInfo.completion_percentage,
          last_practiced_at: unitInfo.last_practiced_at,
          recentAttempts: lastUnitAttempts
        };
      }
    }

    const totalCompletedUnits = enrichedSubjects.reduce((s, x) => s + x.completed_units, 0);
    const totalPendingUnits = enrichedSubjects.reduce((s, x) => s + x.pending_units, 0);
    const totalAttempts = practiceAgg?.total_attempts || 0;
    const correctAns = practiceAgg?.correct_answers || 0;
    const wrongAns = practiceAgg?.wrong_answers || 0;

    return res.json({
      student: {
        id: student.id,
        full_name: student.full_name,
        username: student.username,
        student_id_number: student.student_id_number,
        phone: student.phone,
        email: student.email
      },
      dailyQuote: getDailyQuote(),
      subjects: enrichedSubjects,
      unitAnalytics: enrichedUnits,
      lastAttendedUnitReview,
      continueLearning,
      analytics: {
        total_questions_attempted: totalAttempts,
        correct_answers: correctAns,
        wrong_answers: wrongAns,
        accuracy_percentage: totalAttempts > 0 ? Number(((correctAns / totalAttempts) * 100).toFixed(1)) : 0,
        completed_units: totalCompletedUnits,
        pending_units: totalPendingUnits,
        total_mocks_taken: mockAgg?.total_mocks || 0,
        avg_mock_accuracy: Number(mockAgg?.avg_mock_accuracy || 0),
        best_mock_score: mockAgg?.best_score || 0
      },
      recentPractice,
      recentMocks,
      notifications,
      unreadNotifications: unreadRow?.unread || 0
    });
  } catch (err) {
    console.error('CUET student dashboard error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 2. ASSIGNED SUBJECTS & UNITS VIEW
// =========================================================================
router.get('/subjects/:id', async (req, res) => {
  try {
    const student = req.cuetUser;
    const subjectId = toInt(req.params.id);
    if (!subjectId) return res.status(400).json({ error: 'Invalid subject ID.' });

    const access = await assertStudentSubjectAccess(student, subjectId, false);
    if (!access.allowed) return res.status(access.status).json({ error: access.error });

    if (access.subject.is_enabled) {
      db.run(
        `UPDATE cuet_users SET last_visited_subject_id = $1 WHERE id = $2`,
        [subjectId, student.id]
      ).catch(() => {});
      void logStudentActivity({
        studentId: student.id,
        studentName: student.full_name,
        username: student.username,
        activityType: 'subject_visit',
        subjectId,
        details: { subject_name: access.subject.name }
      });
    }

    const units = await db.all(
      `SELECT u.id, u.subject_id, u.unit_number, u.name, u.description, u.sort_order, u.is_enabled,
              COALESCE(qagg.total_questions, 0)::int AS total_questions,
              COALESCE(magg.mastered_questions, 0)::int AS mastered_questions,
              COALESCE(pa.total_attempts, 0)::int AS total_attempts,
              COALESCE(pa.correct_attempts, 0)::int AS correct_attempts,
              COALESCE(nagg.notes_count, 0)::int AS notes_count,
              psagg.active_session_id
       FROM cuet_units u
       LEFT JOIN (
         SELECT unit_id, COUNT(*)::int AS total_questions
         FROM cuet_questions WHERE is_active = TRUE GROUP BY unit_id
       ) qagg ON qagg.unit_id = u.id
       LEFT JOIN (
         SELECT m.unit_id, COUNT(DISTINCT m.question_id)::int AS mastered_questions
         FROM cuet_unit_mastery m
         JOIN cuet_questions q ON q.id = m.question_id AND q.is_active = TRUE
         WHERE m.student_id = $1
         GROUP BY m.unit_id
       ) magg ON magg.unit_id = u.id
       LEFT JOIN (
         SELECT unit_id,
                COUNT(*)::int AS total_attempts,
                COUNT(*) FILTER (WHERE is_correct = TRUE)::int AS correct_attempts
         FROM cuet_practice_attempts WHERE student_id = $1 GROUP BY unit_id
       ) pa ON pa.unit_id = u.id
       LEFT JOIN (
         SELECT unit_id, COUNT(*)::int AS notes_count FROM cuet_notes GROUP BY unit_id
       ) nagg ON nagg.unit_id = u.id
       LEFT JOIN LATERAL (
         SELECT ps.id AS active_session_id
         FROM cuet_practice_sessions ps
         WHERE ps.student_id = $1 AND ps.unit_id = u.id AND ps.status = 'in_progress'
         ORDER BY ps.updated_at DESC LIMIT 1
       ) psagg ON TRUE
       WHERE u.subject_id = $2
       ORDER BY u.sort_order ASC, u.unit_number ASC, u.id ASC`,
      [student.id, subjectId]
    );

    const enrichedUnits = units.map((u) => {
      const remaining = Math.max(0, u.total_questions - u.mastered_questions);
      const isCompleted = u.total_questions > 0 && u.mastered_questions >= u.total_questions;
      return {
        ...u,
        locked: !access.subject.is_enabled || !u.is_enabled,
        remaining_questions: remaining,
        is_completed: isCompleted,
        completion_percentage: u.total_questions > 0 ? Math.min(100, Math.round((u.mastered_questions / u.total_questions) * 100)) : 0
      };
    });

    return res.json({
      subject: { ...access.subject, locked: !access.subject.is_enabled },
      units: enrichedUnits
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 3. UNIT MCQ PRACTICE MODE (Resume / New Session / Instant Submit / Quick Note Rule)
// =========================================================================
async function getUnitPracticeSummary(studentId, unitId) {
  const stats = await db.get(
    `SELECT
       (SELECT COUNT(*)::int FROM cuet_questions WHERE unit_id = $2 AND is_active = TRUE) AS total_questions,
       (SELECT COUNT(DISTINCT m.question_id)::int FROM cuet_unit_mastery m JOIN cuet_questions q ON q.id = m.question_id WHERE m.student_id = $1 AND m.unit_id = $2 AND q.is_active = TRUE) AS mastered_count,
       (SELECT COUNT(DISTINCT pa.question_id)::int FROM cuet_practice_attempts pa WHERE pa.student_id = $1 AND pa.unit_id = $2) AS distinct_attempted,
       (SELECT COUNT(*)::int FROM cuet_practice_attempts pa WHERE pa.student_id = $1 AND pa.unit_id = $2) AS total_attempts,
       (SELECT COUNT(*)::int FROM cuet_practice_attempts pa WHERE pa.student_id = $1 AND pa.unit_id = $2 AND pa.is_correct = TRUE) AS correct_attempts,
       (SELECT COUNT(*)::int FROM cuet_practice_attempts pa WHERE pa.student_id = $1 AND pa.unit_id = $2 AND pa.is_correct = FALSE) AS wrong_attempts`,
    [studentId, unitId]
  );
  const totalQ = stats?.total_questions || 0;
  const mastered = stats?.mastered_count || 0;
  return {
    total_questions: totalQ,
    questions_attempted: stats?.distinct_attempted || 0,
    total_attempt_events: stats?.total_attempts || 0,
    correct_answers: stats?.correct_attempts || 0,
    wrong_answers: stats?.wrong_attempts || 0,
    mastered_questions: mastered,
    not_yet_mastered: Math.max(0, totalQ - mastered),
    is_completed: totalQ > 0 && mastered >= totalQ,
    completion_status: totalQ === 0 ? 'empty' : (mastered >= totalQ ? 'completed' : 'pending')
  };
}

router.get('/units/:unitId/practice/status', async (req, res) => {
  try {
    const student = req.cuetUser;
    const unitId = toInt(req.params.unitId);
    if (!unitId) return res.status(400).json({ error: 'Invalid unit ID.' });

    const access = await assertStudentUnitAccess(student, unitId, true);
    if (!access.allowed) return res.status(access.status).json({ error: access.error });

    db.run(
      `UPDATE cuet_users SET last_visited_subject_id = $1, last_visited_unit_id = $2 WHERE id = $3`,
      [access.subject.id, unitId, student.id]
    ).catch(() => {});
    void logStudentActivity({
      studentId: student.id,
      studentName: student.full_name,
      username: student.username,
      activityType: 'unit_visit',
      subjectId: access.subject.id,
      unitId,
      details: { unit_name: access.unit.name }
    });

    const [summary, activeSession, history] = await Promise.all([
      getUnitPracticeSummary(student.id, unitId),
      db.get(
        `SELECT id, current_index, display_mode, total_questions, correct_count, wrong_count, started_at, updated_at
         FROM cuet_practice_sessions
         WHERE student_id = $1 AND unit_id = $2 AND status = 'in_progress'
         ORDER BY updated_at DESC LIMIT 1`,
        [student.id, unitId]
      ),
      db.all(
        `SELECT id, total_questions, correct_count, wrong_count, status, started_at, completed_at
         FROM cuet_practice_sessions
         WHERE student_id = $1 AND unit_id = $2
         ORDER BY started_at DESC
         LIMIT 15`,
        [student.id, unitId]
      )
    ]);

    return res.json({
      subject: access.subject,
      unit: access.unit,
      summary,
      activeSession,
      history
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/units/:unitId/practice/start', async (req, res) => {
  try {
    const student = req.cuetUser;
    const unitId = toInt(req.params.unitId);
    const { mode = 'resume', display_mode = 'one' } = req.body || {};
    if (!unitId) return res.status(400).json({ error: 'Invalid unit ID.' });

    const access = await assertStudentUnitAccess(student, unitId, true);
    if (!access.allowed) return res.status(access.status).json({ error: access.error });

    const cleanDisplayMode = display_mode === 'all' ? 'all' : 'one';
    let session = null;

    if (mode === 'resume') {
      session = await db.get(
        `SELECT * FROM cuet_practice_sessions
         WHERE student_id = $1 AND unit_id = $2 AND status = 'in_progress'
         ORDER BY updated_at DESC LIMIT 1`,
        [student.id, unitId]
      );
    }

    if (!session) {
      const activeQs = await db.all(
        `SELECT id FROM cuet_questions WHERE unit_id = $1 AND is_active = TRUE`,
        [unitId]
      );
      if (!activeQs.length) {
        return res.status(400).json({ error: 'No practice MCQ questions have been added to this unit yet.' });
      }
      const shuffledIds = shuffleArray(activeQs.map((q) => q.id));
      session = await db.get(
        `INSERT INTO cuet_practice_sessions
         (student_id, subject_id, unit_id, question_ids_order, current_index, display_mode, status, total_questions)
         VALUES ($1, $2, $3, $4::jsonb, 0, $5, 'in_progress', $6)
         RETURNING *`,
        [student.id, access.subject.id, unitId, JSON.stringify(shuffledIds), cleanDisplayMode, shuffledIds.length]
      );
    }

    const qIds = Array.isArray(session.question_ids_order) ? session.question_ids_order : [];
    const [attempts, dbQuestions, summary] = await Promise.all([
      db.all(
        `SELECT question_id, selected_option, is_correct, question_snapshot, answered_at
         FROM cuet_practice_attempts
         WHERE session_id = $1`,
        [session.id]
      ),
      qIds.length
        ? db.all(
            `SELECT id, question_text, option_a, option_b, option_c, option_d, correct_option, quick_note
             FROM cuet_questions WHERE id = ANY($1::int[])`,
            [qIds]
          )
        : Promise.resolve([]),
      getUnitPracticeSummary(student.id, unitId)
    ]);
    const attemptByQid = new Map(attempts.map((a) => [a.question_id, a]));
    const qMap = new Map(dbQuestions.map((q) => [q.id, q]));

    // Practice Mode payload includes correct_option & quick_note in memory so UI can evaluate instantly;
    // frontend strictly hides correct_option & quick_note until answered === true.
    const orderedQuestions = qIds.map((qid) => {
      const prevAttempt = attemptByQid.get(qid);
      const q = qMap.get(qid) || (prevAttempt && prevAttempt.question_snapshot);
      if (!q) return null;

      const qNote = ((prevAttempt && prevAttempt.question_snapshot?.quick_note) || q.quick_note || '').trim();
      const corrOpt = (prevAttempt && prevAttempt.question_snapshot?.correct_option) || q.correct_option;

      if (prevAttempt) {
        return {
          id: qid,
          question_text: q.question_text,
          option_a: q.option_a,
          option_b: q.option_b,
          option_c: q.option_c,
          option_d: q.option_d,
          answered: true,
          locked: true,
          selected_option: prevAttempt.selected_option,
          is_correct: prevAttempt.is_correct,
          correct_option: corrOpt,
          quick_note: qNote,
          auto_show_quick_note: !prevAttempt.is_correct && Boolean(qNote)
        };
      }
      return {
        id: qid,
        question_text: q.question_text,
        option_a: q.option_a,
        option_b: q.option_b,
        option_c: q.option_c,
        option_d: q.option_d,
        correct_option: corrOpt,
        quick_note: qNote,
        answered: false,
        locked: false
      };
    }).filter(Boolean);

    return res.json({
      subject: access.subject,
      unit: access.unit,
      session: {
        id: session.id,
        current_index: session.current_index,
        display_mode: session.display_mode,
        status: session.status,
        total_questions: orderedQuestions.length,
        correct_count: session.correct_count,
        wrong_count: session.wrong_count
      },
      questions: orderedQuestions,
      summary
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/practice/:sessionId/answer', async (req, res) => {
  try {
    const student = req.cuetUser;
    const sessionId = toInt(req.params.sessionId);
    const { question_id, selected_option, current_index = 0 } = req.body || {};
    const qId = toInt(question_id);
    const sel = String(selected_option || '').trim().toUpperCase();

    if (!sessionId || !qId || !['A', 'B', 'C', 'D'].includes(sel)) {
      return res.status(400).json({ error: 'Valid session ID, question ID, and option (A-D) are required.' });
    }

    // Combined 1-query lookup: session + unit/subject enabled & assignment + question + duplicate check
    const ctxRow = await db.get(
      `SELECT ps.id AS session_id, ps.subject_id, ps.unit_id, ps.total_questions,
              u.is_enabled AS unit_enabled, s.is_enabled AS subject_enabled,
              ${student.assign_all_subjects
                ? 'TRUE'
                : 'EXISTS (SELECT 1 FROM cuet_student_subjects ss WHERE ss.student_id = $2 AND ss.subject_id = s.id)'} AS is_assigned,
              q.id AS q_id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.correct_option, q.quick_note,
              (SELECT pa.id FROM cuet_practice_attempts pa WHERE pa.session_id = ps.id AND pa.question_id = $3 LIMIT 1) AS existing_attempt_id
       FROM cuet_practice_sessions ps
       JOIN cuet_units u ON u.id = ps.unit_id
       JOIN cuet_subjects s ON s.id = ps.subject_id
       LEFT JOIN cuet_questions q ON q.id = $3 AND q.unit_id = ps.unit_id
       WHERE ps.id = $1 AND ps.student_id = $2`,
      [sessionId, student.id, qId]
    );

    if (!ctxRow) return res.status(404).json({ error: 'Practice session not found.' });
    if (!ctxRow.is_assigned) return res.status(403).json({ error: 'You are not assigned to this subject.' });
    if (!ctxRow.subject_enabled) return res.status(403).json({ error: 'This subject is currently locked by the administrator.' });
    if (!ctxRow.unit_enabled) return res.status(403).json({ error: 'This unit is currently locked by the administrator.' });
    if (ctxRow.existing_attempt_id) {
      return res.status(409).json({ error: 'Answer is already submitted and locked for this question.' });
    }
    if (!ctxRow.q_id) return res.status(404).json({ error: 'Question not found in this unit.' });

    const isCorrect = sel === ctxRow.correct_option;
    const snapshot = {
      id: ctxRow.q_id,
      question_text: ctxRow.question_text,
      option_a: ctxRow.option_a,
      option_b: ctxRow.option_b,
      option_c: ctxRow.option_c,
      option_d: ctxRow.option_d,
      correct_option: ctxRow.correct_option,
      quick_note: ctxRow.quick_note || ''
    };

    const { updatedSession, masteredCount, activeQCount } = await db.transaction(async (client) => {
      await client.query(
        `INSERT INTO cuet_practice_attempts
         (session_id, student_id, subject_id, unit_id, question_id, question_snapshot, selected_option, is_correct)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
        [sessionId, student.id, ctxRow.subject_id, ctxRow.unit_id, qId, JSON.stringify(snapshot), sel, isCorrect]
      );

      if (isCorrect) {
        await client.query(
          `INSERT INTO cuet_unit_mastery (student_id, subject_id, unit_id, question_id)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (student_id, unit_id, question_id) DO NOTHING`,
          [student.id, ctxRow.subject_id, ctxRow.unit_id, qId]
        );
      }

      const countsRow = (await client.query(
        `SELECT COUNT(*)::int AS cnt,
                COUNT(*) FILTER (WHERE is_correct = TRUE)::int AS c_cnt,
                COUNT(*) FILTER (WHERE is_correct = FALSE)::int AS w_cnt,
                (SELECT COUNT(DISTINCT m.question_id)::int
                 FROM cuet_unit_mastery m JOIN cuet_questions q ON q.id = m.question_id AND q.is_active = TRUE
                 WHERE m.student_id = $2 AND m.unit_id = $3) AS mastered_cnt,
                (SELECT COUNT(*)::int FROM cuet_questions WHERE unit_id = $3 AND is_active = TRUE) AS active_q_cnt
         FROM cuet_practice_attempts WHERE session_id = $1`,
        [sessionId, student.id, ctxRow.unit_id]
      )).rows[0];

      const isSessDone = countsRow.cnt >= ctxRow.total_questions;
      const nextIdx = Math.max(0, Math.min(ctxRow.total_questions - 1, parseInt(current_index, 10) || 0));
      const nextStatus = isSessDone ? 'completed' : 'in_progress';
      const completedAt = isSessDone ? new Date() : null;

      const upd = (await client.query(
        `UPDATE cuet_practice_sessions
         SET correct_count = $1, wrong_count = $2, current_index = $3,
             status = $4, completed_at = $5,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $6
         RETURNING id, status, correct_count, wrong_count, current_index`,
        [countsRow.c_cnt, countsRow.w_cnt, nextIdx, nextStatus, completedAt, sessionId]
      )).rows[0];

      return {
        updatedSession: upd,
        masteredCount: countsRow.mastered_cnt || 0,
        activeQCount: countsRow.active_q_cnt || ctxRow.total_questions
      };
    });

    void logStudentActivity({
      studentId: student.id,
      studentName: student.full_name,
      username: student.username,
      activityType: 'mcq_practice_attempt',
      subjectId: ctxRow.subject_id,
      unitId: ctxRow.unit_id,
      details: { question_id: qId, is_correct: isCorrect }
    });

    const qNote = (ctxRow.quick_note || '').trim();
    return res.json({
      question_id: qId,
      selected_option: sel,
      is_correct: isCorrect,
      locked: true,
      correct_option: ctxRow.correct_option,
      quick_note: qNote,
      auto_show_quick_note: !isCorrect && Boolean(qNote),
      session: updatedSession,
      summary: {
        total_questions: activeQCount,
        mastered_questions: masteredCount,
        not_yet_mastered: Math.max(0, activeQCount - masteredCount),
        is_completed: activeQCount > 0 && masteredCount >= activeQCount
      }
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.patch('/practice/:sessionId/position', async (req, res) => {
  try {
    const student = req.cuetUser;
    const sessionId = toInt(req.params.sessionId);
    const { current_index, display_mode } = req.body || {};
    if (!sessionId) return res.status(400).json({ error: 'Invalid session ID.' });
    await db.run(
      `UPDATE cuet_practice_sessions
       SET current_index = COALESCE($1, current_index),
           display_mode = COALESCE($2, display_mode),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $3 AND student_id = $4`,
      [
        Number.isInteger(current_index) ? Math.max(0, current_index) : null,
        display_mode === 'all' || display_mode === 'one' ? display_mode : null,
        sessionId,
        student.id
      ]
    );
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 4. STUDENT NOTES EXPERIENCE (In-App Viewer, Download & Tracking)
// =========================================================================
router.get('/notes', async (req, res) => {
  try {
    const student = req.cuetUser;
    const subjectId = toInt(req.query.subject_id);
    const unitId = toInt(req.query.unit_id);

    const params = [student.id, student.assign_all_subjects];
    let extra = '';
    if (subjectId) { params.push(subjectId); extra += ` AND n.subject_id = $${params.length}`; }
    if (unitId) { params.push(unitId); extra += ` AND n.unit_id = $${params.length}`; }

    const notes = await db.all(
      `SELECT n.id, n.subject_id, n.unit_id, n.title, n.note_type, n.pdf_filename, n.file_size,
              n.created_at, n.updated_at,
              s.name AS subject_name, u.name AS unit_name, u.unit_number,
              COALESCE(t.view_count, 0)::int AS view_count,
              COALESCE(t.download_count, 0)::int AS download_count,
              t.last_viewed_at
       FROM cuet_notes n
       JOIN cuet_subjects s ON s.id = n.subject_id
       JOIN cuet_units u ON u.id = n.unit_id
       LEFT JOIN cuet_note_tracking t ON t.note_id = n.id AND t.student_id = $1
       WHERE s.is_enabled = TRUE
         AND u.is_enabled = TRUE
         AND ($2::boolean = TRUE OR EXISTS (
           SELECT 1 FROM cuet_student_subjects ss WHERE ss.student_id = $1 AND ss.subject_id = s.id
         ))
         ${extra}
       ORDER BY s.sort_order ASC, u.sort_order ASC, n.updated_at DESC`,
      params
    );
    return res.json({ notes });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/notes/:id', async (req, res) => {
  try {
    const student = req.cuetUser;
    const noteId = toInt(req.params.id);
    if (!noteId) return res.status(400).json({ error: 'Invalid note ID.' });

    const note = await db.get(
      `SELECT n.id, n.subject_id, n.unit_id, n.title, n.note_type, n.content_html,
              n.pdf_filename, n.file_size, n.created_at, n.updated_at,
              s.name AS subject_name, u.name AS unit_name, u.unit_number
       FROM cuet_notes n
       JOIN cuet_subjects s ON s.id = n.subject_id
       JOIN cuet_units u ON u.id = n.unit_id
       WHERE n.id = $1`,
      [noteId]
    );
    if (!note) return res.status(404).json({ error: 'Note not found.' });

    const access = await assertStudentUnitAccess(student, note.unit_id, true);
    if (!access.allowed) return res.status(access.status).json({ error: access.error });

    await db.run(
      `INSERT INTO cuet_note_tracking (student_id, note_id, view_count, last_viewed_at)
       VALUES ($1, $2, 1, CURRENT_TIMESTAMP)
       ON CONFLICT (student_id, note_id)
       DO UPDATE SET view_count = cuet_note_tracking.view_count + 1, last_viewed_at = CURRENT_TIMESTAMP`,
      [student.id, noteId]
    );
    await logStudentActivity({
      studentId: student.id,
      studentName: student.full_name,
      username: student.username,
      activityType: 'notes_viewed',
      subjectId: note.subject_id,
      unitId: note.unit_id,
      details: { note_id: noteId, title: note.title, note_type: note.note_type }
    });

    return res.json({ note });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/notes/:id/pdf', async (req, res) => {
  try {
    const student = req.cuetUser;
    const noteId = toInt(req.params.id);
    const isDownload = req.query.download === '1';
    if (!noteId) return res.status(400).json({ error: 'Invalid note ID.' });

    const note = await db.get(`SELECT * FROM cuet_notes WHERE id = $1`, [noteId]);
    if (!note || note.note_type !== 'pdf' || !note.pdf_data_base64) {
      return res.status(404).json({ error: 'PDF note not found.' });
    }
    const access = await assertStudentUnitAccess(student, note.unit_id, true);
    if (!access.allowed) return res.status(access.status).json({ error: access.error });

    if (isDownload) {
      await db.run(
        `INSERT INTO cuet_note_tracking (student_id, note_id, download_count, last_downloaded_at)
         VALUES ($1, $2, 1, CURRENT_TIMESTAMP)
         ON CONFLICT (student_id, note_id)
         DO UPDATE SET download_count = cuet_note_tracking.download_count + 1, last_downloaded_at = CURRENT_TIMESTAMP`,
        [student.id, noteId]
      );
      await logStudentActivity({
        studentId: student.id,
        studentName: student.full_name,
        username: student.username,
        activityType: 'notes_downloaded',
        subjectId: note.subject_id,
        unitId: note.unit_id,
        details: { note_id: noteId, title: note.title }
      });
    }

    const cleanB64 = note.pdf_data_base64.replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(cleanB64, 'base64');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `${isDownload ? 'attachment' : 'inline'}; filename="${(note.pdf_filename || 'cuet-note.pdf').replace(/"/g, '')}"`
    );
    return res.send(buf);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/notes/:id/download-track', async (req, res) => {
  try {
    const student = req.cuetUser;
    const noteId = toInt(req.params.id);
    if (!noteId) return res.status(400).json({ error: 'Invalid note ID.' });
    const note = await db.get(`SELECT id, subject_id, unit_id, title FROM cuet_notes WHERE id = $1`, [noteId]);
    if (!note) return res.status(404).json({ error: 'Note not found.' });
    const access = await assertStudentUnitAccess(student, note.unit_id, true);
    if (!access.allowed) return res.status(access.status).json({ error: access.error });

    await db.run(
      `INSERT INTO cuet_note_tracking (student_id, note_id, download_count, last_downloaded_at)
       VALUES ($1, $2, 1, CURRENT_TIMESTAMP)
       ON CONFLICT (student_id, note_id)
       DO UPDATE SET download_count = cuet_note_tracking.download_count + 1, last_downloaded_at = CURRENT_TIMESTAMP`,
      [student.id, noteId]
    );
    await logStudentActivity({
      studentId: student.id,
      studentName: student.full_name,
      username: student.username,
      activityType: 'notes_downloaded',
      subjectId: note.subject_id,
      unitId: note.unit_id,
      details: { note_id: noteId, title: note.title }
    });
    return res.json({ tracked: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 5. MOCK TEST SYSTEM (Random Questions & Options, Timed/Unlimited, Immediate Review)
// =========================================================================
router.get('/mock-tests', async (req, res) => {
  try {
    const student = req.cuetUser;
    const [tests, recentAttempts] = await Promise.all([
      db.all(
        `SELECT mt.*, s.name AS subject_name,
                (SELECT COUNT(*)::int
                 FROM cuet_questions q
                 JOIN cuet_units u ON u.id = q.unit_id
                 WHERE q.subject_id = mt.subject_id AND q.is_active = TRUE AND u.is_enabled = TRUE) AS available_questions,
                (SELECT COUNT(*)::int
                 FROM cuet_mock_test_attempts a
                 WHERE a.mock_test_id = mt.id AND a.student_id = $1 AND a.status = 'completed') AS my_attempts
         FROM cuet_mock_tests mt
         JOIN cuet_subjects s ON s.id = mt.subject_id
         WHERE mt.is_available = TRUE
           AND s.is_enabled = TRUE
           AND ($2::boolean = TRUE OR EXISTS (
             SELECT 1 FROM cuet_student_subjects ss WHERE ss.student_id = $1 AND ss.subject_id = s.id
           ))
         ORDER BY s.sort_order ASC, mt.id DESC`,
        [student.id, student.assign_all_subjects]
      ),
      db.all(
        `SELECT mta.id, mta.mock_test_id, mta.test_name, mta.subject_id, s.name AS subject_name,
                mta.status, mta.total_questions, mta.correct_count, mta.wrong_count, mta.unanswered_count,
                mta.marks_per_correct, mta.negative_marks_per_wrong,
                mta.positive_marks_earned, mta.negative_marks_deducted,
                mta.total_possible_marks, mta.score, mta.accuracy, mta.timed_out,
                mta.started_at, mta.submitted_at
         FROM cuet_mock_test_attempts mta
         LEFT JOIN cuet_subjects s ON s.id = mta.subject_id
         WHERE mta.student_id = $1
         ORDER BY mta.started_at DESC
         LIMIT 25`,
        [student.id]
      )
    ]);

    return res.json({ mockTests: tests, attempts: recentAttempts });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/mock-tests/:id/instructions', async (req, res) => {
  try {
    const student = req.cuetUser;
    const testId = toInt(req.params.id);
    if (!testId) return res.status(400).json({ error: 'Invalid mock test ID.' });

    const test = await db.get(
      `SELECT mt.*, s.name AS subject_name
       FROM cuet_mock_tests mt
       JOIN cuet_subjects s ON s.id = mt.subject_id
       WHERE mt.id = $1`,
      [testId]
    );
    if (!test || !test.is_available) {
      return res.status(404).json({ error: 'Mock test is not available.' });
    }
    const access = await assertStudentSubjectAccess(student, test.subject_id, true);
    if (!access.allowed) return res.status(access.status).json({ error: access.error });

    const availRow = await db.get(
      `SELECT COUNT(*)::int AS cnt
       FROM cuet_questions q
       JOIN cuet_units u ON u.id = q.unit_id
       WHERE q.subject_id = $1 AND q.is_active = TRUE AND u.is_enabled = TRUE`,
      [test.subject_id]
    );
    const availableCount = availRow?.cnt || 0;
    const actualCount = Math.min(test.question_count, availableCount);
    const posMarks = Number(test.marks_per_correct || 1);
    const negMarks = Number(test.negative_marks_per_wrong || 0);

    return res.json({
      mockTest: {
        ...test,
        marks_per_correct: posMarks,
        negative_marks_per_wrong: negMarks,
        available_questions: availableCount,
        actual_question_count: actualCount,
        total_marks: round2(actualCount * posMarks)
      }
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/mock-tests/:id/start', async (req, res) => {
  try {
    const student = req.cuetUser;
    const testId = toInt(req.params.id);
    if (!testId) return res.status(400).json({ error: 'Invalid mock test ID.' });

    const test = await db.get(`SELECT * FROM cuet_mock_tests WHERE id = $1`, [testId]);
    if (!test || !test.is_available) {
      return res.status(404).json({ error: 'Mock test is not available.' });
    }
    const [access, poolQuestions] = await Promise.all([
      assertStudentSubjectAccess(student, test.subject_id, true),
      db.all(
        `SELECT q.id, q.unit_id, u.name AS unit_name, q.question_text,
                q.option_a, q.option_b, q.option_c, q.option_d, q.correct_option, q.quick_note
         FROM cuet_questions q
         JOIN cuet_units u ON u.id = q.unit_id
         WHERE q.subject_id = $1 AND q.is_active = TRUE AND u.is_enabled = TRUE
         ORDER BY u.sort_order ASC, q.id ASC`,
        [test.subject_id]
      )
    ]);
    if (!access.allowed) return res.status(access.status).json({ error: access.error });

    if (!poolQuestions.length) {
      return res.status(400).json({ error: 'No active questions are available in unlocked units for this subject.' });
    }

    const chosen = (test.randomize_questions ? shuffleArray(poolQuestions) : poolQuestions).slice(
      0,
      test.question_count
    );

    const payloadQuestions = chosen.map((q) => {
      const origEntries = [
        { origKey: 'A', text: q.option_a },
        { origKey: 'B', text: q.option_b },
        { origKey: 'C', text: q.option_c },
        { origKey: 'D', text: q.option_d }
      ];
      const orderedEntries = test.randomize_options ? shuffleArray(origEntries) : origEntries;
      const letters = ['A', 'B', 'C', 'D'];
      let remappedCorrect = q.correct_option;
      const optionsObj = {};
      orderedEntries.forEach((entry, idx) => {
        const slot = letters[idx];
        optionsObj[slot] = entry.text;
        if (entry.origKey === q.correct_option) {
          remappedCorrect = slot;
        }
      });

      return {
        id: q.id,
        unit_id: q.unit_id,
        unit_name: q.unit_name,
        question_text: q.question_text,
        option_a: optionsObj.A,
        option_b: optionsObj.B,
        option_c: optionsObj.C,
        option_d: optionsObj.D,
        correct_option: remappedCorrect,
        quick_note: q.quick_note || ''
      };
    });

    const posMarks = Number(test.marks_per_correct || 1);
    const negMarks = Number(test.negative_marks_per_wrong || 0);
    const totalPossible = round2(payloadQuestions.length * posMarks);

    const attempt = await db.get(
      `INSERT INTO cuet_mock_test_attempts
       (mock_test_id, student_id, subject_id, test_name, status, is_timed, time_limit_minutes, auto_submit_on_timeout, questions_payload, answers_map, total_questions, marks_per_correct, negative_marks_per_wrong, total_possible_marks)
       VALUES ($1, $2, $3, $4, 'in_progress', $5, $6, $7, $8::jsonb, '{}'::jsonb, $9, $10, $11, $12)
       RETURNING id, mock_test_id, subject_id, test_name, status, is_timed, time_limit_minutes, auto_submit_on_timeout, total_questions, marks_per_correct, negative_marks_per_wrong, total_possible_marks, started_at`,
      [
        test.id,
        student.id,
        test.subject_id,
        test.name,
        test.is_timed,
        test.time_limit_minutes,
        test.auto_submit_on_timeout,
        JSON.stringify(payloadQuestions),
        payloadQuestions.length,
        posMarks,
        negMarks,
        totalPossible
      ]
    );

    void logStudentActivity({
      studentId: student.id,
      studentName: student.full_name,
      username: student.username,
      activityType: 'mock_test_started',
      subjectId: test.subject_id,
      details: { mock_test_id: test.id, attempt_id: attempt.id, total_questions: payloadQuestions.length }
    });

    // Strip answers & quick notes before sending to test runner
    const clientQuestions = payloadQuestions.map((q) => ({
      id: q.id,
      unit_name: q.unit_name,
      question_text: q.question_text,
      option_a: q.option_a,
      option_b: q.option_b,
      option_c: q.option_c,
      option_d: q.option_d
    }));

    return res.json({
      attempt,
      subject_name: access.subject.name,
      questions: clientQuestions
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/mock-tests/attempts/:attemptId/answer', async (req, res) => {
  try {
    const student = req.cuetUser;
    const attemptId = toInt(req.params.attemptId);
    const { question_id, selected_option } = req.body || {};
    const qId = String(question_id || '');
    const sel = selected_option ? String(selected_option).trim().toUpperCase() : null;

    if (!attemptId || !qId || (sel !== null && !['A', 'B', 'C', 'D'].includes(sel))) {
      return res.status(400).json({ error: 'Valid attempt ID, question ID, and option (or null to clear) required.' });
    }

    // Slim metadata lookup (never select heavy questions_payload JSONB on answer ticks)
    const attempt = await db.get(
      `SELECT id, status, is_timed, time_limit_minutes, started_at
       FROM cuet_mock_test_attempts WHERE id = $1 AND student_id = $2`,
      [attemptId, student.id]
    );
    if (!attempt) return res.status(404).json({ error: 'Mock test attempt not found.' });
    if (attempt.status !== 'in_progress') {
      return res.status(409).json({ error: 'This mock test has already been submitted.' });
    }

    if (attempt.is_timed && attempt.time_limit_minutes > 0) {
      const deadlineMs = new Date(attempt.started_at).getTime() + attempt.time_limit_minutes * 60000 + 5000;
      if (Date.now() > deadlineMs) {
        return res.status(409).json({
          error: 'Time limit has expired. Additional answer changes are locked. Please submit the test.',
          timed_out: true
        });
      }
    }

    // Atomic JSONB patch eliminates read-modify-write lost-update races on rapid clicks
    if (sel === null) {
      await db.run(
        `UPDATE cuet_mock_test_attempts SET answers_map = COALESCE(answers_map, '{}'::jsonb) - $1::text WHERE id = $2`,
        [qId, attemptId]
      );
    } else {
      await db.run(
        `UPDATE cuet_mock_test_attempts SET answers_map = COALESCE(answers_map, '{}'::jsonb) || jsonb_build_object($1::text, $2::text) WHERE id = $3`,
        [qId, sel, attemptId]
      );
    }
    return res.json({ saved: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// High-speed batched answer sync for Mock Tests (saves multiple clicks in 1 atomic DB update)
router.post('/mock-tests/attempts/:attemptId/answers', async (req, res) => {
  try {
    const student = req.cuetUser;
    const attemptId = toInt(req.params.attemptId);
    const { set = {}, clear = [] } = req.body || {};
    if (!attemptId) return res.status(400).json({ error: 'Valid attempt ID is required.' });

    const attempt = await db.get(
      `SELECT id, status, is_timed, time_limit_minutes, started_at
       FROM cuet_mock_test_attempts WHERE id = $1 AND student_id = $2`,
      [attemptId, student.id]
    );
    if (!attempt) return res.status(404).json({ error: 'Mock test attempt not found.' });
    if (attempt.status !== 'in_progress') {
      return res.status(409).json({ error: 'This mock test has already been submitted.' });
    }

    if (attempt.is_timed && attempt.time_limit_minutes > 0) {
      const deadlineMs = new Date(attempt.started_at).getTime() + attempt.time_limit_minutes * 60000 + 5000;
      if (Date.now() > deadlineMs) {
        return res.status(409).json({
          error: 'Time limit has expired. Additional answer changes are locked. Please submit the test.',
          timed_out: true
        });
      }
    }

    const cleanSet = {};
    if (set && typeof set === 'object') {
      for (const [k, v] of Object.entries(set)) {
        const opt = v ? String(v).trim().toUpperCase() : '';
        if (k && ['A', 'B', 'C', 'D'].includes(opt)) {
          cleanSet[String(k)] = opt;
        }
      }
    }
    const cleanClear = Array.isArray(clear)
      ? clear.map((k) => String(k)).filter(Boolean)
      : [];

    if (Object.keys(cleanSet).length > 0 || cleanClear.length > 0) {
      await db.run(
        `UPDATE cuet_mock_test_attempts
         SET answers_map = (COALESCE(answers_map, '{}'::jsonb) - $1::text[]) || $2::jsonb
         WHERE id = $3`,
        [cleanClear, JSON.stringify(cleanSet), attemptId]
      );
    }

    return res.json({ saved: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

function buildAttemptReviewPayload(attempt) {
  const qs = Array.isArray(attempt.questions_payload) ? attempt.questions_payload : [];
  const ansMap = attempt.answers_map || {};
  const posMarks = Number(attempt.marks_per_correct != null ? attempt.marks_per_correct : 1);
  const negMarks = Number(attempt.negative_marks_per_wrong != null ? attempt.negative_marks_per_wrong : 0);

  const review = qs.map((q, idx) => {
    const studentAns = ansMap[String(q.id)] || null;
    const isCorrect = studentAns !== null && studentAns === q.correct_option;
    const qStatus = studentAns === null ? 'unanswered' : (isCorrect ? 'correct' : 'wrong');
    const marksAwarded = qStatus === 'correct'
      ? posMarks
      : qStatus === 'wrong'
        ? round2(-negMarks)
        : 0;
    return {
      index: idx + 1,
      id: q.id,
      unit_name: q.unit_name,
      question_text: q.question_text,
      option_a: q.option_a,
      option_b: q.option_b,
      option_c: q.option_c,
      option_d: q.option_d,
      student_answer: studentAns,
      correct_option: q.correct_option,
      is_correct: isCorrect,
      status: qStatus,
      marks_awarded: marksAwarded,
      quick_note: q.quick_note || ''
    };
  });

  const correctCount = Number(attempt.correct_count || 0);
  const wrongCount = Number(attempt.wrong_count || 0);
  const posEarned = attempt.positive_marks_earned != null && Number(attempt.total_possible_marks || 0) > 0
    ? Number(attempt.positive_marks_earned)
    : round2(correctCount * posMarks);
  const negDeducted = attempt.negative_marks_deducted != null && Number(attempt.total_possible_marks || 0) > 0
    ? Number(attempt.negative_marks_deducted)
    : round2(wrongCount * negMarks);
  const totalPossible = Number(attempt.total_possible_marks || 0) > 0
    ? Number(attempt.total_possible_marks)
    : round2(Number(attempt.total_questions || 0) * posMarks);

  return {
    attempt: {
      id: attempt.id,
      mock_test_id: attempt.mock_test_id,
      subject_id: attempt.subject_id,
      test_name: attempt.test_name,
      status: attempt.status,
      total_questions: attempt.total_questions,
      correct_count: correctCount,
      wrong_count: wrongCount,
      unanswered_count: attempt.unanswered_count,
      marks_per_correct: posMarks,
      negative_marks_per_wrong: negMarks,
      positive_marks_earned: posEarned,
      negative_marks_deducted: negDeducted,
      total_possible_marks: totalPossible,
      score: Number(attempt.score != null ? attempt.score : round2(posEarned - negDeducted)),
      accuracy: Number(attempt.accuracy || 0),
      timed_out: attempt.timed_out,
      started_at: attempt.started_at,
      submitted_at: attempt.submitted_at
    },
    review
  };
}

router.post('/mock-tests/attempts/:attemptId/submit', async (req, res) => {
  try {
    const student = req.cuetUser;
    const attemptId = toInt(req.params.attemptId);
    const { answers_map = null, timed_out = false } = req.body || {};
    if (!attemptId) return res.status(400).json({ error: 'Invalid attempt ID.' });

    const completedAttempt = await db.transaction(async (client) => {
      const row = (await client.query(
        `SELECT * FROM cuet_mock_test_attempts WHERE id = $1 AND student_id = $2 FOR UPDATE`,
        [attemptId, student.id]
      )).rows[0];

      if (!row) return null;
      if (row.status === 'completed') return row;

      // Use client's authoritative answers_map if within timeout (honors cleared choices too)
      let finalAnswers = { ...(row.answers_map || {}) };
      const deadlineMs = row.is_timed && row.time_limit_minutes > 0
        ? new Date(row.started_at).getTime() + row.time_limit_minutes * 60000 + 8000
        : Infinity;

      if (answers_map && typeof answers_map === 'object' && Date.now() <= deadlineMs) {
        finalAnswers = {};
        for (const [k, v] of Object.entries(answers_map)) {
          if (v && ['A', 'B', 'C', 'D'].includes(String(v).toUpperCase())) {
            finalAnswers[String(k)] = String(v).toUpperCase();
          }
        }
      }

      const qs = Array.isArray(row.questions_payload) ? row.questions_payload : [];
      let correctCount = 0;
      let wrongCount = 0;
      let unansweredCount = 0;

      for (const q of qs) {
        const picked = finalAnswers[String(q.id)] || null;
        if (!picked) unansweredCount++;
        else if (picked === q.correct_option) correctCount++;
        else wrongCount++;
      }

      const totalQ = qs.length;
      const posMarks = Number(row.marks_per_correct != null ? row.marks_per_correct : 1);
      const negMarks = Number(row.negative_marks_per_wrong != null ? row.negative_marks_per_wrong : 0);
      const posEarned = round2(correctCount * posMarks);
      const negDeducted = round2(wrongCount * negMarks);
      const totalPossible = round2(totalQ * posMarks);
      const score = round2(posEarned - negDeducted);
      const accuracy = totalQ > 0 ? Number(((correctCount / totalQ) * 100).toFixed(2)) : 0;
      const isTimedOut = Boolean(timed_out) || (Date.now() > deadlineMs);

      return (await client.query(
        `UPDATE cuet_mock_test_attempts
         SET status = 'completed',
             answers_map = $1::jsonb,
             correct_count = $2,
             wrong_count = $3,
             unanswered_count = $4,
             positive_marks_earned = $5,
             negative_marks_deducted = $6,
             total_possible_marks = $7,
             score = $8,
             accuracy = $9,
             timed_out = $10,
             submitted_at = CURRENT_TIMESTAMP
         WHERE id = $11
         RETURNING *`,
        [JSON.stringify(finalAnswers), correctCount, wrongCount, unansweredCount, posEarned, negDeducted, totalPossible, score, accuracy, isTimedOut, attemptId]
      )).rows[0];
    });

    if (!completedAttempt) return res.status(404).json({ error: 'Mock test attempt not found.' });

    void logStudentActivity({
      studentId: student.id,
      studentName: student.full_name,
      username: student.username,
      activityType: 'mock_test_attempt',
      subjectId: completedAttempt.subject_id,
      details: {
        mock_test_id: completedAttempt.mock_test_id,
        attempt_id: completedAttempt.id,
        score: completedAttempt.score,
        total_questions: completedAttempt.total_questions,
        accuracy: completedAttempt.accuracy
      }
    });

    return res.json(buildAttemptReviewPayload(completedAttempt));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/mock-tests/attempts/:attemptId/review', async (req, res) => {
  try {
    const student = req.cuetUser;
    const attemptId = toInt(req.params.attemptId);
    if (!attemptId) return res.status(400).json({ error: 'Invalid attempt ID.' });

    const attempt = await db.get(
      `SELECT * FROM cuet_mock_test_attempts WHERE id = $1 AND student_id = $2`,
      [attemptId, student.id]
    );
    if (!attempt) return res.status(404).json({ error: 'Attempt not found.' });
    if (attempt.status !== 'completed') {
      return res.status(400).json({ error: 'This mock test attempt is not yet submitted.' });
    }
    return res.json(buildAttemptReviewPayload(attempt));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 6. MY PROGRESS REPORT
// =========================================================================
router.get('/progress-report', async (req, res) => {
  try {
    const student = req.cuetUser;
    const [subjects, units, practiceHistory, mockHistory, activityHistory, totals] = await Promise.all([
      db.all(
        `SELECT s.id, s.name, s.is_enabled, s.sort_order
         FROM cuet_subjects s
         WHERE ($2::boolean = TRUE OR EXISTS (
           SELECT 1 FROM cuet_student_subjects ss WHERE ss.student_id = $1 AND ss.subject_id = s.id
         ))
         ORDER BY s.sort_order ASC, s.id ASC`,
        [student.id, student.assign_all_subjects]
      ),
      db.all(
        `SELECT u.id, u.subject_id, s.name AS subject_name, u.unit_number, u.name AS unit_name, u.is_enabled,
                COALESCE(qagg.total_questions, 0)::int AS total_questions,
                COALESCE(magg.mastered_questions, 0)::int AS mastered_questions,
                COALESCE(pa.attempts, 0)::int AS attempts,
                COALESCE(pa.correct_attempts, 0)::int AS correct_attempts
         FROM cuet_units u
         JOIN cuet_subjects s ON s.id = u.subject_id
         LEFT JOIN (
           SELECT unit_id, COUNT(*)::int AS total_questions
           FROM cuet_questions WHERE is_active = TRUE GROUP BY unit_id
         ) qagg ON qagg.unit_id = u.id
         LEFT JOIN (
           SELECT m.unit_id, COUNT(DISTINCT m.question_id)::int AS mastered_questions
           FROM cuet_unit_mastery m
           JOIN cuet_questions q ON q.id = m.question_id AND q.is_active = TRUE
           WHERE m.student_id = $1
           GROUP BY m.unit_id
         ) magg ON magg.unit_id = u.id
         LEFT JOIN (
           SELECT unit_id,
                  COUNT(*)::int AS attempts,
                  COUNT(*) FILTER (WHERE is_correct = TRUE)::int AS correct_attempts
           FROM cuet_practice_attempts WHERE student_id = $1 GROUP BY unit_id
         ) pa ON pa.unit_id = u.id
         WHERE ($2::boolean = TRUE OR EXISTS (
           SELECT 1 FROM cuet_student_subjects ss WHERE ss.student_id = $1 AND ss.subject_id = s.id
         ))
         ORDER BY s.sort_order ASC, u.sort_order ASC, u.unit_number ASC`,
        [student.id, student.assign_all_subjects]
      ),
      db.all(
        `SELECT ps.id, ps.subject_id, ps.unit_id, s.name AS subject_name, u.name AS unit_name,
                ps.total_questions, ps.correct_count, ps.wrong_count, ps.status, ps.started_at, ps.completed_at
         FROM cuet_practice_sessions ps
         LEFT JOIN cuet_subjects s ON s.id = ps.subject_id
         LEFT JOIN cuet_units u ON u.id = ps.unit_id
         WHERE ps.student_id = $1
         ORDER BY ps.started_at DESC
         LIMIT 60`,
        [student.id]
      ),
      db.all(
        `SELECT mta.id, mta.mock_test_id, mta.test_name, s.name AS subject_name,
                mta.total_questions, mta.correct_count, mta.wrong_count, mta.unanswered_count,
                mta.marks_per_correct, mta.negative_marks_per_wrong,
                mta.positive_marks_earned, mta.negative_marks_deducted,
                mta.total_possible_marks, mta.score, mta.accuracy, mta.timed_out,
                mta.started_at, mta.submitted_at
         FROM cuet_mock_test_attempts mta
         LEFT JOIN cuet_subjects s ON s.id = mta.subject_id
         WHERE mta.student_id = $1 AND mta.status = 'completed'
         ORDER BY mta.submitted_at DESC NULLS LAST
         LIMIT 60`,
        [student.id]
      ),
      db.all(
        `SELECT l.*, s.name AS subject_name, u.name AS unit_name
         FROM cuet_student_activity_logs l
         LEFT JOIN cuet_subjects s ON s.id = l.subject_id
         LEFT JOIN cuet_units u ON u.id = l.unit_id
         WHERE l.student_id = $1
         ORDER BY l.created_at DESC
         LIMIT 80`,
        [student.id]
      ),
      db.get(
        `SELECT
           (SELECT COUNT(*)::int FROM cuet_practice_attempts WHERE student_id = $1) AS total_mcq_attempts,
           (SELECT COUNT(*)::int FROM cuet_practice_attempts WHERE student_id = $1 AND is_correct = TRUE) AS correct_mcq_attempts,
           (SELECT COUNT(*)::int FROM cuet_practice_attempts WHERE student_id = $1 AND is_correct = FALSE) AS wrong_mcq_attempts,
           (SELECT COUNT(*)::int FROM cuet_unit_mastery WHERE student_id = $1) AS mastered_questions`,
        [student.id]
      )
    ]);

    const totAttempts = totals?.total_mcq_attempts || 0;
    const totCorrect = totals?.correct_mcq_attempts || 0;

    return res.json({
      totals: {
        ...totals,
        accuracy_percentage: totAttempts > 0 ? Number(((totCorrect / totAttempts) * 100).toFixed(1)) : 0
      },
      subjects,
      units: units.map((u) => ({
        ...u,
        is_completed: u.total_questions > 0 && u.mastered_questions >= u.total_questions,
        progress_percentage: u.total_questions > 0 ? Math.min(100, Math.round((u.mastered_questions / u.total_questions) * 100)) : 0
      })),
      practiceHistory,
      mockHistory,
      activityHistory
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 7. IN-APP NOTIFICATIONS
// =========================================================================
router.get('/notifications', async (req, res) => {
  try {
    const student = req.cuetUser;
    await ensureDailyRemindersForStudent(student.id, student.assign_all_subjects);
    const notifications = await db.all(
      `SELECT id, type, title, message, link_target, is_read, read_at, created_at
       FROM cuet_notifications
       WHERE student_id = $1
       ORDER BY created_at DESC
       LIMIT 60`,
      [student.id]
    );
    const unreadRow = await db.get(
      `SELECT COUNT(*)::int AS unread FROM cuet_notifications WHERE student_id = $1 AND is_read = FALSE`,
      [student.id]
    );
    return res.json({ notifications, unreadCount: unreadRow?.unread || 0 });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.patch('/notifications/:id/read', async (req, res) => {
  try {
    const student = req.cuetUser;
    const id = toInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid notification ID.' });
    await db.run(
      `UPDATE cuet_notifications SET is_read = TRUE, read_at = CURRENT_TIMESTAMP WHERE id = $1 AND student_id = $2`,
      [id, student.id]
    );
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.patch('/notifications/read-all', async (req, res) => {
  try {
    const student = req.cuetUser;
    await db.run(
      `UPDATE cuet_notifications SET is_read = TRUE, read_at = CURRENT_TIMESTAMP WHERE student_id = $1 AND is_read = FALSE`,
      [student.id]
    );
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;
