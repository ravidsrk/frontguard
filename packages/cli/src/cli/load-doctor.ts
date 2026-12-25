/** Keeps `doctor` and its checks out of the bin. */
import type * as Doctor from './doctor.js';
import { loadSibling } from './load-sibling.js';

export const loadDoctor = (): Promise<typeof Doctor> => loadSibling('doctor');
