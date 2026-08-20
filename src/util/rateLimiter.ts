/**
 * Sliding-window rate limiter.
 *
 * ClickUp allows 100 requests per minute per token. This keeps a client under
 * that ceiling by waiting rather than failing. It is per-process, so several
 * Cloud Run instances hitting the same ClickUp token can still collectively
 * exceed the limit — the client's 429 backoff is what covers that case.
 */
export class RateLimiter {
  private readonly timestamps: number[] = [];

  constructor(
    private readonly maxPerWindow: number,
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = defaultSleep,
  ) {}

  async acquire(): Promise<void> {
    for (;;) {
      const now = this.now();
      while (this.timestamps.length > 0 && now - (this.timestamps[0] as number) >= this.windowMs) {
        this.timestamps.shift();
      }
      if (this.timestamps.length < this.maxPerWindow) {
        this.timestamps.push(now);
        return;
      }
      const oldest = this.timestamps[0] as number;
      await this.sleep(this.windowMs - (now - oldest) + 50);
    }
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
