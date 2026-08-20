-- Core schema. Multi-tenant from the start: everything hangs off an account,
-- so opening the add-on up to outside users later is a policy change rather
-- than a data migration.

create table accounts (
  id                      uuid primary key default gen_random_uuid(),
  google_user_id          text not null unique,
  email                   text not null,
  -- Card actions use the short-lived token the add-on hands us per request.
  -- Scheduled and webhook-driven syncs have no request to borrow from, so
  -- they need an offline grant of their own. Null until the user opts in.
  encrypted_refresh_token text,
  granted_scopes          text,
  token_updated_at        timestamptz,
  created_at              timestamptz not null default now()
);

create table clickup_connections (
  id                uuid primary key default gen_random_uuid(),
  account_id        uuid not null references accounts(id) on delete cascade,
  auth_mode         text not null check (auth_mode in ('personal', 'oauth')),
  encrypted_token   text not null,
  clickup_user_id   text,
  clickup_username  text,
  team_id           text,
  team_name         text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (account_id)
);

create table syncs (
  id                  uuid primary key default gen_random_uuid(),
  account_id          uuid not null references accounts(id) on delete cascade,
  connection_id       uuid not null references clickup_connections(id) on delete cascade,
  spreadsheet_id      text not null,
  spreadsheet_name    text not null default '',
  sheet_title         text not null,
  sheet_gid           integer,
  kind                text not null check (kind in ('list', 'view')),
  source_id           text not null,
  source_name         text not null default '',
  target_list_id      text,
  direction           text not null default 'two_way' check (direction in ('pull', 'push', 'two_way')),
  schedule            text not null default 'manual',
  conflict_policy     text not null default 'clickup' check (conflict_policy in ('clickup', 'sheet', 'newest')),
  live_sync           boolean not null default false,
  options             jsonb not null default '{}'::jsonb,
  columns             jsonb not null default '[]'::jsonb,
  last_sync_at        timestamptz,
  last_sync_status    text,
  last_sync_message   text default '',
  last_error          text default '',
  task_count          integer not null default 0,
  -- Drive's modifiedTime as of the last sync. A cheap way to tell whether the
  -- sheet needs re-reading, since the Sheets API has no change feed.
  sheet_modified_time text,
  next_run_at         timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (spreadsheet_id, sheet_title)
);

create index syncs_due_idx on syncs (next_run_at) where schedule <> 'manual';
create index syncs_account_idx on syncs (account_id);

-- The three-way diff baseline: what the sheet and ClickUp last agreed on.
create table row_states (
  sync_id     uuid not null references syncs(id) on delete cascade,
  task_id     text not null,
  snapshot    jsonb not null,
  updated_at  timestamptz not null default now(),
  primary key (sync_id, task_id)
);

create table sync_runs (
  id            bigserial primary key,
  sync_id       uuid not null references syncs(id) on delete cascade,
  trigger       text not null,
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  stats         jsonb,
  error         text
);

create index sync_runs_recent_idx on sync_runs (sync_id, started_at desc);

create table webhooks (
  sync_id             uuid primary key references syncs(id) on delete cascade,
  clickup_webhook_id  text not null,
  secret              text not null,
  endpoint            text not null,
  created_at          timestamptz not null default now()
);

-- Webhook deliveries land here and are drained by the worker, so a slow sync
-- never makes ClickUp time out and disable the endpoint.
create table live_events (
  id            bigserial primary key,
  sync_id       uuid not null references syncs(id) on delete cascade,
  task_id       text,
  event         text not null,
  received_at   timestamptz not null default now(),
  processed_at  timestamptz
);

create index live_events_pending_idx on live_events (sync_id) where processed_at is null;
