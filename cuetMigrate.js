/**
 * Standalone CUET Learning Platform Database Migration Runner
 * Safe & non-destructive: creates only cuet_* tables, indexes, and initial subjects (MSW, Applied Psychology).
 */
require('dotenv').config();
const db = require('./db');
const { applyCuetMigrations } = require('./cuet/cuetSchema');

(async () => {
  const t0 = Date.now();
  try {
    console.log('🚀 Running CUET Learning Platform database migrations...');
    await applyCuetMigrations();

    const subjects = await db.all(`SELECT id, name, slug, sort_order, is_enabled FROM cuet_subjects ORDER BY sort_order ASC, id ASC`);
    console.log('✅ CUET tables, indexes, and RLS enabled successfully in', Date.now() - t0, 'ms.');
    console.log('📚 Initial CUET Subjects:', subjects);
    await db.pool.end();
    process.exit(0);
  } catch (err) {
    console.error('❌ CUET migration failed:', err);
    await db.pool.end().catch(() => {});
    process.exit(1);
  }
})();
