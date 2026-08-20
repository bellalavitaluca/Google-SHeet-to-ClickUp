import { CONFLICT_LABELS, DIRECTION_LABELS } from './labels.js';
import { SCHEDULES, scheduleLabel } from '../sync/schedules.js';
import type { SyncRecord } from '../store/repos.js';
import type { ClickUpCustomFieldDefinition, ClickUpList, ClickUpSpace, ClickUpView } from '../clickup/types.js';
import { BUILT_INS, defaultBuiltInKeys } from '../sync/schema.js';
import {
  action,
  button,
  buttons,
  checkbox,
  decorated,
  divider,
  dropdown,
  escapeHtml,
  openLink,
  relativeTime,
  statusRow,
  text,
  textInput,
  type Card,
  type Section,
} from './ui.js';

/** Every card the add-on renders. Mirrors the sidebar layout it replaces. */

export const VERSION = '0.1.0';
export const VENDOR = 'AImpact Agency';

export interface HomeModel {
  connected: boolean;
  clickupUser: string | null;
  teamName: string | null;
  googleEmail: string;
  backgroundAuthorised: boolean;
  syncs: SyncRecord[];
  otherFiles: SyncRecord[];
  spreadsheetId: string;
  timeExportSummary: string | null;
  backgroundConsentUrl: string;
}

export function homeCard(model: HomeModel): Card {
  if (!model.connected) return connectCard();

  const sections: Section[] = [];

  sections.push({
    widgets: [
      buttons(
        button('+ List sync', action('pick_space', { kind: 'list' }), { filled: true }),
        button('+ View sync', action('pick_space', { kind: 'view' }), { filled: true }),
      ),
    ],
  });

  sections.push({
    header: 'Syncs in this file',
    widgets: model.syncs.length > 0 ? model.syncs.map(syncRow) : [
      text('No syncs yet. Add a list sync to pull a ClickUp list into a tab of this file.'),
    ],
  });

  if (model.otherFiles.length > 0) {
    sections.push({
      header: 'Syncs in other files',
      collapsible: true,
      uncollapsibleWidgetsCount: 3,
      widgets: model.otherFiles.map((sync) =>
        decorated({
          text: escapeHtml(sync.spreadsheet_name || 'Untitled spreadsheet'),
          topLabel: `${sync.kind === 'view' ? 'View' : 'List'} → ${escapeHtml(sync.sheet_title)}`,
          bottomLabel: `${scheduleLabel(sync.schedule)} · last sync ${relativeTime(sync.last_sync_at)}`,
          onClick: openLink(`https://docs.google.com/spreadsheets/d/${sync.spreadsheet_id}/edit`),
        }),
      ),
    });
  }

  sections.push({
    header: 'Export tools',
    widgets: [
      decorated({
        text: '<b>Export time tracked</b>',
        bottomLabel:
          model.timeExportSummary ?? 'Export time entries for a date range into their own tab.',
        icon: 'CLOCK',
      }),
      buttons(button('Open time export', action('time_export_form'))),
    ],
  });

  sections.push({
    header: 'Features',
    widgets: [
      statusRow(
        'Scheduled sync',
        model.backgroundAuthorised
          ? 'Runs on its own cadence, whether or not this file is open.'
          : 'Needs one-off Google authorisation before it can run without you.',
        featureState(model.syncs.some((sync) => sync.schedule !== 'manual'), model.backgroundAuthorised),
      ),
      statusRow(
        'Two-way sync',
        'Edit tasks in Google Sheets and sync changes back to ClickUp.',
        featureState(
          model.syncs.some((sync) => sync.direction === 'two_way' || sync.direction === 'push'),
          model.backgroundAuthorised,
        ),
      ),
      statusRow(
        'Live sync',
        'ClickUp posts changes here the moment they happen, by webhook.',
        featureState(model.syncs.some((sync) => sync.live_sync), model.backgroundAuthorised),
      ),
      ...(model.backgroundAuthorised
        ? []
        : [buttons(button('Authorise background sync', openLink(model.backgroundConsentUrl), { filled: true }))]),
    ],
  });

  sections.push({
    widgets: [
      divider(),
      text(
        `<font color="#5f6368">Version ${VERSION} · Made by ${VENDOR}<br>` +
          `ClickUp: ${escapeHtml(model.clickupUser ?? '—')}` +
          `${model.teamName ? ` · ${escapeHtml(model.teamName)}` : ''}<br>` +
          `Google: ${escapeHtml(model.googleEmail)}</font>`,
      ),
      buttons(button('Disconnect ClickUp', action('disconnect'))),
    ],
  });

  return {
    header: { title: 'Your ClickUp syncs', subtitle: model.googleEmail },
    sections,
  };
}

function featureState(wanted: boolean, authorised: boolean): 'active' | 'action' | 'off' {
  if (!wanted) return 'off';
  return authorised ? 'active' : 'action';
}

function syncRow(sync: SyncRecord): Record<string, unknown> {
  const status =
    sync.last_sync_status === 'error'
      ? '⚠ Error'
      : sync.last_sync_status === 'partial'
        ? '◐ Partial'
        : sync.last_sync_at
          ? '✓ OK'
          : 'New';

  const details = [
    DIRECTION_LABELS[sync.direction],
    scheduleLabel(sync.schedule),
    sync.live_sync ? 'Live' : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return decorated({
    topLabel: `${status} · ${details}`,
    text: `<b>${escapeHtml(sync.source_name || 'Untitled')}</b>`,
    bottomLabel:
      `→ ${escapeHtml(sync.sheet_title)} · ${sync.task_count} rows · ${relativeTime(sync.last_sync_at)}` +
      (sync.last_error ? `\n${escapeHtml(sync.last_error.slice(0, 120))}` : ''),
    button: button('Sync now', action('run_sync', { syncId: sync.id }), { filled: true }),
    onClick: action('sync_settings', { syncId: sync.id }),
  });
}

// ---- connect ---------------------------------------------------------------

export function connectCard(errorMessage?: string): Card {
  return {
    header: { title: 'Connect ClickUp' },
    sections: [
      {
        widgets: [
          ...(errorMessage ? [text(`<font color="#d93025">${escapeHtml(errorMessage)}</font>`)] : []),
          text(
            'Paste a ClickUp personal API token. In ClickUp: avatar → <b>Settings</b> → ' +
              '<b>Apps</b> → <b>API Token</b> → Generate.',
          ),
          textInput('token', 'ClickUp API token', '', 'pk_12345_ABCDEF…'),
          buttons(button('Connect', action('connect'), { filled: true })),
        ],
      },
    ],
  };
}

export function workspaceCard(teams: Array<{ id: string; name: string }>): Card {
  return {
    header: { title: 'Choose a workspace' },
    sections: [
      {
        widgets: teams.map((team) =>
          decorated({ text: escapeHtml(team.name), onClick: action('select_team', { teamId: team.id, teamName: team.name }) }),
        ),
      },
    ],
  };
}

// ---- pickers ---------------------------------------------------------------

export function spacePickerCard(kind: string, spaces: ClickUpSpace[]): Card {
  return {
    header: { title: kind === 'view' ? 'New view sync' : 'New list sync', subtitle: 'Pick a space' },
    sections: [
      {
        widgets:
          spaces.length > 0
            ? spaces.map((space) =>
                decorated({
                  text: escapeHtml(space.name),
                  onClick: action('pick_source', { kind, spaceId: space.id, spaceName: space.name }),
                }),
              )
            : [text('No spaces found in this ClickUp workspace.')],
      },
    ],
  };
}

export function listPickerCard(
  spaceName: string,
  groups: Array<{ header: string; lists: ClickUpList[] }>,
  spaceId: string,
): Card {
  const sections: Section[] = groups
    .filter((group) => group.lists.length > 0)
    .map((group) => ({
      header: group.header,
      widgets: group.lists.map((list) =>
        decorated({
          text: escapeHtml(list.name),
          bottomLabel: `${list.task_count ?? 0} tasks`,
          onClick: action('configure_sync', {
            kind: 'list',
            sourceId: list.id,
            sourceName: list.name,
            spaceId,
          }),
        }),
      ),
    }));

  return {
    header: { title: escapeHtml(spaceName), subtitle: 'Pick a list' },
    sections: sections.length > 0 ? sections : [{ widgets: [text('No lists in this space.')] }],
  };
}

export function viewPickerCard(spaceName: string, views: ClickUpView[], spaceId: string): Card {
  return {
    header: { title: escapeHtml(spaceName), subtitle: 'Pick a view' },
    sections: [
      {
        widgets:
          views.length > 0
            ? views.map((view) =>
                decorated({
                  text: escapeHtml(view.name),
                  bottomLabel: view.type ?? '',
                  onClick: action('configure_sync', {
                    kind: 'view',
                    sourceId: view.id,
                    sourceName: view.name,
                    spaceId,
                  }),
                }),
              )
            : [text('No views in this space.')],
      },
    ],
  };
}

// ---- create / settings -----------------------------------------------------

export function configureSyncCard(source: {
  kind: string;
  sourceId: string;
  sourceName: string;
  spaceId: string;
}): Card {
  const widgets = [
    textInput('sheetTitle', 'Sheet tab name', source.sourceName),
    dropdown('direction', 'Direction', directionOptions(), 'two_way'),
    dropdown('schedule', 'Schedule', scheduleOptions(), 'manual'),
    checkbox('includeClosed', 'Include closed tasks', true),
    checkbox('includeSubtasks', 'Include subtasks', false),
  ];

  if (source.kind === 'view') {
    widgets.push(
      textInput(
        'targetListId',
        'List id for new tasks (optional)',
        '',
        'A view spans lists, so new rows need a home',
      ),
    );
  }

  return {
    header: { title: escapeHtml(source.sourceName), subtitle: 'New sync' },
    sections: [{ widgets }],
    fixedFooter: {
      primaryButton: button('Create sync', action('create_sync', source), { filled: true }),
    },
  };
}

export function syncSettingsCard(sync: SyncRecord): Card {
  return {
    header: { title: 'Sync settings', subtitle: `${sync.source_name} → ${sync.sheet_title}` },
    sections: [
      {
        widgets: [
          dropdown('direction', 'Direction', directionOptions(), sync.direction),
          dropdown('schedule', 'Schedule', scheduleOptions(), sync.schedule),
          dropdown('conflictPolicy', 'When both sides changed', conflictOptions(), sync.conflict_policy),
          checkbox('includeClosed', 'Include closed tasks', sync.options.includeClosed),
          checkbox('includeSubtasks', 'Include subtasks', sync.options.includeSubtasks),
          checkbox('createTasksFromNewRows', 'Turn new rows into ClickUp tasks', sync.options.createTasksFromNewRows),
          checkbox('removeDeletedRows', 'Remove rows for tasks deleted in ClickUp', sync.options.removeDeletedRows),
        ],
      },
      {
        header: 'Live sync',
        widgets: [
          decorated({
            text: sync.live_sync ? 'On — ClickUp posts changes here as they happen.' : 'Off',
            bottomLabel: 'Registers a ClickUp webhook for this list.',
          }),
          buttons(
            button(
              sync.live_sync ? 'Turn off live sync' : 'Turn on live sync',
              action('toggle_live', { syncId: sync.id, enable: sync.live_sync ? 'false' : 'true' }),
            ),
          ),
        ],
      },
      {
        widgets: [
          buttons(
            button('Choose columns', action('columns_form', { syncId: sync.id })),
            button('Delete sync', action('delete_sync', { syncId: sync.id })),
          ),
        ],
      },
    ],
    fixedFooter: {
      primaryButton: button('Save', action('save_sync', { syncId: sync.id }), { filled: true }),
    },
  };
}

export function columnsCard(
  sync: SyncRecord,
  customFields: ClickUpCustomFieldDefinition[],
): Card {
  const chosen = new Set(sync.options.builtInKeys ?? defaultBuiltInKeys(sync.kind));
  const chosenFields = sync.options.customFieldIds;

  return {
    header: { title: 'Columns', subtitle: sync.source_name },
    sections: [
      {
        header: 'Task fields',
        widgets: BUILT_INS.map((column) =>
          checkbox(
            `builtin:${column.key}`,
            column.label + (column.readOnly ? ' (read-only)' : ''),
            column.key === 'id' || column.key === 'name' || chosen.has(column.key),
          ),
        ),
      },
      {
        header: 'Custom fields',
        widgets:
          customFields.length > 0
            ? customFields.map((field) =>
                checkbox(
                  `custom:${field.id}`,
                  `${field.name} (${field.type})`,
                  !chosenFields || chosenFields.includes(field.id),
                ),
              )
            : [text('This list has no custom fields.')],
      },
    ],
    fixedFooter: {
      primaryButton: button('Save columns', action('save_columns', { syncId: sync.id }), { filled: true }),
    },
  };
}

// ---- time export -----------------------------------------------------------

export function timeExportCard(spreadsheetId: string): Card {
  return {
    header: { title: 'Export time tracked' },
    sections: [
      {
        widgets: [
          text('Reading other people’s time entries needs workspace-admin rights in ClickUp.'),
          dropdown(
            'range',
            'Range',
            [
              { label: 'Last 7 days', value: 'last7' },
              { label: 'Last 30 days', value: 'last30' },
              { label: 'This month', value: 'thisMonth' },
              { label: 'Last month', value: 'lastMonth' },
              { label: 'This year', value: 'thisYear' },
            ],
            'last30',
          ),
          textInput('sheetTitle', 'Sheet tab', 'ClickUp Time'),
          checkbox('onlyMe', 'Only my own entries', false),
        ],
      },
    ],
    fixedFooter: {
      primaryButton: button('Export now', action('run_time_export', { spreadsheetId }), { filled: true }),
    },
  };
}

export function errorCard(message: string): Card {
  return {
    header: { title: 'Something went wrong' },
    sections: [
      {
        widgets: [
          text(`<font color="#d93025">${escapeHtml(message)}</font>`),
          buttons(button('Back', action('home'))),
        ],
      },
    ],
  };
}

// ---- option lists ----------------------------------------------------------

function directionOptions() {
  return Object.entries(DIRECTION_LABELS).map(([value, label]) => ({ value, label }));
}

function scheduleOptions() {
  return Object.entries(SCHEDULES).map(([value, spec]) => ({ value, label: spec.label }));
}

function conflictOptions() {
  return Object.entries(CONFLICT_LABELS).map(([value, label]) => ({ value, label }));
}
