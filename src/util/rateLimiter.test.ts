import { describe, expect, it } from 'vitest';
import { RateLimiter } from './rateLimiter.js';

describe('RateLimiter', () => {
  it('lets a burst through up to the limit without waiting', async () => {
    let clock = 0;
    const waits: number[] = [];
    const limiter = new RateLimiter(3, 60_000, () => clock, async (ms) => {
      waits.push(ms);
      clock += ms;
    });

    for (let i = 0; i < 3; i++) await limiter.acquire();
    expect(waits).toEqual([]);
  });

  it('waits only until the oldest call leaves the window', async () => {
    let clock = 0;
    const waits: number[] = [];
    const limiter = new RateLimiter(2, 60_000, () => clock, async (ms) => {
      waits.push(ms);
      clock += ms;
    });

    await limiter.acquire(); // t=0
    clock = 10_000;
    await limiter.acquire(); // t=10s
    clock = 20_000;
    await limiter.acquire(); // full: must wait for the t=0 call to age out

    expect(waits).toEqual([40_050]);
  });

  it('keeps admitting calls as the window slides forward', async () => {
    let clock = 0;
    const limiter = new RateLimiter(2, 1_000, () => clock, async (ms) => {
      clock += ms;
    });

    await limiter.acquire();
    await limiter.acquire();
    clock += 1_000;
    await limiter.acquire();
    expect(clock).toBe(1_000); // no extra waiting was needed
  });
});
