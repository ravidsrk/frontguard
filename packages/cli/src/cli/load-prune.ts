/** Keeps `prune-baselines` and `update-baselines --undo` out of the bin. */
import type * as Prune from './prune-baselines.js';
import { loadSibling } from './load-sibling.js';

export const loadPruneBaselines = (): Promise<typeof Prune> => loadSibling('prune-baselines');
