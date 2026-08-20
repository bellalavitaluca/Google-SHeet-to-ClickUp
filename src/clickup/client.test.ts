import { describe, expect, it, vi } from 'vitest';
import { ClickUpClient } from './client.js';
import { ClickUpError } from '../util/errors.js';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

function makeClient(responses: Response[], overrides: Partial<ConstructorParameters<typeof ClickUpClient>[0]> = {}) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = vi.fn(async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error('fetch called more times than the test expected');
    return next;
  }) as unknown as typeof fetch;

  const client = new ClickUpClient({
    token: 'pk_test',
    fetchImpl,
    sleep: async () => {},
    ...overrides,
  });
  return { client, calls };
}

describe('ClickUpClient', () => {
  it('sends a personal token bare and an OAuth token as a Bearer', async () => {
    const personal = makeClient([jsonResponse({ user: { id: 1 } })]);
    await personal.client.getUser();
    expect(personal.calls[0]?.init.headers).toMatchObject({ Authorization: 'pk_test' });

    const oauth = makeClient([jsonResponse({ user: { id: 1 } })], { tokenType: 'oauth' });
    await oauth.client.getUser();
    expect(oauth.calls[0]?.init.headers).toMatchObject({ Authorization: 'Bearer pk_test' });
  });

  it('retries a 5xx and succeeds on a later attempt', async () => {
    const { client, calls } = makeClient([
      jsonResponse({ err: 'boom' }, 502),
      jsonResponse({ err: 'boom' }, 503),
      jsonResponse({ user: { id: 7, email: 'ada@example.com' } }),
    ]);

    await expect(client.getUser()).resolves.toMatchObject({ id: 7 });
    expect(calls).toHaveLength(3);
  });

  it('gives up after the attempt budget and reports the status', async () => {
    const { client } = makeClient([
      jsonResponse({}, 500),
      jsonResponse({}, 500),
      jsonResponse({}, 500),
      jsonResponse({}, 500),
    ]);

    await expect(client.getUser()).rejects.toThrow(/500 after 4 attempts/);
  });

  it('honours a Retry-After header on a 429', async () => {
    const slept: number[] = [];
    const { client } = makeClient(
      [jsonResponse({}, 429, { 'retry-after': '7' }), jsonResponse({ user: { id: 1 } })],
      { sleep: async (ms: number) => void slept.push(ms) },
    );

    await client.getUser();
    expect(slept).toEqual([7000]);
  });

  it('treats a 200 carrying an err field as a failure', async () => {
    const { client } = makeClient([jsonResponse({ err: 'Team not authorized', ECODE: 'OAUTH_027' })]);
    await expect(client.getUser()).rejects.toThrow(/Team not authorized/);
  });

  it('turns a 401 into a message that tells the user what to do', async () => {
    const { client } = makeClient([jsonResponse({ err: 'Token invalid' }, 401)]);
    await expect(client.getUser()).rejects.toBeInstanceOf(ClickUpError);
    await expect(client.getUser.call(makeClient([jsonResponse({}, 401)]).client)).rejects.toThrow(/Reconnect/);
  });

  it('pages through a list until ClickUp reports the last page', async () => {
    const { client, calls } = makeClient([
      jsonResponse({ tasks: [{ id: 'a', name: 'A' }], last_page: false }),
      jsonResponse({ tasks: [{ id: 'b', name: 'B' }], last_page: true }),
    ]);

    const collected: string[] = [];
    for await (const page of client.listTasks('list-1')) {
      collected.push(...page.map((task) => task.id));
    }

    expect(collected).toEqual(['a', 'b']);
    expect(calls[0]?.url).toContain('page=0');
    expect(calls[1]?.url).toContain('page=1');
  });

  it('stops paging on an empty page even without last_page', async () => {
    const { client } = makeClient([
      jsonResponse({ tasks: [{ id: 'a', name: 'A' }] }),
      jsonResponse({ tasks: [] }),
    ]);

    const collected: string[] = [];
    for await (const page of client.listTasks('list-1')) collected.push(...page.map((t) => t.id));
    expect(collected).toEqual(['a']);
  });

  it('builds array query parameters the way ClickUp expects', async () => {
    const { client, calls } = makeClient([jsonResponse({ tasks: [], last_page: true })]);
    await client.request('GET', '/list/1/task', { query: { statuses: ['open', 'done'] } });
    expect(calls[0]?.url).toContain('statuses%5B%5D=open');
    expect(calls[0]?.url).toContain('statuses%5B%5D=done');
  });
});
