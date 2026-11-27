import { cleanupEnabled } from '../services/design-retention-rules';
import { runRetentionCleanup } from '../services/design-retention.service';

const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

let running = false;

async function runOnce(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const result = await runRetentionCleanup();
    console.log('[DesignRetention] cleanup finished:', JSON.stringify(result));
  } catch (err) {
    console.error('[DesignRetention] cleanup failed:', err);
  } finally {
    running = false;
  }
}

/**
 * Removes expired design files once a day. Off by default: it does nothing unless DESIGN_RETENTION_CLEANUP_ENABLED is
 * "true". Returns whether it started.
 */
export function startDesignRetentionJob(): boolean {
  if (!cleanupEnabled()) return false;
  void runOnce();
  setInterval(runOnce, CHECK_INTERVAL_MS).unref();
  return true;
}
