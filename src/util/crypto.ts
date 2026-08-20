import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';

/**
 * Authenticated encryption for third-party tokens at rest.
 *
 * AES-256-GCM. The stored form is `v1.<iv>.<tag>.<ciphertext>`, all base64url,
 * so a stored value carries its own version and can be rotated later without
 * guessing at the format.
 */
const VERSION = 'v1';
const IV_BYTES = 12;

export function encryptSecret(plaintext: string, key: Buffer): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, b64(iv), b64(tag), b64(ciphertext)].join('.');
}

export function decryptSecret(stored: string, key: Buffer): string {
  const parts = stored.split('.');
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error('Stored secret is not in the expected v1 format.');
  }
  const [, ivPart, tagPart, cipherPart] = parts as [string, string, string, string];
  const decipher = createDecipheriv('aes-256-gcm', key, unb64(ivPart));
  decipher.setAuthTag(unb64(tagPart));
  return Buffer.concat([decipher.update(unb64(cipherPart)), decipher.final()]).toString('utf8');
}

/**
 * Constant-time comparison of a ClickUp webhook signature.
 *
 * ClickUp signs the raw request body with the webhook's secret and sends the
 * hex digest in `X-Signature`. Verifying it is the thing an Apps Script
 * deployment cannot do, because it never sees request headers.
 */
export function verifyWebhookSignature(rawBody: string, signature: string, secret: string): boolean {
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  const given = signature.trim().toLowerCase();
  if (given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(given, 'utf8'));
}

/** Constant-time comparison for shared secrets presented in a header. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

function b64(buf: Buffer): string {
  return buf.toString('base64url');
}

function unb64(value: string): Buffer {
  return Buffer.from(value, 'base64url');
}
