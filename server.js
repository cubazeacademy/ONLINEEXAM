require('./polyfillDom');
const express = require('express');
const cors = require('cors');
const compression = require('compression');
const path = require('path');
const fs = require('fs');
const { attachSessionUser, requireRoles } = require('./lib/auth');

const app = express();
const PORT = process.env.PORT || 3000;

// High-performance gzip/brotli response compression
app.use(compression({
  level: 6,
  threshold: 1024,
  filter: (req, res) => {
    if (req.headers['x-no-compression']) return false;
    return compression.filter(req, res);
  }
}));

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Fast Static Asset Serving with smart caching headers
app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: 0,
  etag: true,
  lastModified: true,
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    } else if (filePath.endsWith('.pdf') || filePath.includes(`${path.sep}assets${path.sep}`)) {
      res.setHeader('Cache-Control', 'public, max-age=3600');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    }
  }
}));

// System 5: CUET Learning Platform (Completely independent fifth system, lazy-mounted)
app.use('/api/cuet', (req, res, next) => {
  try {
    const cuetRouter = require('./cuet/cuetRoutes');
    return cuetRouter(req, res, next);
  } catch (err) {
    console.error('Failed to load CUET router:', err);
    return res.status(500).json({
      error: 'CUET Learning Platform router failed to load: ' + err.message
    });
  }
});

// Attach authenticated session context for all other /api/* requests (Zero overhead stateless HMAC check)
app.use('/api', attachSessionUser);

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    uptime: process.uptime(),
    timestamp: new Date().toISOString()
  });
});

// =========================================================================
// INDEPENDENT SYSTEM MODULES (Clean Architectural Separation)
// =========================================================================

// Shared Auth & Single Sign-On
app.use('/api/auth', require('./routes/authRoutes'));

// System 1: Online Examination System (Admin + Student)
app.use('/api', require('./routes/examRoutes'));

// System 2: Subject Selection, Teacher Timetable, Observer Duty & Leader Portal
app.use(require('./routes/teachingRoutes'));
app.use(require('./routes/observerRoutes'));
app.use(require('./routes/leaderRoutes'));

// System 3: Schedule Template Creation System (Lazy-mounted)
app.use('/api/schedule', requireRoles('admin', 'super_admin'), (req, res, next) => {
  try {
    const scheduleRouter = require('./scheduleRoutes');
    return scheduleRouter(req, res, next);
  } catch (err) {
    console.error('Failed to load schedule router:', err);
    return res.status(500).json({
      error: 'Schedule system router failed to load: ' + err.message
    });
  }
});

// System 4: Judge Guideline PDF Generator (Lazy-mounted)
app.use('/api/judge-guidelines', requireRoles('admin', 'super_admin'), (req, res, next) => {
  try {
    const judgeRouter = require('./judgeRoutes');
    return judgeRouter(req, res, next);
  } catch (err) {
    console.error('Failed to load judge guidelines router:', err);
    return res.status(500).json({
      error: 'Judge Guidelines router failed to load: ' + err.message
    });
  }
});

// Serverless-safe streaming for generated schedule PDFs
app.get('/uploads/generated_schedules/:fileName', (req, res) => {
  try {
    const fileName = path.basename(req.params.fileName);
    const diskPath = path.join(__dirname, 'public', 'uploads', 'generated_schedules', fileName);
    if (fs.existsSync(diskPath)) {
      return res.sendFile(diskPath);
    }
    const schedulePdfEngine = require('./schedulePdfEngine');
    const buffer = schedulePdfEngine.getPdfBuffer(fileName);
    if (buffer) {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
      return res.send(buffer);
    }
  } catch (e) {
    console.error('Error streaming PDF:', e);
  }
  res.status(404).send('Schedule PDF not found.');
});

// System 5 SPA entry: /cuet & /cuet/* (Direct URL access & refresh support)
app.get(['/cuet', '/cuet/*'], (req, res) => {
  const candidates = [
    path.join(__dirname, 'public', 'cuet.html'),
    path.join(process.cwd(), 'public', 'cuet.html')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      return res.sendFile(c);
    }
  }
  return res.status(404).send('cuet.html not found');
});

// Fallback to index.html for SPA routing with multi-path resolution
app.get('*', (req, res) => {
  const candidates = [
    path.join(__dirname, 'public', 'index.html'),
    path.join(process.cwd(), 'public', 'index.html'),
    path.join(__dirname, 'index.html')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      return res.sendFile(c);
    }
  }
  res.status(404).send('index.html not found');
});

// Global error handler
app.use((err, req, res, next) => {
  console.error('Server unhandled error:', err);
  if (!res.headersSent) {
    res.status(500).json({ error: err.message || 'Internal Server Error' });
  }
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`=================================================`);
    console.log(` Academic Portal Server running on port ${PORT}`);
    console.log(` Connected to Supabase PostgreSQL Database`);
    console.log(` Access portal at: http://localhost:${PORT}`);
    console.log(`=================================================`);
  });
}

module.exports = app;
