/**
 * CUET Learning Platform — Database Schema Migration & Initial Subject Seeding
 * Completely isolated from the 4 existing systems using `cuet_*` tables.
 */
const db = require('../db');

let schemaReadyPromise = null;

async function applyCuetMigrations() {
  const ddlStatements = [
    // 1. CUET Users (CUET Admins & CUET Students; Main App Admins use SSO from `users`)
    `CREATE TABLE IF NOT EXISTS cuet_users (
      id SERIAL PRIMARY KEY,
      username VARCHAR(120) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      full_name VARCHAR(255) NOT NULL,
      role VARCHAR(30) CHECK (role IN ('cuet_admin', 'cuet_student')) NOT NULL DEFAULT 'cuet_student',
      student_id_number VARCHAR(100),
      phone VARCHAR(50),
      email VARCHAR(255),
      status VARCHAR(20) CHECK (status IN ('active', 'inactive')) NOT NULL DEFAULT 'active',
      assign_all_subjects BOOLEAN DEFAULT FALSE,
      last_visited_subject_id INTEGER,
      last_visited_unit_id INTEGER,
      last_active_at TIMESTAMPTZ,
      created_by_id VARCHAR(100),
      created_by_name VARCHAR(255),
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );`,

    // 2. CUET Subjects
    `CREATE TABLE IF NOT EXISTS cuet_subjects (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      slug VARCHAR(120) UNIQUE NOT NULL,
      description TEXT DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 1,
      is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );`,

    // 3. Student Assigned Subjects
    `CREATE TABLE IF NOT EXISTS cuet_student_subjects (
      id SERIAL PRIMARY KEY,
      student_id INTEGER NOT NULL REFERENCES cuet_users(id) ON DELETE CASCADE,
      subject_id INTEGER NOT NULL REFERENCES cuet_subjects(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_cuet_student_subject UNIQUE (student_id, subject_id)
    );`,

    // 4. CUET Units (Hierarchy: Subject -> Units -> MCQs / Notes)
    `CREATE TABLE IF NOT EXISTS cuet_units (
      id SERIAL PRIMARY KEY,
      subject_id INTEGER NOT NULL REFERENCES cuet_subjects(id) ON DELETE CASCADE,
      unit_number INTEGER NOT NULL DEFAULT 1,
      name VARCHAR(255) NOT NULL,
      description TEXT DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 1,
      is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );`,

    // 5. CUET Text-Only MCQs (4 Options + Optional Quick Note)
    `CREATE TABLE IF NOT EXISTS cuet_questions (
      id SERIAL PRIMARY KEY,
      subject_id INTEGER NOT NULL REFERENCES cuet_subjects(id) ON DELETE CASCADE,
      unit_id INTEGER NOT NULL REFERENCES cuet_units(id) ON DELETE CASCADE,
      question_text TEXT NOT NULL,
      normalized_text TEXT NOT NULL,
      option_a TEXT NOT NULL,
      option_b TEXT NOT NULL,
      option_c TEXT NOT NULL,
      option_d TEXT NOT NULL,
      correct_option CHAR(1) CHECK (correct_option IN ('A', 'B', 'C', 'D')) NOT NULL,
      quick_note TEXT DEFAULT '',
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );`,

    // 6. CUET Notes (PDF or Rich/Formatted Text)
    `CREATE TABLE IF NOT EXISTS cuet_notes (
      id SERIAL PRIMARY KEY,
      subject_id INTEGER NOT NULL REFERENCES cuet_subjects(id) ON DELETE CASCADE,
      unit_id INTEGER NOT NULL REFERENCES cuet_units(id) ON DELETE CASCADE,
      title VARCHAR(255) NOT NULL,
      note_type VARCHAR(20) CHECK (note_type IN ('pdf', 'text')) NOT NULL,
      content_html TEXT DEFAULT '',
      pdf_filename VARCHAR(255),
      pdf_data_base64 TEXT,
      file_size INTEGER DEFAULT 0,
      created_by_name VARCHAR(255),
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );`,

    // 7. Notes View & Download Tracking
    `CREATE TABLE IF NOT EXISTS cuet_note_tracking (
      id SERIAL PRIMARY KEY,
      student_id INTEGER NOT NULL REFERENCES cuet_users(id) ON DELETE CASCADE,
      note_id INTEGER NOT NULL REFERENCES cuet_notes(id) ON DELETE CASCADE,
      view_count INTEGER NOT NULL DEFAULT 0,
      download_count INTEGER NOT NULL DEFAULT 0,
      last_viewed_at TIMESTAMPTZ,
      last_downloaded_at TIMESTAMPTZ,
      CONSTRAINT uq_cuet_note_tracking UNIQUE (student_id, note_id)
    );`,

    // 8. Unit MCQ Practice Sessions (Resume + New Session support)
    `CREATE TABLE IF NOT EXISTS cuet_practice_sessions (
      id SERIAL PRIMARY KEY,
      student_id INTEGER NOT NULL REFERENCES cuet_users(id) ON DELETE CASCADE,
      subject_id INTEGER NOT NULL REFERENCES cuet_subjects(id) ON DELETE CASCADE,
      unit_id INTEGER NOT NULL REFERENCES cuet_units(id) ON DELETE CASCADE,
      question_ids_order JSONB NOT NULL DEFAULT '[]'::jsonb,
      current_index INTEGER NOT NULL DEFAULT 0,
      display_mode VARCHAR(20) NOT NULL DEFAULT 'one',
      status VARCHAR(20) CHECK (status IN ('in_progress', 'completed')) NOT NULL DEFAULT 'in_progress',
      total_questions INTEGER NOT NULL DEFAULT 0,
      correct_count INTEGER NOT NULL DEFAULT 0,
      wrong_count INTEGER NOT NULL DEFAULT 0,
      started_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      completed_at TIMESTAMPTZ
    );`,

    // 9. Unit Practice Answers (Instant Submit & Locked + Question Snapshot)
    `CREATE TABLE IF NOT EXISTS cuet_practice_attempts (
      id SERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES cuet_practice_sessions(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES cuet_users(id) ON DELETE CASCADE,
      subject_id INTEGER NOT NULL,
      unit_id INTEGER NOT NULL,
      question_id INTEGER,
      question_snapshot JSONB NOT NULL,
      selected_option CHAR(1) CHECK (selected_option IN ('A', 'B', 'C', 'D')) NOT NULL,
      is_correct BOOLEAN NOT NULL,
      answered_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_cuet_practice_session_question UNIQUE (session_id, question_id)
    );`,

    // 10. Unit Mastery (Every active question in unit answered correctly at least once)
    `CREATE TABLE IF NOT EXISTS cuet_unit_mastery (
      id SERIAL PRIMARY KEY,
      student_id INTEGER NOT NULL REFERENCES cuet_users(id) ON DELETE CASCADE,
      subject_id INTEGER NOT NULL REFERENCES cuet_subjects(id) ON DELETE CASCADE,
      unit_id INTEGER NOT NULL REFERENCES cuet_units(id) ON DELETE CASCADE,
      question_id INTEGER NOT NULL REFERENCES cuet_questions(id) ON DELETE CASCADE,
      mastered_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_cuet_unit_mastery UNIQUE (student_id, unit_id, question_id)
    );`,

    // 11. Mock Test Configurations
    `CREATE TABLE IF NOT EXISTS cuet_mock_tests (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      subject_id INTEGER NOT NULL REFERENCES cuet_subjects(id) ON DELETE CASCADE,
      question_count INTEGER NOT NULL DEFAULT 25,
      marks_per_correct NUMERIC(6, 2) NOT NULL DEFAULT 1,
      negative_marks_per_wrong NUMERIC(6, 2) NOT NULL DEFAULT 0,
      is_timed BOOLEAN NOT NULL DEFAULT TRUE,
      time_limit_minutes INTEGER DEFAULT 30,
      randomize_questions BOOLEAN NOT NULL DEFAULT TRUE,
      randomize_options BOOLEAN NOT NULL DEFAULT TRUE,
      auto_submit_on_timeout BOOLEAN NOT NULL DEFAULT TRUE,
      is_available BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );`,

    // 12. Mock Test Attempts (Unlimited attempts, historical preservation, option & marking snapshot)
    `CREATE TABLE IF NOT EXISTS cuet_mock_test_attempts (
      id SERIAL PRIMARY KEY,
      mock_test_id INTEGER NOT NULL REFERENCES cuet_mock_tests(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES cuet_users(id) ON DELETE CASCADE,
      subject_id INTEGER NOT NULL,
      test_name VARCHAR(255) NOT NULL,
      status VARCHAR(20) CHECK (status IN ('in_progress', 'completed')) NOT NULL DEFAULT 'in_progress',
      is_timed BOOLEAN NOT NULL DEFAULT TRUE,
      time_limit_minutes INTEGER DEFAULT 0,
      auto_submit_on_timeout BOOLEAN NOT NULL DEFAULT TRUE,
      timed_out BOOLEAN NOT NULL DEFAULT FALSE,
      questions_payload JSONB NOT NULL DEFAULT '[]'::jsonb,
      answers_map JSONB NOT NULL DEFAULT '{}'::jsonb,
      total_questions INTEGER NOT NULL DEFAULT 0,
      correct_count INTEGER NOT NULL DEFAULT 0,
      wrong_count INTEGER NOT NULL DEFAULT 0,
      unanswered_count INTEGER NOT NULL DEFAULT 0,
      marks_per_correct NUMERIC(6, 2) NOT NULL DEFAULT 1,
      negative_marks_per_wrong NUMERIC(6, 2) NOT NULL DEFAULT 0,
      positive_marks_earned NUMERIC(8, 2) NOT NULL DEFAULT 0,
      negative_marks_deducted NUMERIC(8, 2) NOT NULL DEFAULT 0,
      total_possible_marks NUMERIC(8, 2) NOT NULL DEFAULT 0,
      score NUMERIC(8, 2) NOT NULL DEFAULT 0,
      accuracy NUMERIC(5, 2) NOT NULL DEFAULT 0,
      started_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      submitted_at TIMESTAMPTZ
    );`,

    // 13. Excel Upload History
    `CREATE TABLE IF NOT EXISTS cuet_excel_upload_history (
      id SERIAL PRIMARY KEY,
      subject_id INTEGER REFERENCES cuet_subjects(id) ON DELETE SET NULL,
      subject_name VARCHAR(255),
      file_name VARCHAR(255) NOT NULL,
      uploaded_by_id VARCHAR(100),
      uploaded_by_name VARCHAR(255),
      import_mode VARCHAR(30) NOT NULL,
      validation_mode VARCHAR(30) NOT NULL,
      total_rows INTEGER DEFAULT 0,
      successful_rows INTEGER DEFAULT 0,
      failed_rows INTEGER DEFAULT 0,
      duplicate_rows INTEGER DEFAULT 0,
      status VARCHAR(40) NOT NULL,
      error_details JSONB DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );`,

    // 14. In-App Notifications
    `CREATE TABLE IF NOT EXISTS cuet_notifications (
      id SERIAL PRIMARY KEY,
      student_id INTEGER NOT NULL REFERENCES cuet_users(id) ON DELETE CASCADE,
      type VARCHAR(60) NOT NULL,
      title VARCHAR(255) NOT NULL,
      message TEXT NOT NULL,
      link_target JSONB DEFAULT '{}'::jsonb,
      dedupe_key VARCHAR(160),
      is_read BOOLEAN NOT NULL DEFAULT FALSE,
      read_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );`,

    // 15. Student Activity Logs
    `CREATE TABLE IF NOT EXISTS cuet_student_activity_logs (
      id SERIAL PRIMARY KEY,
      student_id INTEGER NOT NULL REFERENCES cuet_users(id) ON DELETE CASCADE,
      student_name VARCHAR(255),
      username VARCHAR(120),
      activity_type VARCHAR(80) NOT NULL,
      subject_id INTEGER,
      unit_id INTEGER,
      details JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );`,

    // 16. Admin Audit Logs (Append-only)
    `CREATE TABLE IF NOT EXISTS cuet_admin_activity_logs (
      id SERIAL PRIMARY KEY,
      admin_id VARCHAR(100),
      admin_username VARCHAR(120),
      admin_source VARCHAR(40),
      action_type VARCHAR(80) NOT NULL,
      affected_record VARCHAR(255),
      previous_value JSONB,
      new_value JSONB,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );`
  ];

  const indexStatements = [
    `CREATE INDEX IF NOT EXISTS idx_cuet_users_lower_username ON cuet_users(LOWER(TRIM(username)));`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_users_role_status ON cuet_users(role, status);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_subjects_order ON cuet_subjects(sort_order ASC, id ASC);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_units_subj_order ON cuet_units(subject_id, sort_order ASC, id ASC);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_questions_unit_active ON cuet_questions(unit_id, is_active);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_questions_subj_active ON cuet_questions(subject_id, is_active);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_questions_norm ON cuet_questions(subject_id, unit_id, normalized_text);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_notes_unit ON cuet_notes(unit_id);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_notes_subj ON cuet_notes(subject_id);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_psess_stud_unit ON cuet_practice_sessions(student_id, unit_id, status);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_pattempts_stud ON cuet_practice_attempts(student_id, unit_id);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_mastery_stud_unit ON cuet_unit_mastery(student_id, unit_id);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_mock_attempts_stud ON cuet_mock_test_attempts(student_id, subject_id, status);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_mock_attempts_test ON cuet_mock_test_attempts(mock_test_id);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_notif_stud_read ON cuet_notifications(student_id, is_read, created_at DESC);`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_cuet_notif_dedupe ON cuet_notifications(student_id, dedupe_key) WHERE dedupe_key IS NOT NULL;`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_stud_logs_stud ON cuet_student_activity_logs(student_id, created_at DESC);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_admin_logs_time ON cuet_admin_activity_logs(created_at DESC);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_stud_subj_subj ON cuet_student_subjects(subject_id, student_id);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_pattempts_subj_corr ON cuet_practice_attempts(subject_id, is_correct);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_pattempts_stud_time ON cuet_practice_attempts(student_id, answered_at DESC);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_psess_stud_unit_upd ON cuet_practice_sessions(student_id, unit_id, status, updated_at DESC);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_mock_attempts_stud_time ON cuet_mock_test_attempts(student_id, started_at DESC);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_mock_attempts_status_subj ON cuet_mock_test_attempts(status, subject_id, accuracy);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_mastery_stud_subj ON cuet_unit_mastery(student_id, subject_id, question_id);`,
    `CREATE INDEX IF NOT EXISTS idx_cuet_questions_subj_unit_active ON cuet_questions(subject_id, unit_id) WHERE is_active = TRUE;`
  ];

  // Enable Row Level Security (PostgreSQL defense-in-depth alongside API role enforcement)
  const rlsStatements = [
    `ALTER TABLE cuet_users ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE cuet_subjects ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE cuet_student_subjects ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE cuet_units ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE cuet_questions ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE cuet_notes ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE cuet_note_tracking ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE cuet_practice_sessions ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE cuet_practice_attempts ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE cuet_unit_mastery ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE cuet_mock_tests ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE cuet_mock_test_attempts ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE cuet_excel_upload_history ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE cuet_notifications ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE cuet_student_activity_logs ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE cuet_admin_activity_logs ENABLE ROW LEVEL SECURITY;`
  ];

  for (const sql of ddlStatements) {
    await db.query(sql);
  }

  // Safe incremental column migrations for existing Mock Tests & Attempts (preserving all records)
  const alterStatements = [
    `ALTER TABLE cuet_mock_tests ADD COLUMN IF NOT EXISTS marks_per_correct NUMERIC(6, 2) NOT NULL DEFAULT 1;`,
    `ALTER TABLE cuet_mock_tests ADD COLUMN IF NOT EXISTS negative_marks_per_wrong NUMERIC(6, 2) NOT NULL DEFAULT 0;`,
    `ALTER TABLE cuet_mock_test_attempts ALTER COLUMN score TYPE NUMERIC(8, 2);`,
    `ALTER TABLE cuet_mock_test_attempts ADD COLUMN IF NOT EXISTS marks_per_correct NUMERIC(6, 2) NOT NULL DEFAULT 1;`,
    `ALTER TABLE cuet_mock_test_attempts ADD COLUMN IF NOT EXISTS negative_marks_per_wrong NUMERIC(6, 2) NOT NULL DEFAULT 0;`,
    `ALTER TABLE cuet_mock_test_attempts ADD COLUMN IF NOT EXISTS positive_marks_earned NUMERIC(8, 2) NOT NULL DEFAULT 0;`,
    `ALTER TABLE cuet_mock_test_attempts ADD COLUMN IF NOT EXISTS negative_marks_deducted NUMERIC(8, 2) NOT NULL DEFAULT 0;`,
    `ALTER TABLE cuet_mock_test_attempts ADD COLUMN IF NOT EXISTS total_possible_marks NUMERIC(8, 2) NOT NULL DEFAULT 0;`,
    `UPDATE cuet_mock_test_attempts SET positive_marks_earned = correct_count, total_possible_marks = total_questions WHERE total_possible_marks = 0 AND total_questions > 0;`
  ];
  for (const alt of alterStatements) {
    await db.query(alt);
  }

  for (const idx of indexStatements) {
    await db.query(idx);
  }
  for (const rls of rlsStatements) {
    try {
      await db.query(rls);
    } catch (e) {
      // Postgres owner bypasses RLS by default unless FORCE ROW LEVEL SECURITY; harmless if non-Supabase role
    }
  }

  // Seed default two subjects in exact required order: 1. MSW, 2. Applied Psychology
  const existingSubjects = await db.all(`SELECT id, slug FROM cuet_subjects`);
  if (!existingSubjects || existingSubjects.length === 0) {
    await db.query(`
      INSERT INTO cuet_subjects (name, slug, description, sort_order, is_enabled)
      VALUES
        ('MSW', 'msw', 'Master of Social Work (CUET PG) — Foundations, Methods, Social Policy, Community Organization & Research', 1, TRUE),
        ('Applied Psychology', 'applied-psychology', 'Applied Psychology (CUET PG) — Cognitive Processes, Counseling, Clinical, Organizational & Psychological Testing', 2, TRUE)
      ON CONFLICT (slug) DO NOTHING;
    `);
  }
}

async function ensureCuetSchema() {
  if (!schemaReadyPromise) {
    schemaReadyPromise = applyCuetMigrations().catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }
  return await schemaReadyPromise;
}

module.exports = {
  applyCuetMigrations,
  ensureCuetSchema
};
