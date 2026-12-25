/** Files in `dist/` that are loaded on demand have their own copy of the error classes. */
import { createContext, runInContext } from 'node:vm';
import { expect, it } from 'vitest';
import { MissingBrowserError, SetupError } from '../../src/core/pipeline-errors.js';

it('knows a setup error of another copy, and keeps the more exact classes apart', () => {
  const copy: unknown = runInContext("new (class SetupError extends Error { isSetup = true })('No pages')", createContext({}));
  expect(copy instanceof SetupError).toBe(true);
  expect(copy instanceof MissingBrowserError).toBe(false);
  expect(new MissingBrowserError(['chromium']) instanceof SetupError).toBe(true);
  expect(new MissingBrowserError(['chromium']) instanceof MissingBrowserError).toBe(true);
  expect(new SetupError('x') instanceof MissingBrowserError).toBe(false);
  for (const other of [new Error('x'), 'text', null, undefined]) expect(other instanceof SetupError).toBe(false);
});
