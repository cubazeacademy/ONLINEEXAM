require('dotenv').config();
const { Pool } = require('pg');

const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.SUPABASE_DB_URL;

const poolConfig = connectionString
  ? {
      connectionString,
      ssl: { rejectUnauthorized: false }
    }
  : {
      host: process.env.DB_HOST || 'aws-0-ap-south-1.pooler.supabase.com',
      port: parseInt(process.env.DB_PORT || '5432', 10),
      database: process.env.DB_NAME || 'postgres',
      user: process.env.DB_USER || 'postgres.pqbdbjapmdskaziotrlk',
      password: process.env.DB_PASSWORD || 'Sinan@123@@',
      ssl: { rejectUnauthorized: false }
    };

const pool = new Pool({
  ...poolConfig,
  // Serverless functions scale horizontally across instances; keep per-instance pool compact
  max: parseInt(process.env.DB_POOL_MAX || (isServerless ? '5' : '10'), 10),
  idleTimeoutMillis: isServerless ? 10000 : 30000,
  connectionTimeoutMillis: 8000,
  statement_timeout: 25000,
  allowExitOnIdle: isServerless
});

pool.on('error', (err) => {
  console.error('Unexpected PostgreSQL idle client error:', err.message);
});

// Helper for single queries
async function query(text, params = []) {
  return await pool.query(text, params);
}

async function get(text, params = []) {
  const res = await pool.query(text, params);
  return res.rows[0] || null;
}

async function all(text, params = []) {
  const res = await pool.query(text, params);
  return res.rows;
}

async function run(text, params = []) {
  const res = await pool.query(text, params);
  return {
    rowCount: res.rowCount,
    rows: res.rows,
    lastInsertRowid: res.rows[0] ? (res.rows[0].id || res.rows[0].question_id) : null
  };
}

/**
 * Executes a callback inside an explicit PostgreSQL transaction (BEGIN/COMMIT/ROLLBACK)
 * with guaranteed client release and clean rollback on error.
 */
async function transaction(callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const tx = {
      query: (text, params = []) => client.query(text, params),
      get: async (text, params = []) => {
        const res = await client.query(text, params);
        return res.rows[0] || null;
      },
      all: async (text, params = []) => {
        const res = await client.query(text, params);
        return res.rows;
      },
      run: async (text, params = []) => {
        const res = await client.query(text, params);
        return {
          rowCount: res.rowCount,
          rows: res.rows,
          lastInsertRowid: res.rows[0] ? (res.rows[0].id || res.rows[0].question_id) : null
        };
      }
    };
    const result = await callback(tx);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rbErr) {
      console.error('Transaction rollback error:', rbErr.message);
    }
    throw err;
  } finally {
    client.release();
  }
}

// Lightweight startup hook - schema & indexes are managed via migrate.js
async function initDb() {
  return true;
}

module.exports = {
  pool,
  query,
  get,
  all,
  run,
  transaction,
  initDb
};
