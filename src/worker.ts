import { D1Store } from './d1';
import type { D1Like } from './d1';
import { HELP, handlePollCommand, parsePollCommand } from './polls';
import type { PollDeps, PollSlack } from './polls';
import { toIncomingMessage, verifySlackSignature } from './slack';
import type { IncomingMessage, SlackEventPayload } from './slack';

export interface Env {
  DB: D1Like;
  SLACK_BOT_TOKEN: string;
  SLACK_SIGNING_SECRET: string;
}

export interface Ctx {
  waitUntil(promise: Promise<unknown>): void;
}

const SLACK_API = 'https://slack.com/api';
const BROKE_REPLY = 'something broke on my side, try that again?';

async function callSlack(
  env: Env,
  method: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const response = await fetch(`${SLACK_API}/${method}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json; charset=utf-8',
      authorization: `Bearer ${env.SLACK_BOT_TOKEN}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    console.error(`[slack] ${method} http ${response.status}`);
    return { ok: false };
  }

  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (data.ok !== true) console.error(`[slack] ${method} failed: ${String(data.error ?? 'unknown')}`);
  return data;
}

/** Returns the message timestamp, or null when Slack refused. */
async function postMessage(
  env: Env,
  channel: string,
  text: string,
  threadTs?: string,
): Promise<string | null> {
  const data = await callSlack(env, 'chat.postMessage', {
    channel,
    text,
    unfurl_links: false,
    unfurl_media: false,
    ...(threadTs ? { thread_ts: threadTs } : {}),
  });
  return data.ok === true ? String(data.ts) : null;
}

async function updateMessage(env: Env, channel: string, ts: string, text: string): Promise<void> {
  await callSlack(env, 'chat.update', { channel, ts, text });
}

/** `already_reacted` still means the vote option is tappable. */
async function addReaction(env: Env, channel: string, ts: string, emoji: string): Promise<boolean> {
  const data = await callSlack(env, 'reactions.add', { channel, timestamp: ts, name: emoji });
  return data.ok === true || data.error === 'already_reacted';
}

/** emoji name -> user ids, for one message. */
async function reactionsFor(env: Env, channel: string, ts: string): Promise<Record<string, string[]>> {
  const data = await callSlack(env, 'reactions.get', { channel, timestamp: ts, full: true });
  const message = data.message as { reactions?: { name?: string; users?: string[] }[] } | undefined;
  const votes: Record<string, string[]> = {};
  for (const reaction of message?.reactions ?? []) {
    if (reaction.name) votes[reaction.name] = reaction.users ?? [];
  }
  return votes;
}

let botUser: Promise<string | null> | null = null;

/** Cached for the isolate's life; the bot's own id never changes. */
function botUserId(env: Env): Promise<string | null> {
  if (!botUser) {
    botUser = callSlack(env, 'auth.test', {}).then((data) =>
      data.ok === true && typeof data.user_id === 'string' ? data.user_id : null,
    );
  }
  return botUser;
}

function slackPoll(env: Env): PollSlack {
  return {
    post: (channelId, text, threadTs) => postMessage(env, channelId, text, threadTs),
    update: (channelId, ts, text) => updateMessage(env, channelId, ts, text),
    react: (channelId, ts, emoji) => addReaction(env, channelId, ts, emoji),
    votes: (channelId, ts) => reactionsFor(env, channelId, ts),
    botUserId: () => botUserId(env),
  };
}

function buildDeps(env: Env, message: IncomingMessage): PollDeps {
  return {
    store: new D1Store(env.DB),
    slack: slackPoll(env),
    userId: message.userId,
    channelId: message.channelId,
    threadTs: message.threadTs,
  };
}

async function respond(env: Env, message: IncomingMessage): Promise<void> {
  const command = parsePollCommand(message.text);

  let reply: string;
  if (!command) {
    reply = HELP;
  } else {
    try {
      reply = await handlePollCommand(command, buildDeps(env, message));
    } catch (err) {
      console.error('[unproductiveness] handling failed', err);
      reply = BROKE_REPLY;
    }
  }

  await postMessage(env, message.channelId, reply, message.threadTs);
}

export default {
  async fetch(request: Request, env: Env, ctx: Ctx): Promise<Response> {
    const url = new URL(request.url);

    if (request.method !== 'POST') return new Response('unproductiveness is running', { status: 200 });
    if (url.pathname !== '/slack/events') return new Response('not found', { status: 404 });

    const body = await request.text();
    const valid = await verifySlackSignature({
      signingSecret: env.SLACK_SIGNING_SECRET,
      timestamp: request.headers.get('x-slack-request-timestamp'),
      signature: request.headers.get('x-slack-signature'),
      body,
    });
    if (!valid) return new Response('bad signature', { status: 401 });

    let payload: SlackEventPayload;
    try {
      payload = JSON.parse(body) as SlackEventPayload;
    } catch {
      return new Response('bad json', { status: 400 });
    }

    if (payload.type === 'url_verification') {
      return Response.json({ challenge: payload.challenge ?? '' });
    }

    const message = toIncomingMessage(payload);
    if (message) {
      ctx.waitUntil(
        respond(env, message).catch((err) => console.error('[unproductiveness] respond failed', err)),
      );
    }

    // Ack immediately: Slack retries anything slower than 3s.
    return new Response('', { status: 200 });
  },
};
