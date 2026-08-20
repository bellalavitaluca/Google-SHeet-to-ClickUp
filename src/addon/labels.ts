import type { SyncDirection } from '../store/repos.js';
import type { ConflictPolicy } from '../sync/rowState.js';

export const DIRECTION_LABELS: Record<SyncDirection, string> = {
  two_way: 'Two-way',
  pull: 'ClickUp → Sheet',
  push: 'Sheet → ClickUp',
};

export const CONFLICT_LABELS: Record<ConflictPolicy, string> = {
  clickup: 'ClickUp wins',
  sheet: 'Sheet wins',
  newest: 'Most recent wins',
};
