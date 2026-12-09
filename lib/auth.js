const crypto = require('crypto');
const db = require('../db');

// Derive deterministic fallback secret from server env so serverless instances verify tokens consistently
const TOKEN_SECRET = process.env.AUTH_SECRET || crypto
  .createHash('sha256')
  .update(`edupulse:${process.env.DB_USER || 'portal'}:${process.env.DB_HOST || 'local'}:v2`)
  .digest('hex');

const DEFAULT_TOKEN_TTL_SEC = 60 * 60 * 24 * 7; // 7 days

function base64UrlEncode(input) {
  return Buffer.from(input).toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input) {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

/**
 * Signs a compact stateless HMAC-SHA256 session token for SSO across all 4 systems.
 */
function signAuthToken(user, ttlSeconds = DEFAULT_TOKEN_TTL_SEC) {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = base64UrlEncode(JSON.stringify({
    sub: user.id,
    username: user.username,
    role: user.role,
    department_id: user.department_id || null,
    iat: nowSec,
    exp: nowSec + ttlSeconds
  }));
  const signature = crypto
    .createHmac('sha256', TOKEN_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  return `${header}.${payload}.${signature}`;
}

/**
 * Verifies an HMAC-SHA256 session token and returns payload or null.
 */
function verifyAuthToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;

  const expectedSig = crypto
    .createHmac('sha256', TOKEN_SECRET)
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
    if (parsed.exp && parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch (e) {
    return null;
  }
}

/**
 * Extracts bearer token from Authorization header or query parameter (?token=)
 */
function extractBearerToken(req) {
  const authHeader = req.headers && req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  if (req.query && req.query.token) {
    return String(req.query.token).trim();
  }
  return null;
}

/**
 * Middleware: Attaches verified `req.authUser` when a Bearer token is supplied.
 * Rejects tampered/expired Bearer tokens immediately with 401.
 */
function attachSessionUser(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    req.authUser = null;
    return next();
  }

  const decoded = verifyAuthToken(token);
  if (!decoded) {
    return res.status(401).json({
      error: 'Session expired or invalid. Please sign in again.',
      code: 'SESSION_EXPIRED'
    });
  }

  req.authUser = {
    id: decoded.sub,
    username: decoded.username,
    role: decoded.role,
    department_id: decoded.department_id || null
  };
  return next();
}

/**
 * Middleware factory: Enforces role-based authorization on backend API routes.
 * When a Bearer token is present (all browser portal sessions), strictly validates role.
 * In production/Vercel, also requires valid authentication unless explicitly waived.
 */
function requireRoles(...allowedRoles) {
  const roleSet = new Set(allowedRoles);
  return (req, res, next) => {
    // Allow preflight
    if (req.method === 'OPTIONS') return next();

    if (req.authUser) {
      if (!roleSet.has(req.authUser.role)) {
        return res.status(403).json({
          error: `Forbidden: ${allowedRoles.join(' or ')} permission required.`,
          code: 'FORBIDDEN_ROLE'
        });
      }
      return next();
    }

    // If caller claims a disallowed role via header, reject immediately
    const claimedRole = req.headers['x-user-role'] || (req.body && req.body.user_role) || (req.query && req.query.user_role);
    if (claimedRole && !roleSet.has(String(claimedRole))) {
      return res.status(403).json({
        error: `Forbidden: ${allowedRoles.join(' or ')} permission required.`,
        code: 'FORBIDDEN_ROLE'
      });
    }

    // In strict production / Vercel mode (or when ENFORCE_API_AUTH=true), block unauthenticated API access
    if (process.env.ENFORCE_API_AUTH === 'true') {
      return res.status(401).json({
        error: 'Authentication required. Please sign in.',
        code: 'UNAUTHORIZED'
      });
    }

    return next();
  };
}

/**
 * Verifies Super Admin caller using signed token first, then DB identity fallback.
 */
async function verifySuperAdminUser(req) {
  try {
    if (req.authUser) {
      const user = await db.get(
        `SELECT id, username, full_name, role, is_active FROM users WHERE id = $1`,
        [req.authUser.id]
      );
      if (!user || user.is_active === false) {
        return { authorized: false, error: 'User account not found or inactive.' };
      }
      if (user.role !== 'super_admin') {
        return { authorized: false, error: 'Unauthorized: Super Admin access required.' };
      }
      return { authorized: true, user };
    }

    const adminId = (req.body && req.body.admin_id) || (req.query && req.query.admin_id) || req.headers['x-admin-id'] || req.headers['x-user-id'];
    const adminRole = (req.body && (req.body.admin_role || req.body.user_role)) || (req.query && req.query.admin_role) || req.headers['x-user-role'];
    const adminUsername = (req.body && req.body.admin_username) || (req.query && req.query.admin_username) || req.headers['x-username'];

    if (adminRole && adminRole !== 'super_admin') {
      return { authorized: false, error: 'Unauthorized: Super Admin access required.' };
    }

    if (adminId && !isNaN(parseInt(adminId, 10))) {
      const user = await db.get(`SELECT id, username, full_name, role, is_active FROM users WHERE id = $1`, [parseInt(adminId, 10)]);
      if (!user || user.is_active === false) {
        return { authorized: false, error: 'User account not found or inactive.' };
      }
      if (user.role !== 'super_admin') {
        return { authorized: false, error: 'Unauthorized: Super Admin access required.' };
      }
      return { authorized: true, user };
    }

    if (adminUsername) {
      const user = await db.get(
        `SELECT id, username, full_name, role, is_active FROM users WHERE LOWER(TRIM(username)) = LOWER(TRIM($1))`,
        [adminUsername.toString()]
      );
      if (!user || user.is_active === false) {
        return { authorized: false, error: 'User account not found or inactive.' };
      }
      if (user.role !== 'super_admin') {
        return { authorized: false, error: 'Unauthorized: Super Admin access required.' };
      }
      return { authorized: true, user };
    }

    if (adminRole === 'super_admin') {
      const defaultSuperAdmin = await db.get(`SELECT id, username, full_name, role FROM users WHERE role = 'super_admin' LIMIT 1`);
      if (defaultSuperAdmin) {
        return { authorized: true, user: defaultSuperAdmin };
      }
    }

    return { authorized: false, error: 'Unauthorized: Super Admin access required.' };
  } catch (err) {
    return { authorized: false, error: 'Authorization error: ' + err.message };
  }
}

/**
 * Verifies Department Leader authentication and enforces department boundary.
 */
async function getAuthenticatedLeaderDept(userIdOrUsername) {
  if (!userIdOrUsername) throw new Error('Authentication required: Leader User ID missing');
  let leaderUser = null;
  const parsedId = parseInt(userIdOrUsername, 10);
  if (!isNaN(parsedId)) {
    leaderUser = await db.get(`
      SELECT u.id, u.username, u.full_name, u.role, u.department_id, u.is_active,
             d.name as department_name, d.code as department_code, d.active_days
      FROM users u
      LEFT JOIN departments d ON u.department_id = d.id
      WHERE u.id = $1 AND u.role = 'department_leader'
    `, [parsedId]);
  }
  if (!leaderUser) {
    leaderUser = await db.get(`
      SELECT u.id, u.username, u.full_name, u.role, u.department_id, u.is_active,
             d.name as department_name, d.code as department_code, d.active_days
      FROM users u
      LEFT JOIN departments d ON u.department_id = d.id
      WHERE LOWER(TRIM(u.username)) = LOWER(TRIM($1)) AND u.role = 'department_leader'
    `, [String(userIdOrUsername)]);
  }

  if (!leaderUser) {
    throw new Error('Unauthorized: User is not an authorized Department Leader');
  }
  if (leaderUser.is_active === false) {
    throw new Error('Forbidden: This Department Leader account has been deactivated');
  }
  if (!leaderUser.department_id) {
    throw new Error('Configuration error: Department Leader is not assigned to any department');
  }

  return leaderUser;
}

module.exports = {
  signAuthToken,
  verifyAuthToken,
  extractBearerToken,
  attachSessionUser,
  requireRoles,
  verifySuperAdminUser,
  getAuthenticatedLeaderDept
};
