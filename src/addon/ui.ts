/**
 * Small builders for Google's Card framework JSON.
 *
 * A Workspace add-on served over HTTP returns cards as plain JSON rather than
 * HTML, so this is the whole UI vocabulary. Keeping the shapes in one place
 * means the envelope can be adjusted in a single edit if Google revises it.
 */

export interface Card {
  header?: { title: string; subtitle?: string; imageUrl?: string; imageType?: string };
  sections?: Section[];
  fixedFooter?: { primaryButton?: Button; secondaryButton?: Button };
}

export interface Section {
  header?: string;
  collapsible?: boolean;
  uncollapsibleWidgetsCount?: number;
  widgets: Widget[];
}

export type Widget = Record<string, unknown>;

export interface Button {
  text: string;
  onClick: { action?: { function: string; parameters?: Array<{ key: string; value: string }> }; openLink?: { url: string } };
  color?: { red: number; green: number; blue: number };
  disabled?: boolean;
}

/** Endpoint every card action posts back to. Set once at boot. */
let actionEndpoint = '';

export function setActionEndpoint(url: string): void {
  actionEndpoint = url;
}

export function action(name: string, params: Record<string, string> = {}) {
  return {
    action: {
      function: actionEndpoint,
      parameters: [{ key: 'action', value: name }, ...Object.entries(params).map(([key, value]) => ({ key, value }))],
    },
  };
}

export function openLink(url: string) {
  return { openLink: { url, openAs: 'OVERLAY', onClose: 'RELOAD' } };
}

// ---- widgets ---------------------------------------------------------------

export function text(content: string): Widget {
  return { textParagraph: { text: content } };
}

export function divider(): Widget {
  return { divider: {} };
}

export function decorated(options: {
  text: string;
  topLabel?: string;
  bottomLabel?: string;
  icon?: string;
  wrapText?: boolean;
  button?: Button;
  onClick?: ReturnType<typeof action> | ReturnType<typeof openLink>;
}): Widget {
  const widget: Record<string, unknown> = {
    text: options.text,
    wrapText: options.wrapText ?? true,
  };
  if (options.topLabel) widget.topLabel = options.topLabel;
  if (options.bottomLabel) widget.bottomLabel = options.bottomLabel;
  if (options.icon) widget.startIcon = { knownIcon: options.icon };
  if (options.button) widget.button = options.button;
  if (options.onClick) widget.onClick = options.onClick;
  return { decoratedText: widget };
}

export function buttons(...list: Button[]): Widget {
  return { buttonList: { buttons: list } };
}

export function button(
  label: string,
  onClick: ReturnType<typeof action> | ReturnType<typeof openLink>,
  options: { filled?: boolean; disabled?: boolean } = {},
): Button {
  const result: Button = { text: label, onClick, ...(options.disabled ? { disabled: true } : {}) };
  if (options.filled) result.color = { red: 0.482, green: 0.408, blue: 0.933 }; // ClickUp purple
  return result;
}

export function textInput(name: string, label: string, value = '', hint?: string): Widget {
  return {
    textInput: {
      name,
      label,
      value,
      ...(hint ? { hintText: hint } : {}),
    },
  };
}

export function dropdown(
  name: string,
  label: string,
  options: Array<{ label: string; value: string }>,
  selected: string,
): Widget {
  return {
    selectionInput: {
      name,
      label,
      type: 'DROPDOWN',
      items: options.map((option) => ({
        text: option.label,
        value: option.value,
        selected: option.value === selected,
      })),
    },
  };
}

export function checkbox(name: string, label: string, checked: boolean): Widget {
  return {
    selectionInput: {
      name,
      type: 'CHECK_BOX',
      items: [{ text: label, value: 'true', selected: checked }],
    },
  };
}

export function switchWidget(name: string, label: string, on: boolean, actionName: string, params: Record<string, string> = {}): Widget {
  return {
    decoratedText: {
      text: label,
      switchControl: {
        controlType: 'SWITCH',
        name,
        value: 'true',
        selected: on,
        onChangeAction: action(actionName, params).action,
      },
    },
  };
}

/** The ✓ Active / ✗ Action needed rows from the sidebar design. */
export function statusRow(name: string, description: string, state: 'active' | 'action' | 'off'): Widget {
  const label =
    state === 'active' ? '✓ Active' : state === 'action' ? '✗ Action needed' : 'Off';
  return decorated({
    topLabel: label,
    text: `<b>${escapeHtml(name)}</b>`,
    bottomLabel: description,
    wrapText: true,
  });
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** "3 min ago" / "2 Aug" — the sidebar shows relative times everywhere. */
export function relativeTime(value: Date | string | null | undefined, now = Date.now()): string {
  if (!value) return 'never';
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  if (Number.isNaN(ms)) return 'never';

  const diff = now - ms;
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)} h ago`;
  return new Date(ms).toISOString().slice(0, 10);
}
