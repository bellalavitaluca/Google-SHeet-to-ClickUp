/**
 * Reading the event object Google posts to an HTTP add-on endpoint.
 *
 * The shape is the same one Apps Script add-ons receive, minus the runtime:
 * common fields, the user's short-lived OAuth token, and a host-app block that
 * names the open document.
 */

export interface AddonEvent {
  commonEventObject?: {
    hostApp?: string;
    platform?: string;
    userLocale?: string;
    timeZone?: { id?: string; offset?: number };
    parameters?: Record<string, string>;
    formInputs?: Record<
      string,
      {
        stringInputs?: { value?: string[] };
        dateInput?: { msSinceEpoch?: string };
      }
    >;
  };
  authorizationEventObject?: {
    userOAuthToken?: string;
    systemIdToken?: string;
    userIdToken?: string;
  };
  sheets?: { id?: string; title?: string; addonHasFileScopePermission?: boolean };
  docs?: { id?: string; title?: string };
}

export function parameter(event: AddonEvent, key: string): string {
  return event.commonEventObject?.parameters?.[key] ?? '';
}

export function actionName(event: AddonEvent): string {
  return parameter(event, 'action') || 'home';
}

/** A text input's current value. */
export function formValue(event: AddonEvent, name: string): string {
  return event.commonEventObject?.formInputs?.[name]?.stringInputs?.value?.[0] ?? '';
}

/** A dropdown's selected value, falling back when nothing is chosen. */
export function selectedValue(event: AddonEvent, name: string, fallback: string): string {
  return formValue(event, name) || fallback;
}

/** A checkbox is present in formInputs only when it is ticked. */
export function isChecked(event: AddonEvent, name: string): boolean {
  const values = event.commonEventObject?.formInputs?.[name]?.stringInputs?.value ?? [];
  return values.includes('true');
}

/** Every ticked checkbox whose name starts with `prefix`, minus the prefix. */
export function checkedWithPrefix(event: AddonEvent, prefix: string): string[] {
  const inputs = event.commonEventObject?.formInputs ?? {};
  return Object.entries(inputs)
    .filter(([name, input]) => name.startsWith(prefix) && (input.stringInputs?.value ?? []).includes('true'))
    .map(([name]) => name.slice(prefix.length));
}

export function userOAuthToken(event: AddonEvent): string {
  return event.authorizationEventObject?.userOAuthToken ?? '';
}

export function spreadsheetId(event: AddonEvent): string {
  return event.sheets?.id ?? '';
}

export function spreadsheetTitle(event: AddonEvent): string {
  return event.sheets?.title ?? '';
}
