import { describe, it, expect } from 'vitest';
import {
  parseSlackEnvelope,
  parseSlashCommand,
  buildCommandResponse,
  decideCommand,
  cleanSlackLink,
} from '../src/events.js';

describe('parseSlackEnvelope', () => {
  it('handles the url_verification handshake', () => {
    expect(parseSlackEnvelope({ type: 'url_verification', challenge: 'abc123' })).toEqual({
      kind: 'url_verification',
      challenge: 'abc123',
    });
  });

  it('classifies an event_callback', () => {
    const d = parseSlackEnvelope({
      type: 'event_callback',
      team_id: 'T1',
      event: { type: 'app_mention', channel: 'C1' },
    });
    expect(d).toEqual({ kind: 'event', eventType: 'app_mention', teamId: 'T1', channel: 'C1' });
  });

  it('ignores unknown or malformed envelopes', () => {
    expect(parseSlackEnvelope({ type: 'something_else' }).kind).toBe('ignore');
    expect(parseSlackEnvelope({ type: 'url_verification' }).kind).toBe('ignore');
    expect(parseSlackEnvelope(null).kind).toBe('ignore');
  });
});

describe('parseSlashCommand', () => {
  it('extracts command fields from a form body', () => {
    const form = new URLSearchParams({
      command: '/frontguard',
      text: '  status https://example.com  ',
      user_id: 'U1',
      channel_id: 'C1',
      response_url: 'https://hooks.slack.com/x',
      team_id: 'T1',
    });
    expect(parseSlashCommand(form)).toEqual({
      command: '/frontguard',
      text: 'status https://example.com',
      userId: 'U1',
      channelId: 'C1',
      responseUrl: 'https://hooks.slack.com/x',
      teamId: 'T1',
    });
  });
});

describe('cleanSlackLink', () => {
  it('strips Slack auto-link wrappers', () => {
    expect(cleanSlackLink('<https://example.com>')).toBe('https://example.com');
    expect(cleanSlackLink('<https://example.com|example.com>')).toBe('https://example.com');
    expect(cleanSlackLink('https://example.com')).toBe('https://example.com');
    expect(cleanSlackLink('<https://example.com/?a=1&amp;b=2>')).toBe('https://example.com/?a=1&b=2');
  });
});

describe('decideCommand', () => {
  const base = { command: '/frontguard', userId: 'U1', channelId: 'C1', responseUrl: '', teamId: 'T1' };

  it('returns status with the cleaned URL when valid', () => {
    expect(decideCommand({ ...base, text: 'status https://example.com' })).toEqual({
      kind: 'status',
      url: 'https://example.com',
    });
  });

  it('unwraps Slack auto-linked URLs', () => {
    expect(decideCommand({ ...base, text: 'status <https://example.com|example.com>' })).toEqual({
      kind: 'status',
      url: 'https://example.com',
    });
  });

  it('rejects status with no URL', () => {
    const d = decideCommand({ ...base, text: 'status' });
    expect(d.kind).toBe('status_invalid');
  });

  it('rejects non-https URLs', () => {
    const d = decideCommand({ ...base, text: 'status javascript:alert(1)' });
    expect(d.kind).toBe('status_invalid');
    const http = decideCommand({ ...base, text: 'status http://example.com' });
    expect(http.kind).toBe('status_invalid');
  });

  it('rejects trailing mrkdwn / <!channel> payloads after URL', () => {
    const d = decideCommand({ ...base, text: 'status https://example.com <!channel> *pwn*' });
    expect(d.kind).toBe('status_invalid');
  });

  it('canonicalizes uppercase hostnames and encodes angle brackets', () => {
    const d = decideCommand({ ...base, text: 'status https://EXAMPLE.COM/path?q=<!channel>' });
    expect(d.kind).toBe('status');
    if (d.kind === 'status') {
      expect(d.url).toBe('https://example.com/path?q=%3C!channel%3E');
      expect(d.url).not.toContain('<!channel>');
    }
  });

  it('rejects garbage URLs', () => {
    const d = decideCommand({ ...base, text: 'status https://' });
    expect(d.kind).toBe('status_invalid');
  });

  it('rejects private/internal hosts before forwarding (SSRF)', () => {
    const d = decideCommand({ ...base, text: 'status https://169.254.169.254/' });
    expect(d).toEqual({
      kind: 'status_invalid',
      reason: 'That URL targets a private or internal address and cannot be checked',
    });
  });

  // R-1220
  it('says that a user name or password is the reason, and does not repeat it', () => {
    expect(decideCommand({ ...base, text: 'status https://ann:secret@example.com' })).toEqual({ kind: 'status_invalid', reason: 'That URL has a user name or password in it, so it cannot be checked' });
  });

  it('falls through to help for unknown subcommands', () => {
    expect(decideCommand({ ...base, text: '' })).toEqual({ kind: 'help' });
    expect(decideCommand({ ...base, text: 'wat' })).toEqual({ kind: 'help' });
  });
});

describe('buildCommandResponse', () => {
  const base = { command: '/frontguard', userId: 'U1', channelId: 'C1', responseUrl: '', teamId: 'T1' };

  it('acknowledges a status subcommand with the url', () => {
    const res = buildCommandResponse({ ...base, text: 'status https://example.com' }) as { text: string };
    expect(res.text).toContain('https://example.com');
    expect(res.text).toContain('Queued');
  });

  it('surfaces an error for invalid status input', () => {
    const res = buildCommandResponse({ ...base, text: 'status javascript:alert(1)' }) as { text: string };
    expect(res.text).toContain('https://');
  });

  it('shows help by default', () => {
    const res = buildCommandResponse({ ...base, text: '' }) as { text: string; response_type: string };
    expect(res.response_type).toBe('ephemeral');
    expect(res.text).toContain('/frontguard status');
  });
});
