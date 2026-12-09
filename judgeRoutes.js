/**
 * Judge Guideline PDF Generator - Express API Routes
 * Prefixed tables: jg_projects, jg_judges, jg_concept_notes, jg_schedule, jg_templates, jg_generated_pdfs
 */

require('./polyfillDom');
const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const db = require('./db');
const { createLruBufferCache } = require('./lib/cache');
const { requireRoles } = require('./lib/auth');

router.use(requireRoles('admin', 'super_admin'));

// Bounded LRU cache for fast PDF serving (prevents unbounded memory growth in serverless)
const pdfBufferCache = createLruBufferCache(35, 80 * 1024 * 1024);
const seedingPromises = new Map();
const LIGHTWEIGHT_CN_COLUMNS = 'id, project_id, code, name, portion_text, description, category, time_allowed, skill, candidates, extra_lines, has_arabic, arabic_verified, concept_type';

// Helper to get parsers and engines cleanly
function getExcelParser() {
  return require('./judgeExcelParser');
}
function getConceptNoteParser() {
  return require('./conceptNoteParser');
}
function getScheduleMatcher() {
  return require('./scheduleMatcher');
}
function getPdfEngine() {
  return require('./judgePdfEngine');
}

/**
 * Resolves project_id or auto-picks/creates the active project if omitted
 * Validates that the returned ID exists in jg_projects to satisfy foreign key constraints
 */
async function resolveProjectId(rawId) {
  try {
    if (rawId) {
      const parsed = parseInt(rawId, 10);
      if (!isNaN(parsed) && parsed > 0) {
        const existing = await db.get('SELECT id FROM jg_projects WHERE id = $1', [parsed]);
        if (existing && existing.id) return existing.id;
      }
    }

    const latest = await db.get('SELECT id FROM jg_projects ORDER BY id DESC LIMIT 1');
    if (latest && latest.id) return latest.id;

    const defaultRules = getPdfEngine().DEFAULT_RULES;
    const created = await db.get(`
      INSERT INTO jg_projects (name, description, academic_year, status)
      VALUES ('SIBAQ 2026 Judge Guidelines', 'Official Judge Guidelines for SIBAQ 2026', '2026', 'draft')
      RETURNING id
    `);
    if (created && created.id) {
      try {
        await db.query(`
          INSERT INTO jg_templates (project_id, name, general_rules, settings)
          VALUES ($1, 'Default SIBAQ Template', $2, $3)
        `, [created.id, JSON.stringify(defaultRules), JSON.stringify({ accent_color: '#d97706', event_title: 'SIBAQ 2026' })]);
      } catch (tmplErr) {
        console.warn('Template auto-seed notice:', tmplErr.message);
      }
      return created.id;
    }
  } catch (err) {
    console.error('Error in resolveProjectId:', err.message);
  }

  // Safety fallback: ensure at least one real record in jg_projects
  try {
    const row = await db.get(`
      INSERT INTO jg_projects (name, description, academic_year, status)
      VALUES ('SIBAQ 2026 Judge Guidelines', 'Official Judge Guidelines for SIBAQ 2026', '2026', 'draft')
      RETURNING id
    `);
    if (row && row.id) return row.id;

    const any = await db.get('SELECT id FROM jg_projects ORDER BY id ASC LIMIT 1');
    if (any && any.id) return any.id;
  } catch (e) {
    console.error('Final project_id resolution fallback:', e.message);
  }

  return 1;
}

let schemaEnsured = false;
async function ensureJudgeSchema() {
  if (schemaEnsured) return;
  try {
    await db.query(`
      ALTER TABLE jg_judges ADD COLUMN IF NOT EXISTS teams TEXT;
      ALTER TABLE jg_judges ADD COLUMN IF NOT EXISTS teams_blocks TEXT;
      ALTER TABLE jg_judges ADD COLUMN IF NOT EXISTS assigned_programmes JSONB DEFAULT '[]'::jsonb;
      ALTER TABLE jg_judges ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;
      ALTER TABLE jg_judges ADD COLUMN IF NOT EXISTS assigned_codes TEXT[];
      ALTER TABLE jg_concept_notes ADD COLUMN IF NOT EXISTS concept_type VARCHAR(50) DEFAULT 'GENERAL';
      ALTER TABLE jg_concept_notes ADD COLUMN IF NOT EXISTS extra_lines JSONB DEFAULT '[]'::jsonb;
    `);
    schemaEnsured = true;
  } catch (err) {
    console.warn('ensureJudgeSchema warning:', err.message);
  }
}

/**
 * Builds a robust concept notes lookup map keyed by both plain code and code_CONCEPT
 */
function buildConceptNotesMap(conceptNotes) {
  const cnMap = {};
  (conceptNotes || []).forEach(cn => {
    const code = String(cn.code || '').trim().toUpperCase();
    const concept = String(cn.concept_type || 'GENERAL').trim().toUpperCase();
    if (!cnMap[code] || concept === 'GENERAL') {
      cnMap[code] = cn;
    }
    cnMap[`${code}_${concept}`] = cn;
  });
  return cnMap;
}

/**
 * Auto-seeds or reloads all 522 official Darul Huda Sibaq'26 concept notes from bundled master JSON
 */
async function seedOfficialConceptNotes(projectId) {
  if (seedingPromises.has(projectId)) {
    return await seedingPromises.get(projectId);
  }

  const runSeed = (async () => {
    const jsonPath = path.join(__dirname, 'data', 'sibaq26_master_concept_notes.json');
    if (!fs.existsSync(jsonPath)) return 0;
    const masterNotes = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));

    await db.transaction(async (tx) => {
      await tx.query('DELETE FROM jg_concept_notes WHERE project_id = $1', [projectId]);

      const chunkSize = 75;
      for (let i = 0; i < masterNotes.length; i += chunkSize) {
        const chunk = masterNotes.slice(i, i + chunkSize);
        const valueClauses = [];
        const params = [];
        let pIdx = 1;

        for (const e of chunk) {
          valueClauses.push(`($${pIdx}, $${pIdx+1}, $${pIdx+2}, $${pIdx+3}, $${pIdx+4}, $${pIdx+5}, $${pIdx+6}, $${pIdx+7}, $${pIdx+8}, $${pIdx+9}, $${pIdx+10}, $${pIdx+11}, $${pIdx+12}, $${pIdx+13})`);
          params.push(
            projectId,
            e.code,
            e.name,
            e.description || '',
            e.portion_text || '',
            e.category || '',
            e.time_allowed || '',
            e.skill || '',
            e.candidates || '',
            JSON.stringify(e.extra_lines || []),
            Boolean(e.has_arabic),
            Boolean(e.arabic_verified),
            e.raw_text || '',
            (e.concept_type || 'GENERAL').toUpperCase()
          );
          pIdx += 14;
        }

        await tx.query(`
          INSERT INTO jg_concept_notes (
            project_id, code, name, description, portion_text,
            category, time_allowed, skill, candidates, extra_lines,
            has_arabic, arabic_verified, raw_text, concept_type
          ) VALUES ${valueClauses.join(', ')}
        `, params);
      }
    });

    pdfBufferCache.clear();
    return masterNotes.length;
  })().finally(() => {
    seedingPromises.delete(projectId);
  });

  seedingPromises.set(projectId, runSeed);
  return await runSeed;
}

function formatJudgeRecord(row) {
  if (!row) return row;
  let progs = [];
  if (Array.isArray(row.assigned_programmes)) {
    progs = row.assigned_programmes;
  } else if (typeof row.assigned_programmes === 'string') {
    try { progs = JSON.parse(row.assigned_programmes); } catch (e) {}
  } else if (row.metadata) {
    let meta = row.metadata;
    if (typeof meta === 'string') {
      try { meta = JSON.parse(meta); } catch (e) {}
    }
    if (meta && meta.raw && Array.isArray(meta.raw.assigned_programmes)) {
      progs = meta.raw.assigned_programmes;
    }
  }

  const teamsStr = row.teams || row.teams_blocks || '';
  return {
    ...row,
    teams: teamsStr,
    teams_blocks: row.teams_blocks || teamsStr,
    assigned_programmes: progs,
    assigned_codes: row.assigned_codes || progs.map(p => p.code)
  };
}

/**
 * 0. GET /api/judge-guidelines/sample-template
 * Download sample judge roster in Excel (.xlsx) or CSV (.csv) format
 */
router.get('/sample-template', (req, res) => {
  try {
    const format = (req.query.format || 'xlsx').toLowerCase();
    const fileName = format === 'csv' ? 'judge_roster_sample.csv' : 'judge_roster_sample.xlsx';
    const filePath = path.join(__dirname, 'public', 'samples', fileName);

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Sample file not found on server.' });
    }

    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="judge_roster_sample.csv"');
    } else {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="judge_roster_sample.xlsx"');
    }

    return res.sendFile(filePath);
  } catch (err) {
    console.error('Error serving sample template:', err);
    res.status(500).json({ error: 'Failed to download sample: ' + err.message });
  }
});

/**
 * 1. GET /api/judge-guidelines/projects
 * List all projects with stats
 */
router.get('/projects', async (req, res) => {
  try {
    const projects = await db.all(`
      SELECT p.*,
        (SELECT COUNT(*) FROM jg_judges j WHERE j.project_id = p.id) as judges_count,
        (SELECT COUNT(*) FROM jg_concept_notes cn WHERE cn.project_id = p.id) as concept_notes_count,
        (SELECT COUNT(*) FROM jg_schedule s WHERE s.project_id = p.id) as schedule_count,
        (SELECT COUNT(*) FROM jg_generated_pdfs gp WHERE gp.project_id = p.id) as generated_count
      FROM jg_projects p
      ORDER BY p.id DESC
    `);
    res.json({ success: true, projects });
  } catch (err) {
    console.error('Error fetching projects:', err);
    res.status(500).json({ error: 'Failed to fetch projects: ' + err.message });
  }
});

/**
 * 2. POST /api/judge-guidelines/projects
 * Create a new project
 */
router.post('/projects', async (req, res) => {
  try {
    const { name, description, academic_year } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Project name is required.' });
    }

    const newProject = await db.get(`
      INSERT INTO jg_projects (name, description, academic_year, status)
      VALUES ($1, $2, $3, 'draft')
      RETURNING *
    `, [name.trim(), description || '', academic_year || '2026']);

    // Initialize default template for project
    const defaultRules = getPdfEngine().DEFAULT_RULES;
    await db.query(`
      INSERT INTO jg_templates (project_id, name, general_rules, settings)
      VALUES ($1, 'Default SIBAQ Template', $2, $3)
    `, [newProject.id, JSON.stringify(defaultRules), JSON.stringify({ accent_color: '#d97706', event_title: 'SIBAQ 2026' })]);

    res.json({ success: true, project: newProject });
  } catch (err) {
    console.error('Error creating project:', err);
    res.status(500).json({ error: 'Failed to create project: ' + err.message });
  }
});

/**
 * 3. GET /api/judge-guidelines/projects/:id
 * Get single project with associated data counts
 */
router.get('/projects/:id', async (req, res) => {
  try {
    await ensureJudgeSchema();
    const projectId = parseInt(req.params.id, 10);
    const project = await db.get('SELECT * FROM jg_projects WHERE id = $1', [projectId]);
    if (!project) {
      return res.status(404).json({ error: 'Project not found.' });
    }

    let [rawJudges, conceptNotes, schedule, template] = await Promise.all([
      db.all('SELECT * FROM jg_judges WHERE project_id = $1 ORDER BY id ASC', [projectId]),
      db.all(`SELECT ${LIGHTWEIGHT_CN_COLUMNS} FROM jg_concept_notes WHERE project_id = $1 ORDER BY code ASC`, [projectId]),
      db.all('SELECT * FROM jg_schedule WHERE project_id = $1 ORDER BY id ASC', [projectId]),
      db.get('SELECT * FROM jg_templates WHERE project_id = $1 LIMIT 1', [projectId])
    ]);

    // Auto-seed all 522 official Darul Huda Sibāq'26 concept notes if none exist yet
    if (!conceptNotes || conceptNotes.length === 0) {
      try {
        await seedOfficialConceptNotes(projectId);
        conceptNotes = await db.all(`SELECT ${LIGHTWEIGHT_CN_COLUMNS} FROM jg_concept_notes WHERE project_id = $1 ORDER BY code ASC`, [projectId]);
      } catch (seedErr) {
        console.warn('Auto-seed concept notes warning:', seedErr.message);
      }
    }

    const judges = (rawJudges || []).map(formatJudgeRecord);

    res.json({
      success: true,
      project,
      judges,
      conceptNotes: conceptNotes || [],
      concept_notes_count: (conceptNotes || []).length,
      schedule_count: (schedule || []).length,
      template: template || { general_rules: getPdfEngine().DEFAULT_RULES }
    });
  } catch (err) {
    console.error('Error fetching project details:', err);
    res.status(500).json({ error: 'Failed to fetch project details: ' + err.message });
  }
});

/**
 * 4. POST /api/judge-guidelines/upload-judges
 * Upload Excel/PDF roster of judges (transactional & batched)
 */
router.post('/upload-judges', async (req, res) => {
  try {
    const { file_data, file_name, column_mappings } = req.body;
    if (!file_data) return res.status(400).json({ error: 'file_data (base64) is required.' });
    const project_id = await resolveProjectId(req.body.project_id);

    const buffer = Buffer.from(file_data, 'base64');
    const parser = getExcelParser();
    const result = await parser.parseJudgeRoster(buffer, file_name, column_mappings || {});

    if (!result.success || !result.judges || result.judges.length === 0) {
      return res.status(400).json({ error: 'Could not detect any judges in the uploaded file.' });
    }

    await ensureJudgeSchema();

    await db.transaction(async (tx) => {
      await tx.query('DELETE FROM jg_judges WHERE project_id = $1', [project_id]);

      const chunkSize = 50;
      for (let i = 0; i < result.judges.length; i += chunkSize) {
        const chunk = result.judges.slice(i, i + chunkSize);
        const vals = [];
        const params = [];
        let pIdx = 1;

        for (const j of chunk) {
          const teamsVal = j.teams_blocks || j.teams || '';
          vals.push(`($${pIdx}, $${pIdx+1}, $${pIdx+2}, $${pIdx+3}, $${pIdx+4}, $${pIdx+5}, $${pIdx+6}, $${pIdx+7})`);
          params.push(
            project_id,
            j.judge_no,
            j.judge_name,
            teamsVal,
            j.total_hours || '',
            j.assigned_codes || [],
            JSON.stringify(j.assigned_programmes || []),
            JSON.stringify({ raw: j })
          );
          pIdx += 8;
        }

        await tx.query(`
          INSERT INTO jg_judges (project_id, judge_no, judge_name, teams_blocks, total_hours, assigned_codes, assigned_programmes, metadata)
          VALUES ${vals.join(', ')}
        `, params);
      }
    });

    pdfBufferCache.clear();
    const rawJudges = await db.all('SELECT * FROM jg_judges WHERE project_id = $1 ORDER BY id ASC', [project_id]);
    const savedJudges = rawJudges.map(formatJudgeRecord);

    res.json({
      success: true,
      project_id: project_id,
      totalJudges: savedJudges.length,
      judges: savedJudges
    });
  } catch (err) {
    console.error('Error uploading judges:', err);
    res.status(500).json({ error: 'Failed to parse and save judges: ' + err.message });
  }
});

/**
 * 4b. POST /api/judge-guidelines/clear-judges
 * Removes all judge details for the project
 */
router.post('/clear-judges', async (req, res) => {
  try {
    const project_id = await resolveProjectId(req.body.project_id);
    try {
      await db.query('DELETE FROM jg_judges WHERE project_id = $1', [project_id]);
    } catch (dbErr) {
      console.warn('Database offline/paused while clearing judges:', dbErr.message);
    }
    pdfBufferCache.clear();
    res.json({ success: true, message: 'All judges removed successfully.' });
  } catch (err) {
    console.error('Error clearing judges:', err);
    res.json({ success: true, message: 'Judges cleared in local state.' });
  }
});

/**
 * 4c. POST /api/judge-guidelines/clear-concept-notes
 * Removes all concept notes for the project
 */
router.post('/clear-concept-notes', async (req, res) => {
  try {
    const project_id = await resolveProjectId(req.body.project_id);
    try {
      await db.query('DELETE FROM jg_concept_notes WHERE project_id = $1', [project_id]);
    } catch (dbErr) {
      console.warn('Database offline/paused while clearing concept notes:', dbErr.message);
    }
    pdfBufferCache.clear();
    res.json({ success: true, message: 'All concept notes cleared successfully.' });
  } catch (err) {
    console.error('Error clearing concept notes:', err);
    res.json({ success: true, message: 'Concept notes cleared in local state.' });
  }
});

/**
 * 4d. POST /api/judge-guidelines/clear-schedule
 * Removes all schedule items for the project
 */
router.post('/clear-schedule', async (req, res) => {
  try {
    const project_id = await resolveProjectId(req.body.project_id);
    try {
      await db.query('DELETE FROM jg_schedule WHERE project_id = $1', [project_id]);
    } catch (dbErr) {
      console.warn('Database offline/paused while clearing schedule:', dbErr.message);
    }
    pdfBufferCache.clear();
    res.json({ success: true, message: 'Schedule cleared successfully.' });
  } catch (err) {
    console.error('Error clearing schedule:', err);
    res.json({ success: true, message: 'Schedule cleared in local state.' });
  }
});

/**
 * 4e. POST /api/judge-guidelines/reset-all
 * Completely resets judges, concept notes, schedule and generated files
 */
router.post('/reset-all', async (req, res) => {
  try {
    const project_id = await resolveProjectId(req.body.project_id);
    try {
      await db.query('DELETE FROM jg_judges WHERE project_id = $1', [project_id]);
      await db.query('DELETE FROM jg_concept_notes WHERE project_id = $1', [project_id]);
      await db.query('DELETE FROM jg_schedule WHERE project_id = $1', [project_id]);
      await db.query('DELETE FROM jg_generated_pdfs WHERE project_id = $1', [project_id]);
    } catch (dbErr) {
      console.warn('Database offline/paused during reset-all:', dbErr.message);
    }
    pdfBufferCache.clear();
    res.json({ success: true, message: 'All project data reset successfully.' });
  } catch (err) {
    console.error('Error in reset-all:', err);
    res.json({ success: true, message: 'All data reset in local state.' });
  }
});

/**
 * 5a. POST /api/judge-guidelines/load-official-concept-notes
 * Load all 522 consolidated official Darul Huda Sibāq'26 concept notes (General, NIICS, Banath)
 */
router.post('/load-official-concept-notes', async (req, res) => {
  try {
    await ensureJudgeSchema();
    const project_id = await resolveProjectId(req.body.project_id);
    await seedOfficialConceptNotes(project_id);
    const savedNotes = await db.all(`SELECT ${LIGHTWEIGHT_CN_COLUMNS} FROM jg_concept_notes WHERE project_id = $1 ORDER BY code ASC`, [project_id]);

    res.json({
      success: true,
      project_id: project_id,
      totalEntries: savedNotes.length,
      arabicEntriesCount: savedNotes.filter(n => n.has_arabic).length,
      entries: savedNotes
    });
  } catch (err) {
    console.error('Error loading official concept notes:', err);
    res.status(500).json({ error: 'Failed to load official concept notes: ' + err.message });
  }
});

/**
 * 5b. POST /api/judge-guidelines/upload-concept-notes
 * Upload Concept Note PDF/DOCX (Supports General, NIICS, and Banath tracks)
 */
router.post('/upload-concept-notes', async (req, res) => {
  try {
    await ensureJudgeSchema();
    const { file_data, file_name } = req.body;
    if (!file_data) return res.status(400).json({ error: 'file_data (base64) is required.' });
    const project_id = await resolveProjectId(req.body.project_id);

    const buffer = Buffer.from(file_data, 'base64');
    const parser = getConceptNoteParser();
    const result = await parser.parseConceptNotes(buffer, { fileName: file_name });

    if (!result.success || !result.entries || result.entries.length === 0) {
      return res.status(400).json({ error: 'No concept note entries could be parsed from the file.' });
    }

    const detectedConcept = (result.concept_type || 'GENERAL').toUpperCase();

    await db.transaction(async (tx) => {
      // Clear only this concept track so other tracks remain safe and intact
      await tx.query('DELETE FROM jg_concept_notes WHERE project_id = $1 AND concept_type = $2', [project_id, detectedConcept]);

      const chunkSize = 75;
      for (let i = 0; i < result.entries.length; i += chunkSize) {
        const chunk = result.entries.slice(i, i + chunkSize);
        const valueClauses = [];
        const params = [];
        let pIdx = 1;

        for (const e of chunk) {
          valueClauses.push(`($${pIdx}, $${pIdx+1}, $${pIdx+2}, $${pIdx+3}, $${pIdx+4}, $${pIdx+5}, $${pIdx+6}, $${pIdx+7}, $${pIdx+8}, $${pIdx+9}, $${pIdx+10}, $${pIdx+11}, $${pIdx+12}, $${pIdx+13})`);
          params.push(
            project_id,
            e.code,
            e.name,
            e.description || '',
            e.portion_text || '',
            e.category || '',
            e.time_allowed || '',
            e.skill || '',
            e.candidates || '',
            JSON.stringify(e.extra_lines || []),
            Boolean(e.has_arabic),
            false,
            e.raw_text || '',
            (e.concept_type || detectedConcept).toUpperCase()
          );
          pIdx += 14;
        }

        await tx.query(`
          INSERT INTO jg_concept_notes (
            project_id, code, name, description, portion_text,
            category, time_allowed, skill, candidates, extra_lines,
            has_arabic, arabic_verified, raw_text, concept_type
          ) VALUES ${valueClauses.join(', ')}
        `, params);
      }
    });

    pdfBufferCache.clear();
    const savedNotes = await db.all(`SELECT ${LIGHTWEIGHT_CN_COLUMNS} FROM jg_concept_notes WHERE project_id = $1 ORDER BY code ASC`, [project_id]);

    res.json({
      success: true,
      project_id: project_id,
      concept_type: detectedConcept,
      totalEntries: savedNotes.length,
      arabicEntriesCount: savedNotes.filter(n => n.has_arabic).length,
      entries: savedNotes
    });
  } catch (err) {
    console.error('Error uploading concept notes:', err);
    res.status(500).json({ error: 'Failed to parse concept notes: ' + err.message });
  }
});

/**
 * 6. POST /api/judge-guidelines/upload-schedule
 * Upload Day Schedule (PDF or Excel)
 */
router.post('/upload-schedule', async (req, res) => {
  try {
    const { file_data, file_name } = req.body;
    if (!file_data) return res.status(400).json({ error: 'file_data (base64) is required.' });
    const project_id = await resolveProjectId(req.body.project_id);

    const buffer = Buffer.from(file_data, 'base64');
    const matcher = getScheduleMatcher();
    const result = await matcher.parseSchedule(buffer, file_name);

    if (!result.success || !result.entries || result.entries.length === 0) {
      return res.status(400).json({ error: 'No schedule items found in the file.' });
    }

    await db.transaction(async (tx) => {
      await tx.query('DELETE FROM jg_schedule WHERE project_id = $1', [project_id]);

      const chunkSize = 100;
      for (let i = 0; i < result.entries.length; i += chunkSize) {
        const chunk = result.entries.slice(i, i + chunkSize);
        const vals = [];
        const params = [];
        let pIdx = 1;

        for (const s of chunk) {
          vals.push(`($${pIdx}, $${pIdx+1}, $${pIdx+2}, $${pIdx+3}, $${pIdx+4}, $${pIdx+5}, $${pIdx+6}, $${pIdx+7}, $${pIdx+8}, $${pIdx+9})`);
          params.push(
            project_id,
            s.code,
            s.name || '',
            s.category || '',
            s.date || s.programme_date || '',
            s.from || s.from_time || '',
            s.to || s.to_time || '',
            s.venue || '',
            s.pool || '',
            JSON.stringify(s)
          );
          pIdx += 10;
        }

        await tx.query(`
          INSERT INTO jg_schedule (
            project_id, code, name, category, programme_date,
            from_time, to_time, venue, pool, metadata
          ) VALUES ${vals.join(', ')}
        `, params);
      }
    });

    pdfBufferCache.clear();
    const savedSchedule = await db.all('SELECT * FROM jg_schedule WHERE project_id = $1 ORDER BY id ASC', [project_id]);

    res.json({
      success: true,
      project_id: project_id,
      totalEntries: savedSchedule.length,
      schedule: savedSchedule
    });
  } catch (err) {
    console.error('Error uploading schedule:', err);
    res.status(500).json({ error: 'Failed to parse schedule: ' + err.message });
  }
});

/**
 * 7. POST /api/judge-guidelines/validate
 * Cross-validate judge programmes against concept notes and schedule
 */
router.post('/validate', async (req, res) => {
  try {
    const project_id = await resolveProjectId(req.body.project_id);

    const rawJudges = await db.all('SELECT * FROM jg_judges WHERE project_id = $1 ORDER BY id ASC', [project_id]);
    const judges = rawJudges.map(formatJudgeRecord);
    const conceptNotes = await db.all('SELECT * FROM jg_concept_notes WHERE project_id = $1 ORDER BY code ASC', [project_id]);
    const schedule = await db.all('SELECT * FROM jg_schedule WHERE project_id = $1 ORDER BY id ASC', [project_id]);

    const matcher = getScheduleMatcher();
    const validation = matcher.crossValidateAll(judges, schedule, conceptNotes);

    res.json({
      success: true,
      project_id: project_id,
      validation
    });
  } catch (err) {
    console.error('Error validating data:', err);
    res.status(500).json({ error: 'Validation failed: ' + err.message });
  }
});

/**
 * 8. POST /api/judge-guidelines/update-concept-note
 * Inline review/editor update for Arabic text or description
 */
router.post('/update-concept-note', async (req, res) => {
  try {
    const { id, description, portion_text, category, time_allowed, skill, candidates, arabic_verified } = req.body;
    if (!id) return res.status(400).json({ error: 'Concept note id is required.' });

    const updated = await db.get(`
      UPDATE jg_concept_notes
      SET description = COALESCE($1, description),
          portion_text = COALESCE($2, portion_text),
          category = COALESCE($3, category),
          time_allowed = COALESCE($4, time_allowed),
          skill = COALESCE($5, skill),
          candidates = COALESCE($6, candidates),
          arabic_verified = COALESCE($7, arabic_verified)
      WHERE id = $8
      RETURNING *
    `, [
      description !== undefined ? description : null,
      portion_text !== undefined ? portion_text : null,
      category !== undefined ? category : null,
      time_allowed !== undefined ? time_allowed : null,
      skill !== undefined ? skill : null,
      candidates !== undefined ? candidates : null,
      arabic_verified !== undefined ? Boolean(arabic_verified) : null,
      id
    ]);

    res.json({ success: true, entry: updated });
  } catch (err) {
    console.error('Error updating concept note:', err);
    res.status(500).json({ error: 'Failed to update concept note: ' + err.message });
  }
});

/**
 * 9. POST /api/judge-guidelines/generate-single
 * Generate PDF for a single judge with zero latency
 */
router.post('/generate-single', async (req, res) => {
  try {
    const project_id = await resolveProjectId(req.body.project_id);
    let { judge_id } = req.body;
    if (!judge_id) {
      const firstJudge = await db.get('SELECT id FROM jg_judges WHERE project_id = $1 ORDER BY id ASC LIMIT 1', [project_id]);
      if (firstJudge) judge_id = firstJudge.id;
    }
    if (!judge_id) {
      return res.status(400).json({ error: 'judge_id is required.' });
    }

    const rawJudge = await db.get('SELECT * FROM jg_judges WHERE id = $1 AND project_id = $2', [judge_id, project_id]);
    if (!rawJudge) return res.status(404).json({ error: 'Judge not found.' });
    const judge = formatJudgeRecord(rawJudge);

    const conceptNotes = await db.all('SELECT * FROM jg_concept_notes WHERE project_id = $1', [project_id]);
    const scheduleRows = await db.all('SELECT * FROM jg_schedule WHERE project_id = $1', [project_id]);
    const templateRow = await db.get('SELECT * FROM jg_templates WHERE project_id = $1 LIMIT 1', [project_id]);

    const cnMap = buildConceptNotesMap(conceptNotes);

    const schedMap = {};
    scheduleRows.forEach(s => {
      schedMap[s.code] = s;
    });

    const matcher = getScheduleMatcher();
    const pdfEngine = getPdfEngine();

    const dossier = matcher.buildJudgeDossier(judge, cnMap, schedMap);
    const options = {
      general_rules: templateRow && templateRow.general_rules && templateRow.general_rules.length > 0
        ? templateRow.general_rules
        : pdfEngine.DEFAULT_RULES
    };

    const pdfBuffer = await pdfEngine.generateJudgeGuidelinePdf(dossier, options);

    // Cache PDF buffer in memory for instant streaming
    const cacheKey = `judge_${judge_id}_${project_id}`;
    pdfBufferCache.set(cacheKey, pdfBuffer);

    // Save to DB (without blocking on binary data size)
    const judgeNo = String(judge.judge_no || '01').padStart(2, '0');
    const safeName = (judge.judge_name || 'Judge').replace(/[^a-zA-Z0-9_-]/g, '_');
    const fileName = `${judgeNo}_${safeName}_Judge_Guideline.pdf`;

    await db.query(`
      INSERT INTO jg_generated_pdfs (project_id, judge_id, file_name, file_size, page_count, status)
      VALUES ($1, $2, $3, $4, 7, 'completed')
    `, [project_id, judge_id, fileName, pdfBuffer.length]);

    res.json({
      success: true,
      judge_id: judge.id,
      judge_no: judge.judge_no,
      judge_name: judge.judge_name,
      file_name: fileName,
      file_size: pdfBuffer.length,
      preview_url: `/api/judge-guidelines/preview-pdf/${judge.id}?project_id=${project_id}`
    });
  } catch (err) {
    console.error('Error generating single judge PDF:', err);
    res.status(500).json({ error: 'Failed to generate PDF: ' + err.message });
  }
});

/**
 * 10. GET /api/judge-guidelines/preview-pdf/:judgeId
 * Stream PDF directly to browser/iframe
 */
router.get('/preview-pdf/:judgeId', async (req, res) => {
  try {
    const judgeId = parseInt(req.params.judgeId, 10);
    const projectId = parseInt(req.query.project_id, 10);

    const cacheKey = `judge_${judgeId}_${projectId}`;
    let buffer = pdfBufferCache.get(cacheKey);

    if (!buffer) {
      // Regenerate on demand if not in cache
      const rawJudge = await db.get('SELECT * FROM jg_judges WHERE id = $1', [judgeId]);
      if (!rawJudge) return res.status(404).send('Judge not found.');
      const judge = formatJudgeRecord(rawJudge);

      const projId = judge.project_id;
      const conceptNotes = await db.all('SELECT * FROM jg_concept_notes WHERE project_id = $1', [projId]);
      const scheduleRows = await db.all('SELECT * FROM jg_schedule WHERE project_id = $1', [projId]);
      const templateRow = await db.get('SELECT * FROM jg_templates WHERE project_id = $1 LIMIT 1', [projId]);

      const cnMap = buildConceptNotesMap(conceptNotes);
      const schedMap = {};
      scheduleRows.forEach(s => { schedMap[s.code] = s; });

      const matcher = getScheduleMatcher();
      const pdfEngine = getPdfEngine();
      const dossier = matcher.buildJudgeDossier(judge, cnMap, schedMap);
      const options = {
        general_rules: templateRow && templateRow.general_rules ? templateRow.general_rules : pdfEngine.DEFAULT_RULES
      };

      buffer = await pdfEngine.generateJudgeGuidelinePdf(dossier, options);
      pdfBufferCache.set(cacheKey, buffer);
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="judge_guideline_preview.pdf"');
    res.send(buffer);
  } catch (err) {
    console.error('Error streaming preview PDF:', err);
    res.status(500).send('Error previewing PDF: ' + err.message);
  }
});

/**
 * 11. POST /api/judge-guidelines/download-merged
 * Merged PDF modes:
 * Mode A: Complete booklets for all judges
 * Mode B: Inner pages only (no cover, no back cover)
 * Mode C: Covers & Backs only
 */
router.post('/download-merged', async (req, res) => {
  try {
    const project_id = await resolveProjectId(req.body.project_id);
    const { mode = 'A', judge_ids } = req.body;

    let rawJudges;
    if (Array.isArray(judge_ids) && judge_ids.length > 0) {
      rawJudges = await db.all('SELECT * FROM jg_judges WHERE project_id = $1 AND id = ANY($2) ORDER BY id ASC', [project_id, judge_ids]);
    } else {
      rawJudges = await db.all('SELECT * FROM jg_judges WHERE project_id = $1 ORDER BY id ASC', [project_id]);
    }
    const judges = (rawJudges || []).map(formatJudgeRecord);

    if (!judges || judges.length === 0) {
      return res.status(404).json({ error: 'No judges found for merged PDF.' });
    }

    const conceptNotes = await db.all('SELECT * FROM jg_concept_notes WHERE project_id = $1', [project_id]);
    const scheduleRows = await db.all('SELECT * FROM jg_schedule WHERE project_id = $1', [project_id]);
    const templateRow = await db.get('SELECT * FROM jg_templates WHERE project_id = $1 LIMIT 1', [project_id]);

    const cnMap = buildConceptNotesMap(conceptNotes);
    const schedMap = {};
    scheduleRows.forEach(s => { schedMap[s.code] = s; });

    const matcher = getScheduleMatcher();
    const pdfEngine = getPdfEngine();
    const options = {
      general_rules: templateRow && templateRow.general_rules ? templateRow.general_rules : pdfEngine.DEFAULT_RULES
    };

    const judgeBuffers = [];
    for (const judge of judges) {
      const cacheKey = `judge_${judge.id}_${project_id}`;
      let buf = pdfBufferCache.get(cacheKey);
      if (!buf) {
        const dossier = matcher.buildJudgeDossier(judge, cnMap, schedMap);
        buf = await pdfEngine.generateJudgeGuidelinePdf(dossier, options);
        pdfBufferCache.set(cacheKey, buf);
      }
      judgeBuffers.push(buf);
    }

    const mergedBuffer = await pdfEngine.generateMergedPdf(judgeBuffers, mode);

    const modeLabels = { A: 'All', B: 'InnerPages', C: 'CoversOnly' };
    const label = modeLabels[mode] || mode;
    const downloadName = `SIBAQ_2026_Judge_Guidelines_Merged_${label}.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    res.send(mergedBuffer);
  } catch (err) {
    console.error('Error generating merged PDF:', err);
    res.status(500).json({ error: 'Failed to generate merged PDF: ' + err.message });
  }
});

/**
 * 12. POST /api/judge-guidelines/download-zip
 * Bundles all judge PDFs into a streaming ZIP archive
 */
router.post('/download-zip', async (req, res) => {
  try {
    const project_id = await resolveProjectId(req.body.project_id);
    const { judge_ids } = req.body;

    let rawJudges;
    if (Array.isArray(judge_ids) && judge_ids.length > 0) {
      rawJudges = await db.all('SELECT * FROM jg_judges WHERE project_id = $1 AND id = ANY($2) ORDER BY id ASC', [project_id, judge_ids]);
    } else {
      rawJudges = await db.all('SELECT * FROM jg_judges WHERE project_id = $1 ORDER BY id ASC', [project_id]);
    }
    const judges = (rawJudges || []).map(formatJudgeRecord);

    const conceptNotes = await db.all('SELECT * FROM jg_concept_notes WHERE project_id = $1', [project_id]);
    const scheduleRows = await db.all('SELECT * FROM jg_schedule WHERE project_id = $1', [project_id]);
    const templateRow = await db.get('SELECT * FROM jg_templates WHERE project_id = $1 LIMIT 1', [project_id]);

    const cnMap = buildConceptNotesMap(conceptNotes);
    const schedMap = {};
    scheduleRows.forEach(s => { schedMap[s.code] = s; });

    const matcher = getScheduleMatcher();
    const pdfEngine = getPdfEngine();
    const options = {
      general_rules: templateRow && templateRow.general_rules ? templateRow.general_rules : pdfEngine.DEFAULT_RULES
    };

    const fileList = [];
    for (const judge of judges) {
      const cacheKey = `judge_${judge.id}_${project_id}`;
      let buf = pdfBufferCache.get(cacheKey);
      if (!buf) {
        const dossier = matcher.buildJudgeDossier(judge, cnMap, schedMap);
        buf = await pdfEngine.generateJudgeGuidelinePdf(dossier, options);
        pdfBufferCache.set(cacheKey, buf);
      }

      const judgeNo = String(judge.judge_no || '01').padStart(2, '0');
      const safeName = (judge.judge_name || 'Judge').replace(/[^a-zA-Z0-9_-]/g, '_');
      const fileName = `${judgeNo}_${safeName}_Judge_Guideline.pdf`;

      fileList.push({ fileName, buffer: buf });
    }

    const zipBuffer = await pdfEngine.createZipArchive(fileList);

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="SIBAQ_2026_Individual_Judge_Guidelines.zip"');
    res.send(zipBuffer);
  } catch (err) {
    console.error('Error creating ZIP archive:', err);
    res.status(500).json({ error: 'Failed to create ZIP: ' + err.message });
  }
});

/**
 * 13. GET /api/judge-guidelines/template/:projectId
 * Fetch template settings
 */
router.get('/template/:projectId', async (req, res) => {
  try {
    const projectId = await resolveProjectId(req.params.projectId);
    const tmpl = await db.get('SELECT * FROM jg_templates WHERE project_id = $1 LIMIT 1', [projectId]);
    const pdfEngine = getPdfEngine();

    res.json({
      success: true,
      template: tmpl || {
        general_rules: pdfEngine.DEFAULT_RULES,
        settings: { event_title: 'SIBAQ 2026', accent_color: '#d97706' }
      }
    });
  } catch (err) {
    console.error('Error fetching template:', err);
    res.status(500).json({ error: 'Failed to fetch template: ' + err.message });
  }
});

/**
 * 14. POST /api/judge-guidelines/template/:projectId
 * Update template settings (rules, branding)
 */
router.post('/template/:projectId', async (req, res) => {
  try {
    const projectId = await resolveProjectId(req.params.projectId);
    const { general_rules, settings } = req.body;

    const existing = await db.get('SELECT id FROM jg_templates WHERE project_id = $1 LIMIT 1', [projectId]);
    if (existing) {
      await db.query(`
        UPDATE jg_templates
        SET general_rules = COALESCE($1, general_rules),
            settings = COALESCE($2, settings),
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $3
      `, [general_rules ? JSON.stringify(general_rules) : null, settings ? JSON.stringify(settings) : null, existing.id]);
    } else {
      await db.query(`
        INSERT INTO jg_templates (project_id, general_rules, settings)
        VALUES ($1, $2, $3)
      `, [projectId, JSON.stringify(general_rules || []), JSON.stringify(settings || {})]);
    }

    res.json({ success: true, message: 'Template settings saved.' });
  } catch (err) {
    console.error('Error updating template:', err);
    res.status(500).json({ error: 'Failed to update template: ' + err.message });
  }
});

module.exports = router;

