import { config } from '../config.js';
import { drainLiveEvents } from './runner.js';

/**
 * Nudges the live-event drain shortly after a webhook lands.
 *
 * The webhook handler answers ClickUp immediately — a slow endpoint gets
 * retried and eventually disabled — and this picks the work up a moment later,
 * collapsing a burst of events into one sync.
 *
 * Cloud Run only guarantees CPU during a request, so deploy with CPU always
 * allocated (or min-instances >= 1) if you want this path to be the one that
 * usually fires. The every-minute Cloud Scheduler job is the guaranteed floor
 * either way: if the process is frozen or replaced, the events are still in
 * Postgres and the next scheduled drain applies them.
 */

let pending: NodeJS.Timeout | null = null;

export function scheduleLiveDrain(log?: { error: (obj: unknown, msg: string) => void }): void {
  if (pending) return;

  const delay = config().LIVE_SYNC_DEBOUNCE_MS;
  pending = setTimeout(() => {
    pending = null;
    void drainLiveEvents().catch((err) => {
      log?.error({ err }, 'live drain failed; the scheduled job will retry');
    });
  }, delay);

  // Never hold the process open just for a debounce timer.
  pending.unref?.();
}

/** Test seam. */
export function cancelPendingDrain(): void {
  if (pending) {
    clearTimeout(pending);
    pending = null;
  }
}
