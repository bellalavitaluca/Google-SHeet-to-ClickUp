import Fastify, { type FastifyInstance } from 'fastify';
import { config } from './config.js';
import { handleAddonEvent } from './addon/actions.js';
import { setActionEndpoint } from './addon/ui.js';
import type { AddonEvent } from './addon/event.js';
import { verifyAddonRequest, backgroundConsentUrl, exchangeBackgroundCode } from './auth/googleAuth.js';
import { drainLiveEvents, pollEditedSheets, runDueSyncs } from './jobs/runner.js';
import { scheduleLiveDrain } from './jobs/liveKick.js';
import { enqueueLiveEvent, getWebhookForSync, getSync } from './store/repos.js';
import { query } from './store/db.js';
import { encryptSecret, safeEqual, verifyWebhookSignature } from './util/crypto.js';
import { AppError, errorMessage } from './util/errors.js';
import type { ClickUpWebhookEvent } from './clickup/types.js';

export function buildServer(): FastifyInstance {
  const settings = config();
  setActionEndpoint(`${settings.PUBLIC_URL}/addon/action`);

  const app = Fastify({
    logger: { level: settings.LOG_LEVEL },
    // ClickUp signs the exact bytes it sent, so the raw body has to survive
    // parsing intact for the HMAC to check out.
    bodyLimit: 5 * 1024 * 1024,
  });

  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    (request as { rawBody?: string }).rawBody = body as string;
    try {
      done(null, body === '' ? {} : JSON.parse(body as string));
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  app.get('/healthz', async () => ({ ok: true, version: process.env.npm_package_version ?? 'dev' }));

  app.get('/readyz', async (_request, reply) => {
    try {
      await query('select 1');
      return { ok: true };
    } catch (err) {
      return reply.status(503).send({ ok: false, error: errorMessage(err) });
    }
  });

  // ---- add-on ---------------------------------------------------------------

  /**
   * Both the homepage trigger and every card action land here. Google signs
   * each request with an ID token for the add-on's service account; anything
   * that fails that check never reaches a handler.
   */
  for (const path of ['/addon/homepage', '/addon/action']) {
    app.post(path, async (request, reply) => {
      try {
        await verifyAddonRequest(request.headers.authorization);
      } catch (err) {
        const status = err instanceof AppError ? err.status : 401;
        return reply.status(status).send({ error: errorMessage(err) });
      }

      const event = request.body as AddonEvent;
      return handleAddonEvent(event);
    });
  }

  // ---- ClickUp webhooks -----------------------------------------------------

  /**
   * Live sync delivery. The handler stays tiny: verify, enqueue, 200. ClickUp
   * retries slow endpoints and eventually disables them, so the sync itself
   * happens on the drain job a moment later.
   */
  app.post<{ Params: { syncId: string } }>('/webhooks/clickup/:syncId', async (request, reply) => {
    const { syncId } = request.params;
    const webhook = await getWebhookForSync(syncId);
    if (!webhook) return reply.status(404).send({ ok: false });

    const signature = request.headers['x-signature'];
    const rawBody = (request as { rawBody?: string }).rawBody ?? '';

    if (typeof signature !== 'string' || !verifyWebhookSignature(rawBody, signature, webhook.secret)) {
      request.log.warn({ syncId }, 'rejected a ClickUp webhook with a bad signature');
      return reply.status(401).send({ ok: false });
    }

    const event = request.body as ClickUpWebhookEvent;
    await enqueueLiveEvent(syncId, event.task_id ?? null, event.event ?? 'unknown');
    scheduleLiveDrain(request.log);
    return { ok: true };
  });

  // ---- Google offline grant --------------------------------------------------

  app.get<{ Querystring: { state?: string } }>('/oauth/google/start', async (request, reply) => {
    const state = request.query.state;
    if (!state) return reply.status(400).send('Missing state.');
    return reply.redirect(backgroundConsentUrl(state));
  });

  /**
   * Stores the refresh token that lets scheduled and webhook-driven syncs act
   * as this user. `state` is the account id, which the add-on put there.
   */
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
    '/oauth/google/callback',
    async (request, reply) => {
      const { code, state, error } = request.query;
      if (error) return reply.type('text/html').send(page('Authorisation cancelled', error));
      if (!code || !state) return reply.status(400).type('text/html').send(page('Missing code or state', ''));

      try {
        const grant = await exchangeBackgroundCode(code);
        await query(
          `update accounts
           set encrypted_refresh_token = $2, granted_scopes = $3, token_updated_at = now()
           where id = $1`,
          [state, encryptSecret(grant.refreshToken, config().encryptionKey), grant.scopes],
        );
        return reply
          .type('text/html')
          .send(page('Background sync authorised', 'You can close this tab and go back to the sheet.'));
      } catch (err) {
        return reply.status(400).type('text/html').send(page('Could not authorise', errorMessage(err)));
      }
    },
  );

  // ---- scheduled jobs --------------------------------------------------------

  const jobs: Record<string, () => Promise<unknown>> = {
    'run-due': () => runDueSyncs(),
    'drain-live': () => drainLiveEvents(),
    'poll-edits': () => pollEditedSheets(),
  };

  app.post<{ Params: { name: string } }>('/jobs/:name', async (request, reply) => {
    const presented = String(request.headers['x-scheduler-token'] ?? '');
    if (!presented || !safeEqual(presented, settings.SCHEDULER_TOKEN)) {
      return reply.status(401).send({ error: 'Bad scheduler token.' });
    }

    const job = jobs[request.params.name];
    if (!job) return reply.status(404).send({ error: `Unknown job "${request.params.name}".` });

    const report = await job();
    request.log.info({ job: request.params.name, report }, 'job finished');
    return report;
  });

  // ---- diagnostics -----------------------------------------------------------

  app.get<{ Params: { syncId: string } }>('/debug/sync/:syncId', async (request, reply) => {
    const presented = String(request.headers['x-scheduler-token'] ?? '');
    if (!presented || !safeEqual(presented, settings.SCHEDULER_TOKEN)) {
      return reply.status(401).send({ error: 'Bad scheduler token.' });
    }
    const sync = await getSync(request.params.syncId);
    if (!sync) return reply.status(404).send({ error: 'No such sync.' });
    return {
      id: sync.id,
      source: sync.source_name,
      sheet: sync.sheet_title,
      direction: sync.direction,
      schedule: sync.schedule,
      liveSync: sync.live_sync,
      lastSyncAt: sync.last_sync_at,
      lastSyncStatus: sync.last_sync_status,
      lastSyncMessage: sync.last_sync_message,
      lastError: sync.last_error,
      taskCount: sync.task_count,
    };
  });

  app.setErrorHandler((err, request, reply) => {
    request.log.error({ err }, 'unhandled error');
    const status = err instanceof AppError ? err.status : 500;
    reply.status(status).send({ error: status === 500 ? 'Internal error.' : errorMessage(err) });
  });

  return app;
}

function page(title: string, body: string): string {
  return `<!doctype html><meta charset="utf-8"><title>${title}</title>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem">
<h1 style="font-size:1.25rem">${title}</h1><p style="color:#5f6368">${body}</p></body>`;
}
