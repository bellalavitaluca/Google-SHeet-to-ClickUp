import { ClickUpError } from '../util/errors.js';
import { RateLimiter } from '../util/rateLimiter.js';
import type {
  ClickUpComment,
  ClickUpCustomFieldDefinition,
  ClickUpFolder,
  ClickUpList,
  ClickUpSpace,
  ClickUpTask,
  ClickUpTeam,
  ClickUpTimeEntry,
  ClickUpUser,
  ClickUpView,
  CustomFieldWrite,
  TaskUpdatePayload,
} from './types.js';

const API_BASE = 'https://api.clickup.com/api/v2';

export interface ClickUpClientOptions {
  token: string;
  /** OAuth access tokens go out as a Bearer; personal tokens go out bare. */
  tokenType?: 'personal' | 'oauth';
  rateLimit?: number;
  fetchImpl?: typeof fetch;
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
}

interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined | null | Array<string | number>>;
  body?: unknown;
}

/**
 * Typed client for the slice of the ClickUp v2 API this service uses.
 *
 * Deals with the three things that bite every ClickUp integration: the
 * 100 req/min limit, transient 5xx responses, and 200 responses that carry an
 * `err` field instead of data.
 */
export class ClickUpClient {
  private readonly limiter: RateLimiter;
  private readonly fetchImpl: typeof fetch;
  private readonly maxAttempts: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly authHeader: string;

  constructor(private readonly options: ClickUpClientOptions) {
    this.limiter = new RateLimiter(options.rateLimit ?? 90);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.maxAttempts = options.maxAttempts ?? 4;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.authHeader = options.tokenType === 'oauth' ? `Bearer ${options.token}` : options.token;
  }

  async request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const url = new URL(API_BASE + path);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value === undefined || value === null || value === '') continue;
      if (Array.isArray(value)) {
        for (const entry of value) url.searchParams.append(`${key}[]`, String(entry));
      } else {
        url.searchParams.set(key, String(value));
      }
    }

    const init: RequestInit = {
      method,
      headers: {
        Authorization: this.authHeader,
        Accept: 'application/json',
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    };

    for (let attempt = 1; ; attempt++) {
      await this.limiter.acquire();
      const response = await this.fetchImpl(url, init);
      const raw = await response.text();

      if (response.status === 429 || response.status >= 500) {
        if (attempt >= this.maxAttempts) {
          throw new ClickUpError(
            `ClickUp returned ${response.status} after ${attempt} attempts`,
            response.status,
            raw.slice(0, 500),
          );
        }
        const retryAfter = Number(response.headers.get('retry-after'));
        const backoff = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2 ** attempt * 1000;
        await this.sleep(backoff);
        continue;
      }

      let parsed: unknown = null;
      if (raw) {
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = null;
        }
      }

      if (response.status === 401) {
        throw new ClickUpError('ClickUp rejected the API token. Reconnect the account.', 401);
      }
      if (response.status === 403) {
        throw new ClickUpError('That ClickUp token has no access to this resource.', 403);
      }

      const errorField =
        parsed && typeof parsed === 'object' && 'err' in parsed ? String((parsed as { err: unknown }).err) : null;

      if (!response.ok || errorField) {
        throw new ClickUpError(
          `ClickUp ${response.status}: ${errorField ?? raw.slice(0, 300)}`,
          response.status,
          parsed,
        );
      }

      return (parsed ?? {}) as T;
    }
  }

  // ---- identity and workspace tree ----------------------------------------

  async getUser(): Promise<ClickUpUser> {
    const result = await this.request<{ user: ClickUpUser }>('GET', '/user');
    return result.user;
  }

  async getTeams(): Promise<ClickUpTeam[]> {
    const result = await this.request<{ teams: ClickUpTeam[] }>('GET', '/team');
    return result.teams ?? [];
  }

  async getMembers(teamId: string): Promise<ClickUpUser[]> {
    const teams = await this.getTeams();
    const team = teams.find((entry) => String(entry.id) === String(teamId));
    return (team?.members ?? []).map((member) => member.user);
  }

  async getSpaces(teamId: string): Promise<ClickUpSpace[]> {
    const result = await this.request<{ spaces: ClickUpSpace[] }>('GET', `/team/${teamId}/space`, {
      query: { archived: false },
    });
    return result.spaces ?? [];
  }

  async getFolders(spaceId: string): Promise<ClickUpFolder[]> {
    const result = await this.request<{ folders: ClickUpFolder[] }>('GET', `/space/${spaceId}/folder`, {
      query: { archived: false },
    });
    return result.folders ?? [];
  }

  async getFolderlessLists(spaceId: string): Promise<ClickUpList[]> {
    const result = await this.request<{ lists: ClickUpList[] }>('GET', `/space/${spaceId}/list`, {
      query: { archived: false },
    });
    return result.lists ?? [];
  }

  getList(listId: string): Promise<ClickUpList> {
    return this.request<ClickUpList>('GET', `/list/${listId}`);
  }

  async getListFields(listId: string): Promise<ClickUpCustomFieldDefinition[]> {
    const result = await this.request<{ fields: ClickUpCustomFieldDefinition[] }>('GET', `/list/${listId}/field`);
    return result.fields ?? [];
  }

  async getListViews(listId: string): Promise<ClickUpView[]> {
    const result = await this.request<{ views: ClickUpView[]; required_views?: Record<string, ClickUpView> }>(
      'GET',
      `/list/${listId}/view`,
    );
    return [...(result.views ?? []), ...requiredViews(result.required_views)];
  }

  async getSpaceViews(spaceId: string): Promise<ClickUpView[]> {
    const result = await this.request<{ views: ClickUpView[]; required_views?: Record<string, ClickUpView> }>(
      'GET',
      `/space/${spaceId}/view`,
    );
    return [...(result.views ?? []), ...requiredViews(result.required_views)];
  }

  // ---- tasks ---------------------------------------------------------------

  /** Yields pages of tasks from a list until ClickUp says there are no more. */
  async *listTasks(
    listId: string,
    options: { includeClosed?: boolean; includeSubtasks?: boolean; includeArchived?: boolean } = {},
  ): AsyncGenerator<ClickUpTask[]> {
    for (let page = 0; ; page++) {
      const result = await this.request<{ tasks: ClickUpTask[]; last_page?: boolean }>(
        'GET',
        `/list/${listId}/task`,
        {
          query: {
            page,
            archived: options.includeArchived ?? false,
            include_closed: options.includeClosed ?? true,
            subtasks: options.includeSubtasks ?? false,
            order_by: 'created',
            reverse: true,
          },
        },
      );
      const tasks = result.tasks ?? [];
      if (tasks.length > 0) yield tasks;
      if (result.last_page || tasks.length === 0) return;
    }
  }

  /** Same, for a saved ClickUp view. */
  async *viewTasks(viewId: string): AsyncGenerator<ClickUpTask[]> {
    for (let page = 0; ; page++) {
      const result = await this.request<{ tasks: ClickUpTask[]; last_page?: boolean }>('GET', `/view/${viewId}/task`, {
        query: { page },
      });
      const tasks = result.tasks ?? [];
      if (tasks.length > 0) yield tasks;
      if (result.last_page || tasks.length === 0) return;
    }
  }

  getTask(taskId: string): Promise<ClickUpTask> {
    return this.request<ClickUpTask>('GET', `/task/${taskId}`, { query: { include_subtasks: false } });
  }

  createTask(listId: string, payload: Record<string, unknown>): Promise<ClickUpTask> {
    return this.request<ClickUpTask>('POST', `/list/${listId}/task`, { body: payload });
  }

  updateTask(taskId: string, payload: TaskUpdatePayload): Promise<ClickUpTask> {
    return this.request<ClickUpTask>('PUT', `/task/${taskId}`, { body: payload });
  }

  setCustomField(taskId: string, fieldId: string, body: CustomFieldWrite): Promise<unknown> {
    return this.request('POST', `/task/${taskId}/field/${fieldId}`, { body });
  }

  addTag(taskId: string, tagName: string): Promise<unknown> {
    return this.request('POST', `/task/${taskId}/tag/${encodeURIComponent(tagName)}`);
  }

  removeTag(taskId: string, tagName: string): Promise<unknown> {
    return this.request('DELETE', `/task/${taskId}/tag/${encodeURIComponent(tagName)}`);
  }

  async getLatestComment(taskId: string): Promise<ClickUpComment | null> {
    const result = await this.request<{ comments: ClickUpComment[] }>('GET', `/task/${taskId}/comment`);
    return result.comments?.[0] ?? null;
  }

  // ---- time tracking -------------------------------------------------------

  async getTimeEntries(
    teamId: string,
    startMs: number,
    endMs: number,
    extra: Record<string, string | number> = {},
  ): Promise<ClickUpTimeEntry[]> {
    const result = await this.request<{ data: ClickUpTimeEntry[] }>('GET', `/team/${teamId}/time_entries`, {
      query: {
        start_date: startMs,
        end_date: endMs,
        include_task_tags: true,
        include_location_names: true,
        ...extra,
      },
    });
    return result.data ?? [];
  }

  // ---- webhooks ------------------------------------------------------------

  createWebhook(
    teamId: string,
    payload: { endpoint: string; events: string[]; list_id?: string },
  ): Promise<{ id: string; webhook?: { id: string; secret?: string }; secret?: string }> {
    return this.request('POST', `/team/${teamId}/webhook`, { body: payload });
  }

  deleteWebhook(webhookId: string): Promise<unknown> {
    return this.request('DELETE', `/webhook/${webhookId}`);
  }

  async listWebhooks(teamId: string): Promise<Array<{ id: string; endpoint: string }>> {
    const result = await this.request<{ webhooks: Array<{ id: string; endpoint: string }> }>(
      'GET',
      `/team/${teamId}/webhook`,
    );
    return result.webhooks ?? [];
  }
}

function requiredViews(required: Record<string, ClickUpView> | undefined): ClickUpView[] {
  if (!required) return [];
  return Object.values(required).filter((view) => Boolean(view?.id));
}

/** Task events worth subscribing to for live sync. */
export const LIVE_SYNC_EVENTS = [
  'taskCreated',
  'taskUpdated',
  'taskDeleted',
  'taskStatusUpdated',
  'taskAssigneeUpdated',
  'taskDueDateUpdated',
  'taskTagUpdated',
  'taskMoved',
  'taskCommentPosted',
  'taskPriorityUpdated',
  'taskTimeEstimateUpdated',
] as const;
