import express from 'express';
import cors from 'cors';
import { env } from './config/env';
import { getDb } from './models/database';
import { startScheduler, stopScheduler } from './jobs/scheduler';
import { syncPunches } from './jobs/sync-punches';
import { startSlackBot } from './slack/bot';
import { authAdmin } from './middleware/auth';

// Routes
import employeesRouter from './routes/employees';
import leadersRouter from './routes/leaders';
import recordsRouter from './routes/records';
import justificationsRouter from './routes/justifications';
import punchAdjustmentsRouter from './routes/punch-adjustments';
import adminRouter from './routes/admin';
import authRouter from './routes/auth';
import holidaysRouter from './routes/holidays';
import reportsRouter from './routes/reports';
import vacationsRouter from './routes/vacations';
import vacationSchedulesRouter from './routes/vacation-schedules';
import folgasRouter from './routes/folgas';
import medicalCertificatesRouter from './routes/medical-certificates';

const app = express();

// Trust proxy (needed for rate limiting behind Render's proxy)
app.set('trust proxy', 1);

// Middleware
app.use(cors({
  origin: env.FRONTEND_URL ? env.FRONTEND_URL.split(',') : '*',
  credentials: true,
}));
app.use(express.json());

// API Routes
app.use('/api/auth', authRouter);
app.use('/api/employees', employeesRouter);
app.use('/api/leaders', leadersRouter);
app.use('/api/records', recordsRouter);
app.use('/api/justifications', justificationsRouter);
app.use('/api/punch-adjustments', punchAdjustmentsRouter);
// Admin routes edit/export/delete data — admin JWT (RH login) required
app.use('/api/admin', authAdmin, adminRouter);
app.use('/api/holidays', holidaysRouter);
app.use('/api/reports', reportsRouter);
app.use('/api/vacations', vacationsRouter);
app.use('/api/vacation-schedules', vacationSchedulesRouter);
app.use('/api/folgas', folgasRouter);
// Atestados: RH or gestor login required (checked inside the router)
app.use('/api/medical-certificates', medicalCertificatesRouter);

// Health check
app.get('/api/health', (_req, res) => {
  // commit: which deploy is live (Render sets RENDER_GIT_COMMIT), to confirm a push went out
  res.json({ status: 'ok', timestamp: new Date().toISOString(), commit: process.env.RENDER_GIT_COMMIT?.slice(0, 7) ?? null });
});

async function start(): Promise<void> {
  // Initialize Firestore connection
  getDb();
  console.log('[db] Firestore initialized');

  // Start Express server
  const port = parseInt(env.PORT, 10);
  app.listen(port, () => {
    console.log(`[server] Running on http://localhost:${port}`);
  });

  // Start cron jobs
  startScheduler();

  // Run immediate sync on startup (server may have been sleeping)
  syncPunches().catch(err => console.error('[startup] Initial sync failed:', err));

  // Start Slack bot (only if tokens are configured)
  if (env.SLACK_BOT_TOKEN && env.SLACK_BOT_TOKEN.startsWith('xoxb-')) {
    try {
      await startSlackBot();
    } catch (error) {
      console.error('[slack] Failed to start bot (will continue without Slack):', error);
    }
  } else {
    console.log('[slack] Bot disabled — no valid tokens configured');
  }
}

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\n[server] Shutting down...');
  stopScheduler();
  process.exit(0);
});

process.on('SIGTERM', () => {
  stopScheduler();
  process.exit(0);
});

start().catch((error) => {
  console.error('[server] Failed to start:', error);
  process.exit(1);
});
