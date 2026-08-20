import { z } from 'zod';

/**
 * Environment configuration, validated once at boot.
 *
 * Anything missing or malformed fails the process immediately rather than
 * surfacing as a confusing 500 on the first request that happens to need it.
 */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(8080),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  /** Public HTTPS base URL of this service. ClickUp webhooks point here. */
  PUBLIC_URL: z.string().url(),

  DATABASE_URL: z.string().min(1),
  DATABASE_SSL: z.enum(['require', 'disable']).default('require'),

  /**
   * 32 random bytes, base64. Encrypts ClickUp tokens at rest.
   * Generate with: openssl rand -base64 32
   */
  ENCRYPTION_KEY: z.string().min(1),

  /**
   * Google Cloud project number/id that owns the add-on deployment. Incoming
   * add-on requests carry an ID token issued to this project's service
   * account; we refuse anything else.
   */
  GOOGLE_PROJECT_ID: z.string().min(1),
  ADDON_SERVICE_ACCOUNT_EMAIL: z.string().email(),

  /** Shared secret Cloud Scheduler presents when calling the job endpoints. */
  SCHEDULER_TOKEN: z.string().min(16),

  /** ClickUp OAuth app. Only needed for the multi-tenant/public mode. */
  CLICKUP_CLIENT_ID: z.string().optional(),
  CLICKUP_CLIENT_SECRET: z.string().optional(),

  /** Self-throttle below ClickUp's 100 req/min per token. */
  CLICKUP_RATE_LIMIT: z.coerce.number().int().positive().default(90),

  /** How often a two-way sync checks the spreadsheet for hand edits. */
  SHEET_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(120_000),

  /** Coalescing window for bursts of ClickUp webhook events, milliseconds. */
  LIVE_SYNC_DEBOUNCE_MS: z.coerce.number().int().nonnegative().default(4_000),
});

export type Config = z.infer<typeof schema> & {
  encryptionKey: Buffer;
  clickupOAuthEnabled: boolean;
};

let cached: Config | null = null;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }

  const encryptionKey = Buffer.from(parsed.data.ENCRYPTION_KEY, 'base64');
  if (encryptionKey.length !== 32) {
    throw new Error(
      `ENCRYPTION_KEY must decode to exactly 32 bytes, got ${encryptionKey.length}. ` +
        'Generate one with: openssl rand -base64 32',
    );
  }

  return {
    ...parsed.data,
    encryptionKey,
    clickupOAuthEnabled: Boolean(parsed.data.CLICKUP_CLIENT_ID && parsed.data.CLICKUP_CLIENT_SECRET),
  };
}

export function config(): Config {
  if (!cached) cached = loadConfig();
  return cached;
}

/** Test seam: swap in a config without touching process.env. */
export function setConfigForTesting(value: Config | null): void {
  cached = value;
}
