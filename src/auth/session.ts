import { config } from '../config.js';
import { ClickUpClient } from '../clickup/client.js';
import { getConnection, upsertAccount, type AccountRecord, type ConnectionRecord } from '../store/repos.js';
import { queryOne } from '../store/db.js';
import { decryptSecret } from '../util/crypto.js';
import { AppError } from '../util/errors.js';

/**
 * Resolving who a request is for, and building the clients that act on their
 * behalf.
 */

interface CachedUser {
  sub: string;
  email: string;
  expiresAt: number;
}

/**
 * Google's tokeninfo call costs a round trip, and a card interaction fires
 * several actions in a row with the same token. Cache by token for a minute —
 * well inside the token's own lifetime.
 */
const userCache = new Map<string, CachedUser>();
const USER_CACHE_TTL_MS = 60_000;

export async function resolveGoogleUser(userOAuthToken: string): Promise<{ sub: string; email: string }> {
  if (!userOAuthToken) throw new AppError('The add-on request carried no user token.', 401);

  const cached = userCache.get(userOAuthToken);
  if (cached && cached.expiresAt > Date.now()) return { sub: cached.sub, email: cached.email };

  const response = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${userOAuthToken}` },
  });
  if (!response.ok) {
    throw new AppError('Could not identify the Google user from the add-on token.', 401);
  }

  const info = (await response.json()) as { sub?: string; email?: string };
  if (!info.sub || !info.email) throw new AppError('Google returned an incomplete user profile.', 401);

  if (userCache.size > 500) userCache.clear();
  userCache.set(userOAuthToken, { sub: info.sub, email: info.email, expiresAt: Date.now() + USER_CACHE_TTL_MS });
  return { sub: info.sub, email: info.email };
}

export async function accountForToken(userOAuthToken: string): Promise<AccountRecord> {
  const user = await resolveGoogleUser(userOAuthToken);
  return upsertAccount(user.sub, user.email);
}

export interface AccountWithConnection {
  account: AccountRecord;
  connection: ConnectionRecord | null;
}

export async function loadAccountContext(userOAuthToken: string): Promise<AccountWithConnection> {
  const account = await accountForToken(userOAuthToken);
  const connection = await getConnection(account.id);
  return { account, connection };
}

export function clickupClientFor(connection: ConnectionRecord): ClickUpClient {
  const settings = config();
  return new ClickUpClient({
    token: decryptSecret(connection.encrypted_token, settings.encryptionKey),
    tokenType: connection.auth_mode === 'oauth' ? 'oauth' : 'personal',
    rateLimit: settings.CLICKUP_RATE_LIMIT,
  });
}

export function requireConnection(context: AccountWithConnection): ConnectionRecord {
  if (!context.connection) throw new AppError('Connect a ClickUp account first.', 400);
  return context.connection;
}

/** The stored offline grant that lets background jobs act as this user. */
export async function backgroundRefreshToken(accountId: string): Promise<string | null> {
  const row = await queryOne<{ encrypted_refresh_token: string | null }>(
    'select encrypted_refresh_token from accounts where id = $1',
    [accountId],
  );
  if (!row?.encrypted_refresh_token) return null;
  return decryptSecret(row.encrypted_refresh_token, config().encryptionKey);
}

export async function hasBackgroundGrant(accountId: string): Promise<boolean> {
  const row = await queryOne<{ present: boolean }>(
    'select encrypted_refresh_token is not null as present from accounts where id = $1',
    [accountId],
  );
  return Boolean(row?.present);
}
