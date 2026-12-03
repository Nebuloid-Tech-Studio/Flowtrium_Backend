import { clearReviewCacheAfterWrites } from './middlewares/review-cache.middleware';
import 'reflect-metadata';
import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import path from 'path';
import cors from 'cors';
import sequelize from './config/database';
import { prepareSchema } from './config/schema-startup';
import routes from './routes';
import { getStaticMountDirectory, LocalStorageProvider } from './services/storage.service';
import { sendError } from './utils/response';
import { draftUploadGuard } from './middlewares/draft-upload-guard';

const app = express();

// Nginx on the same server forwards requests from loopback; trusting only loopback gives rate limits the real
// client IP while preventing clients connecting directly from spoofing X-Forwarded-For.
app.set('trust proxy', 'loopback');
const PORT = process.env.PORT || 4000;

app.use(cors());
// WorkZen webhooks are signed over the raw body, so that route keeps the bytes before JSON parsing.
app.use('/api/integrations/workzen/webhook', express.raw({ type: '*/*', limit: '1mb' }));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

const staticDir = getStaticMountDirectory();
// Profile photos and logos always use local storage, including when task files use Drive.
const imageRoot = new LocalStorageProvider().rootDir;
for (const folder of ['avatars', 'logos']) {
  app.use(`/api/public-images/${folder}`, express.static(path.join(imageRoot, folder)));
}
if (staticDir) {
  app.use('/uploads', draftUploadGuard, express.static(staticDir));
}

// API answers change all the time; browsers must always ask again rather than reuse a stored copy.
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
// Every successful write clears its organization's cached review counts, so they reflect the change at once.
app.use('/api', clearReviewCacheAfterWrites);
app.use('/api', routes);

app.use((_req, res) => {
  sendError(res, 'Route not found', 404);
});

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('Unhandled error:', err);
  sendError(res, 'Internal server error', 500);
});

async function start(): Promise<void> {
  try {
    await sequelize.authenticate();
    console.log('Database connected');

    await prepareSchema(sequelize);
    const { bootstrapData } = await import('./bootstrap');
    await bootstrapData();
    const { syncSuperAdmin } = await import('./bootstrap');
    await syncSuperAdmin();
    const { ensureAssignedTaskStatus } = await import('./services/task-status.service');
    const addedAssigned = await ensureAssignedTaskStatus();
    if (addedAssigned > 0) console.log(`Added the "Assigned" task status to ${addedAssigned} organization(s)`);

    const { startDeletionJob } = await import('./jobs/deletion.job');
    startDeletionJob();
    const { startReminderJob } = await import('./jobs/reminder.job');
    startReminderJob();
    const { startDesignDriveSyncJob } = await import('./jobs/design-drive-sync.job');
    startDesignDriveSyncJob();
    // Does nothing unless DESIGN_RETENTION_CLEANUP_ENABLED is "true".
    const { startDesignRetentionJob } = await import('./jobs/design-retention.job');
    startDesignRetentionJob();
    const { startWorkzenLiveScreensJob } = await import('./jobs/workzen-live-screens.job');
    startWorkzenLiveScreensJob();

    app.listen(PORT, () => {
      console.log(`Server running on http://localhost:${PORT}`);
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

start();

export default app;
