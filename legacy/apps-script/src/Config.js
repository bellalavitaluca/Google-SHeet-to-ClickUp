/**
 * Global configuration and constants.
 *
 * Everything the rest of the add-on treats as "a fact about the world" lives
 * here so it can be changed in one place.
 */

var CONFIG = {
  VERSION: '1.0.0',
  VENDOR: 'AImpact Agency',

  API_BASE: 'https://api.clickup.com/api/v2',

  /** ClickUp allows 100 requests/minute on the free plan, per token. */
  RATE_LIMIT_PER_MINUTE: 90,

  /** Tasks returned per ClickUp page. The API caps this at 100. */
  PAGE_SIZE: 100,

  /**
   * Apps Script kills an execution at 6 minutes (consumer) / 30 minutes
   * (Workspace). We stop early, persist a cursor, and resume from a one-off
   * trigger rather than dying mid-write.
   */
  EXECUTION_BUDGET_MS: 4.5 * 60 * 1000,

  /** How long to wait for the document lock before giving up. */
  LOCK_TIMEOUT_MS: 30 * 1000,

  /** Hidden column that carries the last-synced snapshot for each row. */
  STATE_COLUMN_HEADER: '__clickup_sync_state__',

  /** Property keys. */
  PROP: {
    TOKEN: 'clickup.token',
    ACCOUNT: 'clickup.account',
    TEAM: 'clickup.team',
    SYNCS: 'sync.configs',
    REGISTRY: 'sync.registry',
    WEBHOOKS: 'sync.webhooks',
    WEBHOOK_SECRET: 'sync.webhookSecret',
    DIRTY: 'sync.dirtyRows'
  },

  /** Sync cadence options offered in the sidebar. */
  SCHEDULES: {
    manual: { label: 'Manual', hours: 0 },
    hourly: { label: 'Every hour', hours: 1 },
    every3h: { label: 'Every 3 hours', hours: 3 },
    every6h: { label: 'Every 6 hours', hours: 6 },
    daily: { label: 'Daily', hours: 24 }
  },

  /** Conflict policy when the same field changed in both systems. */
  CONFLICT: {
    CLICKUP_WINS: 'clickup',
    SHEET_WINS: 'sheet',
    NEWEST_WINS: 'newest'
  }
};

/** ClickUp priority ids, as used by the API. */
var PRIORITIES = [
  { id: 1, name: 'Urgent' },
  { id: 2, name: 'High' },
  { id: 3, name: 'Normal' },
  { id: 4, name: 'Low' }
];

/**
 * Custom field types ClickUp exposes but will not let us write back.
 * We render them into the sheet and refuse to push edits.
 */
var READ_ONLY_CF_TYPES = [
  'formula',
  'rollup',
  'automatic_progress',
  'attachment'
];
