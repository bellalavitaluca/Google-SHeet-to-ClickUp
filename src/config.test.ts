import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const VALID = {
  PUBLIC_URL: 'https://sync.example.com',
  DATABASE_URL: 'postgresql://localhost/db',
  ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
  GOOGLE_PROJECT_ID: 'p',
  ADDON_SERVICE_ACCOUNT_EMAIL: 'a@p.iam.gserviceaccount.com',
  SCHEDULER_TOKEN: '0123456789abcdef',
} as unknown as NodeJS.ProcessEnv;

describe('loadConfig', () => {
  it('accepts a complete environment and applies defaults', () => {
    const config = loadConfig(VALID);
    expect(config.PORT).toBe(8080);
    expect(config.CLICKUP_RATE_LIMIT).toBe(90);
    expect(config.encryptionKey).toHaveLength(32);
    expect(config.clickupOAuthEnabled).toBe(false);
  });

  it('reports every missing variable at once rather than one at a time', () => {
    expect(() => loadConfig({} as NodeJS.ProcessEnv)).toThrow(/PUBLIC_URL[\s\S]*DATABASE_URL/);
  });

  it('rejects an encryption key that is not 32 bytes, and says how to make one', () => {
    const short = { ...VALID, ENCRYPTION_KEY: Buffer.alloc(16).toString('base64') };
    expect(() => loadConfig(short as NodeJS.ProcessEnv)).toThrow(/32 bytes[\s\S]*openssl rand/);
  });

  it('rejects a PUBLIC_URL that is not a URL, since webhooks are built from it', () => {
    expect(() => loadConfig({ ...VALID, PUBLIC_URL: 'sync.example.com' } as NodeJS.ProcessEnv)).toThrow(/PUBLIC_URL/);
  });

  it('turns on ClickUp OAuth only when both halves of the app are present', () => {
    expect(loadConfig({ ...VALID, CLICKUP_CLIENT_ID: 'id' } as NodeJS.ProcessEnv).clickupOAuthEnabled).toBe(false);
    expect(
      loadConfig({ ...VALID, CLICKUP_CLIENT_ID: 'id', CLICKUP_CLIENT_SECRET: 'secret' } as NodeJS.ProcessEnv)
        .clickupOAuthEnabled,
    ).toBe(true);
  });
});
