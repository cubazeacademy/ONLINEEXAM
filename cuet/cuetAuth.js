/**
 * CUET Learning Platform — Authentication, SSO & Role-Based Authorization
 * Completely isolated from the 4 existing systems while allowing Main App Admin SSO.
 */
const crypto = require('crypto');
const db = require('../db');
const { verifyAuthToken } = require('../lib/auth');

const CUET_TOKEN_SECRET = process.env.CUET_AUTH_SECRET || crypto
  .createHash('sha256')
  .update(`cuet-learning-platform:${process.env.AUTH_SECRET || 'portal'}:${process.env.DB_USER || 'pg'}:${process.env.DB_HOST || 'host'}:v1`)
  .digest('hex');

const STANDARD_TTL_SEC = 60 * 60 * 24 * 7; // 7 days
const REMEMBER_ME_TTL_SEC = 60 * 60 * 24 * 30; // 30 days
const AUTH_CACHE_TTL_MS = 45000;
const cuetUserCache = new Map();

function invalidateCuetAuthCache(userId) {
  if (userId) cuetUserCache.delete(`cuet:${userId}`);
  else cuetUserCache.clear();
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input) {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

function signCuetToken(cuetUser, rememberMe = true) {
  const ttlSeconds = rememberMe ? REMEMBER_ME_TTL_SEC : STANDARD_TTL_SEC;
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = base64UrlEncode(JSON.stringify({
    sub: cuetUser.id,
    username: cuetUser.username,
    role: cuetUser.role,
    scope: 'cuet',
    iat: nowSec,
    exp: nowSec + ttlSeconds
  }));
  const signature = crypto
    .createHmac('sha256', CUET_TOKEN_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${header}.${payload}.${signature}`;
}

function verifyCuetToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;

  const expectedSig = crypto
    .createHmac('sha256', CUET_TOKEN_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(base64UrlDecode(payload));
    if (parsed.scope !== 'cuet') return null;
    if (parsed.exp && parsed.exp < Math.floor(Date.now() / 1000)) return null;
    if (!['cuet_admin', 'cuet_student'].includes(parsed.role)) return null;
    return parsed;
  } catch (e) {
    return null;
  }
}

function extractTokenCandidates(req) {
  const candidates = [];
  const cuetHeader = req.headers && req.headers['x-cuet-authorization'];
  if (cuetHeader && cuetHeader.startsWith('Bearer ')) {
    candidates.push(cuetHeader.slice(7).trim());
  }
  if (req.query && req.query.cuet_token) {
    candidates.push(String(req.query.cuet_token).trim());
  }
  const authHeader = req.headers && req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    candidates.push(authHeader.slice(7).trim());
  }
  if (req.query && req.query.token) {
    candidates.push(String(req.query.token).trim());
  }
  return candidates.filter(Boolean);
}

/**
 * Resolves `req.cuetUser` from either a CUET session token (`cuet_admin` / `cuet_student`)
 * or a Main App Admin SSO token (`admin` / `super_admin` in `users`).
 */
async function resolveCuetUserFromRequest(req) {
  const tokens = extractTokenCandidates(req);
  if (!tokens.length) return { user: null, reason: 'missing_token' };

  // 1. Try CUET-native tokens first
  for (const tok of tokens) {
    const decoded = verifyCuetToken(tok);
    if (!decoded) continue;

    const cacheKey = `cuet:${decoded.sub}`;
    const cached = cuetUserCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { user: cached.user, reason: 'ok' };
    }

    const cuetRow = await db.get(
      `SELECT id, username, full_name, role, student_id_number, phone, email, status,
              assign_all_subjects, last_visited_subject_id, last_visited_unit_id, last_active_at
       FROM cuet_users WHERE id = $1`,
      [decoded.sub]
    );

    if (!cuetRow) {
      return { user: null, reason: 'not_found' };
    }
    if (cuetRow.status !== 'active') {
      cuetUserCache.delete(cacheKey);
      return { user: null, reason: 'inactive' };
    }

    // Throttled last_active_at heartbeat (at most once per 60s)
    const lastActiveMs = cuetRow.last_active_at ? new Date(cuetRow.last_active_at).getTime() : 0;
    if (!lastActiveMs || Date.now() - lastActiveMs > 60000) {
      db.run(
        `UPDATE cuet_users SET last_active_at = CURRENT_TIMESTAMP WHERE id = $1`,
        [cuetRow.id]
      ).catch(() => {});
    }

    const resolvedUser = {
      id: cuetRow.id,
      identityType: cuetRow.role, // 'cuet_admin' | 'cuet_student'
      sourceTable: 'cuet_users',
      username: cuetRow.username,
      full_name: cuetRow.full_name,
      role: cuetRow.role,
      student_id_number: cuetRow.student_id_number || '',
      phone: cuetRow.phone || '',
      email: cuetRow.email || '',
      status: cuetRow.status,
      assign_all_subjects: Boolean(cuetRow.assign_all_subjects),
      last_visited_subject_id: cuetRow.last_visited_subject_id || null,
      last_visited_unit_id: cuetRow.last_visited_unit_id || null,
      isMainAdmin: false,
      isCuetAdmin: cuetRow.role === 'cuet_admin',
      isStudent: cuetRow.role === 'cuet_student'
    };
    if (cuetUserCache.size > 500) cuetUserCache.clear();
    cuetUserCache.set(cacheKey, { user: resolvedUser, expiresAt: Date.now() + AUTH_CACHE_TTL_MS });
    return { user: resolvedUser, reason: 'ok' };
  }

  // 2. Fallback: Main Application Admin SSO (`users` table admin / super_admin only)
  for (const tok of tokens) {
    const mainDecoded = verifyAuthToken(tok);
    if (!mainDecoded) continue;
    if (!['admin', 'super_admin'].includes(mainDecoded.role)) {
      return { user: null, reason: 'forbidden_hub_role' };
    }

    const mCacheKey = `main:${mainDecoded.sub}`;
    const mCached = cuetUserCache.get(mCacheKey);
    if (mCached && mCached.expiresAt > Date.now()) {
      return { user: mCached.user, reason: 'ok' };
    }

    const mainUser = await db.get(
      `SELECT id, username, full_name, role, is_active
       FROM users WHERE id = $1 AND role IN ('admin', 'super_admin')`,
      [mainDecoded.sub]
    );
    if (!mainUser || mainUser.is_active === false) {
      return { user: null, reason: 'inactive' };
    }

    const resolvedMain = {
      id: mainUser.id,
      identityType: 'main_admin',
      sourceTable: 'users',
      username: mainUser.username,
      full_name: mainUser.full_name || mainUser.username,
      role: 'main_admin',
      mainRole: mainUser.role,
      isMainAdmin: true,
      isCuetAdmin: true,
      isStudent: false
    };
    if (cuetUserCache.size > 500) cuetUserCache.clear();
    cuetUserCache.set(mCacheKey, { user: resolvedMain, expiresAt: Date.now() + AUTH_CACHE_TTL_MS });
    return { user: resolvedMain, reason: 'ok' };
  }

  return { user: null, reason: 'invalid_token' };
}

async function authenticateCuetRequest(req, res, next) {
  if (req.method === 'OPTIONS') return next();
  try {
    const result = await resolveCuetUserFromRequest(req);
    if (!result.user) {
      if (result.reason === 'inactive') {
        return res.status(403).json({
          error: 'Your CUET account has been deactivated. Please contact an administrator.',
          code: 'CUET_ACCOUNT_INACTIVE'
        });
      }
      if (result.reason === 'forbidden_hub_role') {
        return res.status(403).json({
          error: 'You are not authorized for CUET automatic access. Please log in with CUET credentials.',
          code: 'CUET_FORBIDDEN'
        });
      }
      return res.status(401).json({
        error: 'Authentication required. Please log in to CUET Learning Platform.',
        code: 'CUET_UNAUTHORIZED'
      });
    }
    req.cuetUser = result.user;
    return next();
  } catch (err) {
    return res.status(500).json({ error: 'Authentication verification failed.' });
  }
}

function requireCuetAdmin(req, res, next) {
  if (!req.cuetUser || !req.cuetUser.isCuetAdmin) {
    return res.status(403).json({
      error: 'Forbidden: CUET Admin or Main Application Admin permission required.',
      code: 'CUET_ADMIN_REQUIRED'
    });
  }
  return next();
}

function requireMainAdminForCuet(req, res, next) {
  if (!req.cuetUser || !req.cuetUser.isMainAdmin) {
    return res.status(403).json({
      error: 'Forbidden: Main Application Admin permission required.',
      code: 'MAIN_ADMIN_REQUIRED'
    });
  }
  return next();
}

function requireCuetStudent(req, res, next) {
  if (!req.cuetUser || !req.cuetUser.isStudent) {
    return res.status(403).json({
      error: 'Forbidden: Student account required.',
      code: 'CUET_STUDENT_REQUIRED'
    });
  }
  return next();
}

async function getStudentAssignedSubjectIds(studentId, assignAll) {
  if (assignAll) {
    const rows = await db.all(`SELECT id FROM cuet_subjects`);
    return rows.map((r) => r.id);
  }
  const rows = await db.all(
    `SELECT subject_id FROM cuet_student_subjects WHERE student_id = $1`,
    [studentId]
  );
  return rows.map((r) => r.subject_id);
}

async function assertStudentSubjectAccess(student, subjectId, requireEnabled = true) {
  const subject = await db.get(`SELECT * FROM cuet_subjects WHERE id = $1`, [subjectId]);
  if (!subject) {
    return { allowed: false, status: 404, error: 'Subject not found.' };
  }
  if (!student.assign_all_subjects) {
    const link = await db.get(
      `SELECT id FROM cuet_student_subjects WHERE student_id = $1 AND subject_id = $2`,
      [student.id, subject.id]
    );
    if (!link) {
      return { allowed: false, status: 403, error: 'You are not assigned to this subject.' };
    }
  }
  if (requireEnabled && !subject.is_enabled) {
    return { allowed: false, status: 403, error: 'This subject is currently locked by the administrator.' };
  }
  return { allowed: true, subject };
}

async function assertStudentUnitAccess(student, unitId, requireEnabled = true) {
  const row = await db.get(
    `SELECT u.id, u.subject_id, u.unit_number, u.name, u.description, u.sort_order, u.is_enabled,
            s.name AS subject_name, s.slug AS subject_slug, s.description AS subject_description,
            s.sort_order AS subject_sort_order, s.is_enabled AS subject_enabled,
            ${student.assign_all_subjects
              ? 'TRUE'
              : 'EXISTS (SELECT 1 FROM cuet_student_subjects ss WHERE ss.student_id = $2 AND ss.subject_id = s.id)'} AS is_assigned
     FROM cuet_units u
     JOIN cuet_subjects s ON s.id = u.subject_id
     WHERE u.id = $1`,
    student.assign_all_subjects ? [unitId] : [unitId, student.id]
  );
  if (!row) {
    return { allowed: false, status: 404, error: 'Unit not found.' };
  }
  if (!row.is_assigned) {
    return { allowed: false, status: 403, error: 'You are not assigned to this subject.' };
  }
  if (requireEnabled && !row.subject_enabled) {
    return { allowed: false, status: 403, error: 'This subject is currently locked by the administrator.' };
  }
  if (requireEnabled && !row.is_enabled) {
    return { allowed: false, status: 403, error: 'This unit is currently locked by the administrator.' };
  }
  const subject = {
    id: row.subject_id,
    name: row.subject_name,
    slug: row.subject_slug,
    description: row.subject_description,
    sort_order: row.subject_sort_order,
    is_enabled: row.subject_enabled
  };
  const unit = {
    id: row.id,
    subject_id: row.subject_id,
    unit_number: row.unit_number,
    name: row.name,
    description: row.description,
    sort_order: row.sort_order,
    is_enabled: row.is_enabled,
    subject_name: row.subject_name,
    subject_enabled: row.subject_enabled
  };
  return { allowed: true, subject, unit };
}

module.exports = {
  signCuetToken,
  verifyCuetToken,
  resolveCuetUserFromRequest,
  authenticateCuetRequest,
  requireCuetAdmin,
  requireMainAdminForCuet,
  requireCuetStudent,
  getStudentAssignedSubjectIds,
  assertStudentSubjectAccess,
  assertStudentUnitAccess,
  invalidateCuetAuthCache
};
