import { syncPendingDesigns } from '../services/design-drive-sync.service';

const CHECK_INTERVAL_MS = 5 * 60 * 1000;

let running = false;

async function runOnce(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const { synced, failed } = await syncPendingDesigns();
    if (synced > 0 || failed > 0) console.log(`Design copies to Google Drive: ${synced} done, ${failed} to retry`);
  } finally {
    running = false;
  }
}

/** Retries submitted designs that are not in Google Drive yet. Checks every five minutes. */
export function startDesignDriveSyncJob(): void {
  void runOnce();
  setInterval(runOnce, CHECK_INTERVAL_MS).unref();
}
