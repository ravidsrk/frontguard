/** Keeps the text of the guide out of the bin. */
import type * as Guide from './guide.js';
import { loadSibling } from './load-sibling.js';

export const loadGuide = (): Promise<typeof Guide> => loadSibling('guide');
