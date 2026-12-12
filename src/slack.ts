/**
 * Slack request verification and event normalisation, kept separate from the
 * Worker so it can be tested without the runtime.
 */

export interface SlackEventPayload {
  type?: string;
  challenge?: string;
  event?: {
    type?: string;
    text?: string;
    user?: string;
    channel?: string;
    channel_type?: string;
    ts?: string;
    thread_ts?: string;
    bot_id?: string;
    subtype?: string;
  };
}

export interface IncomingMessage {
  userId: string;
  channelId: string;
  text: string;
  /** Set for channel @mentions so replies stay in the thread. */
  threadTs?: string;
}

const encoder = new TextEncoder();

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return Array.from(new Uint8Array(signature))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length === b.length ? 0 : 1;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export interface SignatureInput {
  signingSecret: string;
  timestamp: string | null;
  signature: string | null;
  body: string;
  /** Seconds since epoch; defaults to now. */
  now?: number;
  maxSkewSeconds?: number;
}

/** `X-Slack-Signature` is `v0=` + HMAC-SHA256(secret, `v0:${timestamp}:${body}`). */
export async function verifySlackSignature(input: SignatureInput): Promise<boolean> {
  const { timestamp, signature, signingSecret } = input;
  if (!timestamp || !signature || !signingSecret) return false;

  const sentAt = Number(timestamp);
  if (!Number.isFinite(sentAt)) return false;

  const now = input.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - sentAt) > (input.maxSkewSeconds ?? 300)) return false;

  const expected = `v0=${await hmacHex(signingSecret, `v0:${timestamp}:${input.body}`)}`;
  return constantTimeEqual(expected, signature);
}

/** DMs and @mentions only; ignores bot messages, edits and joins. */
export function toIncomingMessage(payload: SlackEventPayload): IncomingMessage | null {
  const event = payload.event;
  if (!event || !event.text || !event.user || !event.channel) return null;
  if (event.bot_id || event.subtype) return null;

  if (event.type === 'app_mention') {
    const text = event.text.replace(/<@[A-Z0-9]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text) return null;
    return {
      userId: event.user,
      channelId: event.channel,
      text,
      threadTs: event.thread_ts ?? event.ts,
    };
  }

  if (event.type === 'message' && event.channel_type === 'im') {
    const text = event.text.trim();
    if (!text) return null;
    return { userId: event.user, channelId: event.channel, text };
  }

  return null;
}
