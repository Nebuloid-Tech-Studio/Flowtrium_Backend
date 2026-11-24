import { liveScreensRevalidateMs } from '../config/workzen-live.config';
import { runLiveScreensMaintenance } from '../services/workzen-live.service';

/** Stop function that also lets a caller wait for the pass that is running. */
export type LiveScreensJobHandle = (() => void) & { idle: () => Promise<void> };

/**
 * Keeps live screens honest on a fixed timer, with no request needed. Every pass re-checks each linked Owner and
 * each running session against Flowtrium's current state (role, licence, Tracking access, connection, scope, the
 * feature switch) and delivers any withdrawal or stop that WorkZen has not accepted yet.
 *
 * The interval is WORKZEN_LIVE_SCREENS_REVALIDATE_SECONDS (default 10, hard maximum 15), so Flowtrium notices a
 * revocation within that time and tells WorkZen straight away. It runs even while the feature is switched off, so
 * that turning the switch off withdraws everything that was open.
 */
export function startWorkzenLiveScreensJob(intervalMs: number = liveScreensRevalidateMs()): LiveScreensJobHandle {
  let running = false;
  let current: Promise<unknown> = Promise.resolve();

  const run = () => {
    if (running) return;
    running = true;
    current = runLiveScreensMaintenance()
      .catch((err) => {
        console.error(`[WorkZen live] maintenance failed: ${err instanceof Error ? err.name : 'error'}`);
      })
      .finally(() => {
        running = false;
      });
  };

  run();
  const timer = setInterval(run, intervalMs);
  timer.unref();

  const stop = (() => clearInterval(timer)) as LiveScreensJobHandle;
  stop.idle = async () => {
    await current;
  };
  return stop;
}
