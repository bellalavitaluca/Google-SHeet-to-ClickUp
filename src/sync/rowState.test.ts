import { describe, expect, it } from 'vitest';
import { canon, changedKeys, planRow, snapshotRow, type ConflictPolicy, type Snapshot } from './rowState.js';
import { buildColumns } from './schema.js';

const COLUMNS = buildColumns(['id', 'name', 'status', 'url']);
const WRITABLE = ['name', 'status'];

function plan(
  base: Snapshot | null,
  sheet: Snapshot,
  remote: Snapshot,
  extra: Partial<{ policy: ConflictPolicy; writableKeys: string[]; remoteUpdatedMs: number; sheetUpdatedMs: number }> = {},
) {
  return planRow({
    base,
    sheet,
    remote,
    writableKeys: extra.writableKeys ?? WRITABLE,
    policy: extra.policy ?? 'clickup',
    remoteUpdatedMs: extra.remoteUpdatedMs,
    sheetUpdatedMs: extra.sheetUpdatedMs,
  });
}

describe('canonical values', () => {
  it('ignores formatting differences that carry no meaning', () => {
    expect(canon('  hello ')).toBe('hello');
    expect(canon(null)).toBe('');
    expect(canon('')).toBe('');
    expect(canon(true)).toBe('true');
    expect(canon(3)).toBe('3');
    expect(canon(Number.NaN)).toBe('');
  });

  it('compares serial dates at whole-second resolution', () => {
    const oneSecond = 1 / 86_400;
    expect(canon(46_204.5)).toBe(canon(46_204.5 + oneSecond / 1000));
    expect(canon(46_204.5)).not.toBe(canon(46_204.5 + oneSecond));
  });
});

describe('snapshots', () => {
  it('keys a row by column key rather than position', () => {
    expect(snapshotRow(COLUMNS, ['abc', 'Write docs', 'Open', 'https://x'])).toEqual({
      id: 'abc',
      name: 'Write docs',
      status: 'Open',
      url: 'https://x',
    });
  });

  it('lists the keys that differ between two snapshots', () => {
    expect(changedKeys({ a: '1', b: '2' }, { a: '1', b: '3' })).toEqual(['b']);
    expect(changedKeys(null, { a: '1' })).toEqual(['a']);
  });
});

describe('three-way plan', () => {
  it('pushes a change made only in the sheet', () => {
    const result = plan({ name: 'Old', status: 'Open' }, { name: 'New', status: 'Open' }, { name: 'Old', status: 'Open' });
    expect(result).toEqual({ push: ['name'], pull: [], conflicts: [] });
  });

  it('pulls a change made only in ClickUp', () => {
    const result = plan({ name: 'Old', status: 'Open' }, { name: 'Old', status: 'Open' }, { name: 'Old', status: 'Done' });
    expect(result).toEqual({ push: [], pull: ['status'], conflicts: [] });
  });

  it('does nothing when both sides made the same change', () => {
    expect(plan({ name: 'Old' }, { name: 'New' }, { name: 'New' })).toEqual({ push: [], pull: [], conflicts: [] });
  });

  it('lets ClickUp win by default when both sides changed, and flags it', () => {
    const result = plan({ name: 'Old' }, { name: 'Sheet version' }, { name: 'ClickUp version' });
    expect(result).toEqual({ push: [], pull: ['name'], conflicts: ['name'] });
  });

  it('pushes instead under the sheet-wins policy, still flagging the conflict', () => {
    const result = plan({ name: 'Old' }, { name: 'Sheet' }, { name: 'ClickUp' }, { policy: 'sheet' });
    expect(result).toEqual({ push: ['name'], pull: [], conflicts: ['name'] });
  });

  it('compares timestamps under the newest-wins policy', () => {
    const sheetNewer = plan({ name: 'Old' }, { name: 'S' }, { name: 'C' }, {
      policy: 'newest',
      remoteUpdatedMs: 1_000,
      sheetUpdatedMs: 2_000,
    });
    expect(sheetNewer.push).toEqual(['name']);

    const remoteNewer = plan({ name: 'Old' }, { name: 'S' }, { name: 'C' }, {
      policy: 'newest',
      remoteUpdatedMs: 3_000,
      sheetUpdatedMs: 2_000,
    });
    expect(remoteNewer.pull).toEqual(['name']);
  });

  it('restores a read-only column that was typed over', () => {
    const result = plan({ url: 'https://real' }, { url: 'https://typo' }, { url: 'https://real' });
    expect(result).toEqual({ push: [], pull: ['url'], conflicts: [] });
  });

  it('takes ClickUp as the truth for a row it has never seen before', () => {
    const result = plan(null, { name: 'Sheet', status: 'Open' }, { name: 'ClickUp', status: 'Open' });
    expect(result).toEqual({ push: [], pull: ['name'], conflicts: [] });
  });

  it('never pushes on a pull-only sync, even when the sheet changed', () => {
    const result = plan({ name: 'Old' }, { name: 'Edited' }, { name: 'Old' }, { writableKeys: [] });
    expect(result).toEqual({ push: [], pull: ['name'], conflicts: [] });
  });

  it('handles a field that exists on one side only', () => {
    const result = plan({ name: 'Old' }, { name: 'Old' }, { name: 'Old', status: 'Done' });
    expect(result.pull).toEqual(['status']);
  });
});
