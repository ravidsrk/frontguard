import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  logger,
  setLogLevel,
  getLogLevel,
  setStageShown,
  setVerbose,
} from '../../src/utils/logger.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let stderrSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  stderrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  setLogLevel('info'); // reset to default
  stderrSpy.mockRestore();
});

describe('info lines while a stage is shown live', () => {
  afterEach(() => {
    setStageShown(false);
    setVerbose(false);
  });

  it('waits for --verbose, but always prints warnings', () => {
    setStageShown(true);
    logger.info('Using 2 configured routes');
    expect(stderrSpy).not.toHaveBeenCalled();
    logger.warn('no baselines yet');
    expect(stderrSpy).toHaveBeenCalledTimes(1);

    setVerbose(true);
    logger.info('Using 2 configured routes');
    expect(stderrSpy).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// setLogLevel / getLogLevel
// ---------------------------------------------------------------------------

describe('setLogLevel / getLogLevel', () => {
  it('defaults to info', () => {
    setLogLevel('info');
    expect(getLogLevel()).toBe('info');
  });

  it('can be changed to debug', () => {
    setLogLevel('debug');
    expect(getLogLevel()).toBe('debug');
  });

  it('can be changed to error', () => {
    setLogLevel('error');
    expect(getLogLevel()).toBe('error');
  });
});

// ---------------------------------------------------------------------------
// Log level gating
// ---------------------------------------------------------------------------

describe('log level gating', () => {
  it('at level=info: debug is suppressed, info/warn/error are shown', () => {
    setLogLevel('info');

    logger.debug('debug message');
    expect(stderrSpy).not.toHaveBeenCalled();

    logger.info('info message');
    expect(stderrSpy).toHaveBeenCalledTimes(1);

    logger.warn('warn message');
    expect(stderrSpy).toHaveBeenCalledTimes(2);

    logger.error('error message');
    expect(stderrSpy).toHaveBeenCalledTimes(3);
  });

  it('at level=debug: all levels are shown', () => {
    setLogLevel('debug');

    logger.debug('debug message');
    expect(stderrSpy).toHaveBeenCalledTimes(1);

    logger.info('info message');
    expect(stderrSpy).toHaveBeenCalledTimes(2);

    logger.warn('warn message');
    expect(stderrSpy).toHaveBeenCalledTimes(3);

    logger.error('error message');
    expect(stderrSpy).toHaveBeenCalledTimes(4);
  });

  it('at level=warn: debug and info are suppressed', () => {
    setLogLevel('warn');

    logger.debug('debug message');
    logger.info('info message');
    expect(stderrSpy).not.toHaveBeenCalled();

    logger.warn('warn message');
    expect(stderrSpy).toHaveBeenCalledTimes(1);

    logger.error('error message');
    expect(stderrSpy).toHaveBeenCalledTimes(2);
  });

  it('at level=error: only error is shown', () => {
    setLogLevel('error');

    logger.debug('nope');
    logger.info('nope');
    logger.warn('nope');
    expect(stderrSpy).not.toHaveBeenCalled();

    logger.error('yes');
    expect(stderrSpy).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Message formatting
// ---------------------------------------------------------------------------

describe('message formatting', () => {
  it('includes the message text in output', () => {
    setLogLevel('info');
    logger.info('hello world');
    expect(stderrSpy).toHaveBeenCalledTimes(1);
    const output = stderrSpy.mock.calls[0][0] as string;
    expect(output).toContain('hello world');
  });

  it('serializes objects as JSON', () => {
    setLogLevel('info');
    logger.info('data:', { key: 'value' });
    const output = stderrSpy.mock.calls[0][0] as string;
    expect(output).toContain('key');
    expect(output).toContain('value');
  });

  it('serializes Error objects with stack', () => {
    setLogLevel('info');
    const err = new Error('boom');
    logger.info(err);
    const output = stderrSpy.mock.calls[0][0] as string;
    expect(output).toContain('boom');
  });
});

// ---------------------------------------------------------------------------
// newline
// ---------------------------------------------------------------------------

describe('logger.plain', () => {
  it('prints the text without an icon, and hides secrets', () => {
    logger.plain('git push origin frontguard-baselines');
    expect(stderrSpy).toHaveBeenCalledWith('  git push origin frontguard-baselines');
    logger.plain('Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789');
    expect(String(stderrSpy.mock.calls.at(-1)?.[0])).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
  });

  it('is suppressed at warn level', () => {
    setLogLevel('warn');
    logger.plain('not shown');
    expect(stderrSpy).not.toHaveBeenCalled();
  });
});

describe('logger.newline', () => {
  it('outputs an empty line at info level', () => {
    setLogLevel('info');
    logger.newline();
    expect(stderrSpy).toHaveBeenCalledWith('');
  });

  it('is suppressed at warn level', () => {
    setLogLevel('warn');
    logger.newline();
    expect(stderrSpy).not.toHaveBeenCalled();
  });
});
