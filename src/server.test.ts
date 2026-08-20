import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { loadConfig, setConfigForTesting } from './config.js';
import { buildServer } from './server.js';

/**
 * Boots the real server with a throwaway config and checks the guards on every
 * externally reachable route. No database is touched: each of these requests is
 * rejected before any handler runs.
 */

const ENV = {
  NODE_ENV: 'test',
  PUBLIC_URL: 'https://sync.example.com',
  DATABASE_URL: 'postgresql://localhost/unused',
  ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  GOOGLE_PROJECT_ID: 'test-project',
  ADDON_SERVICE_ACCOUNT_EMAIL: 'addon@test-project.iam.gserviceaccount.com',
  SCHEDULER_TOKEN: 'scheduler-token-that-is-long-enough',
  LOG_LEVEL: 'fatal' as const,
};

let app: FastifyInstance;

beforeAll(async () => {
  setConfigForTesting(loadConfig(ENV as unknown as NodeJS.ProcessEnv));
  app = buildServer();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  setConfigForTesting(null);
});

describe('health', () => {
  it('answers /healthz without needing the database', async () => {
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ ok: true });
  });
});

describe('add-on endpoints', () => {
  it('refuses a request with no Google identity token', async () => {
    const response = await app.inject({ method: 'POST', url: '/addon/action', payload: {} });
    expect(response.statusCode).toBe(401);
  });

  it('refuses a token that is not a valid Google ID token', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/addon/homepage',
      headers: { authorization: 'Bearer not-a-real-token' },
      payload: {},
    });
    expect(response.statusCode).toBe(401);
  });
});

describe('job endpoints', () => {
  it('refuses a missing scheduler token', async () => {
    const response = await app.inject({ method: 'POST', url: '/jobs/run-due' });
    expect(response.statusCode).toBe(401);
  });

  it('refuses a wrong scheduler token', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/jobs/run-due',
      headers: { 'x-scheduler-token': 'wrong' },
    });
    expect(response.statusCode).toBe(401);
  });

  it('rejects an unknown job name even with a good token', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/jobs/definitely-not-a-job',
      headers: { 'x-scheduler-token': ENV.SCHEDULER_TOKEN },
    });
    expect(response.statusCode).toBe(404);
  });
});

describe('oauth callback', () => {
  it('asks for a code and state rather than throwing', async () => {
    const response = await app.inject({ method: 'GET', url: '/oauth/google/callback' });
    expect(response.statusCode).toBe(400);
    expect(response.body).toContain('Missing code or state');
  });

  it('reports a cancelled consent screen back to the user', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/oauth/google/callback?error=access_denied',
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('Authorisation cancelled');
  });
});
