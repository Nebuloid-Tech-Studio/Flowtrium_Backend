import { purgeDueDeletions } from '../services/deletion.service';

const CHECK_INTERVAL_MS = 60 * 60 * 1000;

async function runOnce(): Promise<void> {
  try {
    await purgeDueDeletions();
  } catch (err) {
    console.error('Scheduled deletion job failed:', err);
  }
}

/** Permanently deletes organizations and users whose 30-day grace period has ended. Runs hourly. */
export function startDeletionJob(): void {
  void runOnce();
  setInterval(runOnce, CHECK_INTERVAL_MS).unref();
}
