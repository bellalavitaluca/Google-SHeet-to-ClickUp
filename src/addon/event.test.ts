import { describe, expect, it } from 'vitest';
import { actionName, checkedWithPrefix, formValue, isChecked, parameter, selectedValue, spreadsheetId } from './event.js';
import type { AddonEvent } from './event.js';

const event: AddonEvent = {
  commonEventObject: {
    hostApp: 'SHEETS',
    parameters: { action: 'save_sync', syncId: 'abc' },
    formInputs: {
      sheetTitle: { stringInputs: { value: ['Growth Advisory'] } },
      direction: { stringInputs: { value: ['pull'] } },
      includeClosed: { stringInputs: { value: ['true'] } },
      'builtin:name': { stringInputs: { value: ['true'] } },
      'builtin:status': { stringInputs: { value: ['true'] } },
      'custom:f1': { stringInputs: { value: ['true'] } },
    },
  },
  authorizationEventObject: { userOAuthToken: 'ya29.token' },
  sheets: { id: 'spreadsheet-1', title: 'Q3 plan' },
};

describe('event parsing', () => {
  it('reads action parameters', () => {
    expect(actionName(event)).toBe('save_sync');
    expect(parameter(event, 'syncId')).toBe('abc');
    expect(parameter(event, 'missing')).toBe('');
  });

  it('defaults the action to home when none was sent', () => {
    expect(actionName({})).toBe('home');
  });

  it('reads text and dropdown values, with a fallback', () => {
    expect(formValue(event, 'sheetTitle')).toBe('Growth Advisory');
    expect(selectedValue(event, 'direction', 'two_way')).toBe('pull');
    expect(selectedValue(event, 'schedule', 'manual')).toBe('manual');
  });

  it('treats a checkbox absent from formInputs as unticked', () => {
    expect(isChecked(event, 'includeClosed')).toBe(true);
    expect(isChecked(event, 'includeSubtasks')).toBe(false);
  });

  it('collects ticked checkboxes by prefix', () => {
    expect(checkedWithPrefix(event, 'builtin:')).toEqual(['name', 'status']);
    expect(checkedWithPrefix(event, 'custom:')).toEqual(['f1']);
  });

  it('finds the open spreadsheet', () => {
    expect(spreadsheetId(event)).toBe('spreadsheet-1');
    expect(spreadsheetId({})).toBe('');
  });
});
