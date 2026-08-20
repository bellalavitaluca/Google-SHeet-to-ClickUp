import type { ClickUpClient } from '../clickup/client.js';
import { LIVE_SYNC_EVENTS } from '../clickup/client.js';
import { config } from '../config.js';
import {
  deleteWebhookForSync,
  getWebhookForSync,
  saveWebhook,
  updateSync,
  type SyncRecord,
} from '../store/repos.js';
import { randomToken } from '../util/crypto.js';
import { AppError } from '../util/errors.js';

/**
 * Live sync: a real ClickUp webhook pointed at this service.
 *
 * This is the piece an Apps Script deployment cannot do properly. Apps Script
 * never sees request headers, so it cannot check ClickUp's `X-Signature` HMAC
 * and has to fall back to a secret in the URL plus polling. Here the signature
 * is verified on every delivery, and the event is applied straight away.
 */

export async function enableLiveSync(sync: SyncRecord, client: ClickUpClient, teamId: string): Promise<void> {
  await disableLiveSync(sync, client).catch(() => undefined);

  const settings = config();
  const endpoint = `${settings.PUBLIC_URL}/webhooks/clickup/${sync.id}`;

  const created = await client.createWebhook(teamId, {
    endpoint,
    events: [...LIVE_SYNC_EVENTS],
    ...(sync.kind === 'list' ? { list_id: sync.source_id } : sync.target_list_id ? { list_id: sync.target_list_id } : {}),
  });

  const webhookId = created.id ?? created.webhook?.id;
  // ClickUp mints the signing secret; it is returned once, at creation.
  const secret = created.webhook?.secret ?? created.secret;

  if (!webhookId) throw new AppError('ClickUp did not return a webhook id.', 502);
  if (!secret) {
    await client.deleteWebhook(webhookId).catch(() => undefined);
    throw new AppError(
      'ClickUp did not return a webhook signing secret, so deliveries could not be verified. Live sync not enabled.',
      502,
    );
  }

  await saveWebhook({
    sync_id: sync.id,
    clickup_webhook_id: webhookId,
    secret,
    endpoint,
  });
  await updateSync(sync.id, { liveSync: true });
}

export async function disableLiveSync(sync: SyncRecord, client: ClickUpClient): Promise<void> {
  const existing = await getWebhookForSync(sync.id);
  if (existing) {
    await client.deleteWebhook(existing.clickup_webhook_id).catch(() => undefined);
    await deleteWebhookForSync(sync.id);
  }
  await updateSync(sync.id, { liveSync: false });
}

/** Unused for now, but keeps the secret generator in one place. */
export function newEndpointSecret(): string {
  return randomToken(24);
}
