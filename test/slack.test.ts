import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { toIncomingMessage, verifySlackSignature } from '../src/slack';

const SECRET = 'shhh';
const NOW = 1_796_354_375;

function sign(body: string, timestamp = NOW): string {
  return `v0=${createHmac('sha256', SECRET).update(`v0:${timestamp}:${body}`).digest('hex')}`;
}

describe('verifySlackSignature', () => {
  it('accepts a fresh, correctly signed body', async () => {
    const body = '{"type":"url_verification"}';
    expect(
      await verifySlackSignature({
        signingSecret: SECRET,
        timestamp: String(NOW),
        signature: sign(body),
        body,
        now: NOW,
      }),
    ).toBe(true);
  });

  it('rejects a tampered body or the wrong secret', async () => {
    const body = '{"type":"event_callback"}';
    const base = { timestamp: String(NOW), body, now: NOW };

    expect(
      await verifySlackSignature({ ...base, signingSecret: SECRET, signature: sign('{"type":"other"}') }),
    ).toBe(false);
    expect(
      await verifySlackSignature({ ...base, signingSecret: 'nope', signature: sign(body) }),
    ).toBe(false);
  });

  it('rejects replays older than five minutes', async () => {
    const body = '{}';
    expect(
      await verifySlackSignature({
        signingSecret: SECRET,
        timestamp: String(NOW - 301),
        signature: sign(body, NOW - 301),
        body,
        now: NOW,
      }),
    ).toBe(false);
  });

  it('rejects missing headers', async () => {
    expect(
      await verifySlackSignature({ signingSecret: SECRET, timestamp: null, signature: null, body: '{}' }),
    ).toBe(false);
  });
});

describe('toIncomingMessage', () => {
  it('strips the @mention and threads the reply', () => {
    const message = toIncomingMessage({
      event: {
        type: 'app_mention',
        user: 'U1',
        channel: 'C1',
        ts: '2.0',
        text: '<@U0BOT> remind me tomorrow at 9am to submit the form',
      },
    });

    expect(message).toEqual({
      userId: 'U1',
      channelId: 'C1',
      text: 'remind me tomorrow at 9am to submit the form',
      threadTs: '2.0',
    });
  });

  it('replies inside an existing thread when there is one', () => {
    const message = toIncomingMessage({
      event: { type: 'app_mention', user: 'U1', channel: 'C1', ts: '3.0', thread_ts: '2.0', text: '<@U0BOT> todos' },
    });
    expect(message?.threadTs).toBe('2.0');
  });

  it('takes DMs', () => {
    const message = toIncomingMessage({
      event: { type: 'message', user: 'U1', channel: 'D1', channel_type: 'im', text: 'todos' },
    });
    expect(message).toEqual({ userId: 'U1', channelId: 'D1', text: 'todos' });
  });

  it('ignores bots, edits and channel chatter', () => {
    expect(
      toIncomingMessage({
        event: { type: 'message', user: 'U1', channel: 'C1', channel_type: 'channel', text: 'hi all' },
      }),
    ).toBeNull();
    expect(
      toIncomingMessage({
        event: { type: 'message', user: 'U1', channel: 'D1', channel_type: 'im', bot_id: 'B1', text: 'hi' },
      }),
    ).toBeNull();
    expect(
      toIncomingMessage({
        event: {
          type: 'message',
          subtype: 'message_changed',
          user: 'U1',
          channel: 'D1',
          channel_type: 'im',
          text: 'hi',
        },
      }),
    ).toBeNull();
    expect(toIncomingMessage({ event: { type: 'app_mention', user: 'U1', channel: 'C1', text: '<@U0BOT>' } })).toBeNull();
  });
});
