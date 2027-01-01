/** Keeps `init` and its templates out of the bin. */
import type * as Init from './init.js';
import { loadSibling } from './load-sibling.js';

export const loadInit = (): Promise<typeof Init> => loadSibling('init');
