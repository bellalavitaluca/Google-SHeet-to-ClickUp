import { OAuth2Client } from 'google-auth-library';
import { config } from '../config.js';
import { AppError } from '../util/errors.js';

/**
 * Two distinct Google identities are in play, and conflating them is the
 * easiest way to get this wrong:
 *
 *  1. The add-on's *request* identity — every call Google makes to this
 *     service carries an ID token signed for our service account. Verifying it
 *     is what stops anyone else POSTing to the endpoint.
 *
 *  2. The *user's* Google access. Card actions get a short-lived user OAuth
 *     token in the event payload, which is enough to read and write the open
 *     spreadsheet. Scheduled and webhook-driven syncs run with no user present,
 *     so they need an offline grant — a refresh token the user hands over once.
 */

/** Scopes the background grant asks for. */
export const BACKGROUND_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.metadata.readonly',
  'https://www.googleapis.com/auth/userinfo.email',
] as const;

const verifier = new OAuth2Client();

export interface AddonCaller {
  serviceAccountEmail: string;
}

/**
 * Verifies the ID token Google attaches to an add-on request.
 *
 * @param authorizationHeader Raw `Authorization` header value.
 */
export async function verifyAddonRequest(authorizationHeader: string | undefined): Promise<AddonCaller> {
  const settings = config();
  const token = (authorizationHeader ?? '').replace(/^Bearer\s+/i, '').trim();
  if (!token) throw new AppError('Missing add-on identity token.', 401);

  let payload;
  try {
    const ticket = await verifier.verifyIdToken({ idToken: token, audience: settings.PUBLIC_URL });
    payload = ticket.getPayload();
  } catch (err) {
    throw new AppError('Add-on identity token failed verification.', 401, true, { cause: err });
  }

  if (!payload?.email || payload.email_verified !== true) {
    throw new AppError('Add-on identity token carries no verified service account.', 401);
  }
  if (payload.email !== settings.ADDON_SERVICE_ACCOUNT_EMAIL) {
    throw new AppError(`Unexpected caller ${payload.email}.`, 403);
  }

  return { serviceAccountEmail: payload.email };
}

function oauthClient(): OAuth2Client {
  const settings = config();
  return new OAuth2Client({
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    redirectUri: `${settings.PUBLIC_URL}/oauth/google/callback`,
  });
}

/** Consent URL for the one-time offline grant that powers background syncs. */
export function backgroundConsentUrl(state: string): string {
  return oauthClient().generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: true,
    scope: [...BACKGROUND_SCOPES],
    state,
  });
}

export async function exchangeBackgroundCode(code: string): Promise<{
  refreshToken: string;
  scopes: string;
  email: string;
}> {
  const client = oauthClient();
  const { tokens } = await client.getToken(code);

  if (!tokens.refresh_token) {
    throw new AppError(
      'Google did not return a refresh token. Revoke the app under your Google account permissions and try again.',
      400,
    );
  }

  client.setCredentials(tokens);
  const info = await client.getTokenInfo(tokens.access_token ?? '');

  return {
    refreshToken: tokens.refresh_token,
    scopes: tokens.scope ?? BACKGROUND_SCOPES.join(' '),
    email: info.email ?? '',
  };
}

/** Mints a short-lived access token from a stored refresh token. */
export async function accessTokenFromRefresh(refreshToken: string): Promise<string> {
  const client = oauthClient();
  client.setCredentials({ refresh_token: refreshToken });
  const { token } = await client.getAccessToken();
  if (!token) {
    throw new AppError('Google refused to refresh the background access token. Re-authorise in the sidebar.', 401);
  }
  return token;
}
