import { describe, expect, it } from 'vitest';
import { columnLetter, escapeTitle } from './client.js';

describe('A1 helpers', () => {
  it('converts a column index to letters, including past Z', () => {
    expect(columnLetter(1)).toBe('A');
    expect(columnLetter(26)).toBe('Z');
    expect(columnLetter(27)).toBe('AA');
    expect(columnLetter(52)).toBe('AZ');
    expect(columnLetter(53)).toBe('BA');
    expect(columnLetter(702)).toBe('ZZ');
    expect(columnLetter(0)).toBe('A');
  });

  it('doubles single quotes so a tab named "Luca\'s list" still resolves', () => {
    expect(escapeTitle("Luca's list")).toBe("Luca''s list");
    expect(escapeTitle('Plain')).toBe('Plain');
  });
});
