import { createHmac, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, randomToken, safeEqual, verifyWebhookSignature } from './crypto.js';

const key = randomBytes(32);

describe('secret encryption', () => {
  it('round-trips a token', () => {
    const token = 'pk_12345_ABCDEFGHIJKLMNOP';
    expect(decryptSecret(encryptSecret(token, key), key)).toBe(token);
  });

  it('produces a different ciphertext every time, so equal tokens are not linkable', () => {
    const a = encryptSecret('same', key);
    const b = encryptSecret('same', key);
    expect(a).not.toBe(b);
    expect(decryptSecret(a, key)).toBe(decryptSecret(b, key));
  });

  it('refuses a ciphertext that has been tampered with', () => {
    const stored = encryptSecret('pk_secret', key);
    const parts = stored.split('.');
    const flipped = Buffer.from(parts[3] as string, 'base64url');
    flipped[0] = (flipped[0] ?? 0) ^ 0xff;
    parts[3] = flipped.toString('base64url');

    expect(() => decryptSecret(parts.join('.'), key)).toThrow();
  });

  it('refuses a ciphertext encrypted under a different key', () => {
    const stored = encryptSecret('pk_secret', key);
    expect(() => decryptSecret(stored, randomBytes(32))).toThrow();
  });

  it('rejects anything that is not the versioned format', () => {
    expect(() => decryptSecret('pk_plaintext_token', key)).toThrow(/v1 format/);
    expect(() => decryptSecret('v2.a.b.c', key)).toThrow(/v1 format/);
  });

  it('carries a version tag so the format can be rotated later', () => {
    expect(encryptSecret('x', key).startsWith('v1.')).toBe(true);
  });
});

describe('ClickUp webhook signatures', () => {
  const secret = 'webhook-signing-secret';
  const body = JSON.stringify({ event: 'taskUpdated', task_id: 'abc123' });
  const signature = createHmac('sha256', secret).update(body, 'utf8').digest('hex');

  it('accepts a signature over the exact bytes ClickUp sent', () => {
    expect(verifyWebhookSignature(body, signature, secret)).toBe(true);
  });

  it('is case-insensitive about the hex digest', () => {
    expect(verifyWebhookSignature(body, signature.toUpperCase(), secret)).toBe(true);
  });

  it('rejects a body that was altered in transit', () => {
    const tampered = JSON.stringify({ event: 'taskUpdated', task_id: 'someone-elses-task' });
    expect(verifyWebhookSignature(tampered, signature, secret)).toBe(false);
  });

  it('rejects a signature made with the wrong secret', () => {
    const forged = createHmac('sha256', 'guessed').update(body, 'utf8').digest('hex');
    expect(verifyWebhookSignature(body, forged, secret)).toBe(false);
  });

  it('rejects an empty or short signature without throwing', () => {
    expect(verifyWebhookSignature(body, '', secret)).toBe(false);
    expect(verifyWebhookSignature(body, 'abc', secret)).toBe(false);
  });

  it('ignores surrounding whitespace from the header', () => {
    expect(verifyWebhookSignature(body, `  ${signature}  `, secret)).toBe(true);
  });
});

describe('safeEqual', () => {
  it('compares equal strings as equal and unequal ones as not', () => {
    expect(safeEqual('token', 'token')).toBe(true);
    expect(safeEqual('token', 'other')).toBe(false);
    expect(safeEqual('token', 'token-longer')).toBe(false);
    expect(safeEqual('', '')).toBe(true);
  });
});

describe('randomToken', () => {
  it('produces distinct URL-safe tokens', () => {
    const tokens = new Set(Array.from({ length: 50 }, () => randomToken(16)));
    expect(tokens.size).toBe(50);
    for (const token of tokens) expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});
