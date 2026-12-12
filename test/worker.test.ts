import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { D1Store } from '../src/d1';
import type { D1Like } from '../src/d1';
import worker from '../src/worker';
import type { Env } from '../src/worker';
import { createD1 } from './sqlite-d1';

const SECRET = 'shhh';
const NOW = Math.floor(Date.now() / 1000);
const BOT = 'UBOT';

interface SlackCall {
  method: string;
  body: Record<string, unknown>;
  /** the ts the fake API handed back, for chat.postMessage */
  ts?: string;
}

let db: D1Like;
let env: Env;
let calls: SlackCall[];
/** emoji -> user ids, as if people had tapped the poll. */
let reactions: Record<string, string[]>;

/** Pretends to be the Slack Web API, including the ballot box. */
function stubSlack(): void {
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = String(url).split('/api/')[1] ?? '';
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const call: SlackCall = { method, body };
    calls.push(call);

    if (method === 'reactions.add') {
      const name = String(body.name);
      reactions[name] = [...(reactions[name] ?? []), BOT];
      return json({ ok: true });
    }

    if (method === 'reactions.get') {
      return json({
        ok: true,
        message: {
          reactions: Object.entries(reactions).map(([name, users]) => ({ name, users })),
        },
      });
    }

    call.ts = `msg-${calls.length}`;
    const reply =
      method === 'chat.postMessage'
        ? { ok: true, ts: call.ts }
        : method === 'auth.test'
          ? { ok: true, user_id: BOT }
          : { ok: true };

    return json(reply);
  });
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

function signedRequest(payload: unknown, timestamp = NOW): Request {
  const body = JSON.stringify(payload);
  const signature = 'v0=' + createHmac('sha256', SECRET).update(`v0:${timestamp}:${body}`).digest('hex');
  return new Request('https://unproductiveness.example.workers.dev/slack/events', {
    method: 'POST',
    headers: {
      'x-slack-request-timestamp': String(timestamp),
      'x-slack-signature': signature,
      'content-type': 'application/json',
    },
    body,
  });
}

async function deliver(request: Request): Promise<Response> {
  const pending: Promise<unknown>[] = [];
  const response = await worker.fetch(request, env, { waitUntil: (p) => pending.push(p) });
  await Promise.all(pending);
  return response;
}

const dm = (text: string) => ({
  type: 'event_callback',
  event: { type: 'message', channel_type: 'im', text, user: 'U1', channel: 'D1' },
});

const mention = (text: string, channel = 'C1') => ({
  type: 'event_callback',
  event: { type: 'app_mention', text: `<@U0BOT> ${text}`, user: 'U1', channel, ts: '111.222' },
});

const posted = () => calls.filter((c) => c.method === 'chat.postMessage');

beforeEach(() => {
  db = createD1();
  env = { DB: db, SLACK_BOT_TOKEN: 'xoxb-test', SLACK_SIGNING_SECRET: SECRET };
  calls = [];
  reactions = {};
  stubSlack();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('worker', () => {
  it('answers a health check', async () => {
    const response = await worker.fetch(
      new Request('https://unproductiveness.example.workers.dev/', { method: 'GET' }),
      env,
      { waitUntil: () => {} },
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('unproductiveness');
  });

  it('only listens on /slack/events', async () => {
    const response = await worker.fetch(
      new Request('https://unproductiveness.example.workers.dev/nope', { method: 'POST', body: '{}' }),
      env,
      { waitUntil: () => {} },
    );
    expect(response.status).toBe(404);
  });

  it('rejects a request without a valid signature', async () => {
    const request = new Request('https://unproductiveness.example.workers.dev/slack/events', {
      method: 'POST',
      headers: { 'x-slack-request-timestamp': String(NOW), 'x-slack-signature': 'v0=deadbeef' },
      body: JSON.stringify(dm('polls')),
    });
    const response = await deliver(request);
    expect(response.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it('echoes the url_verification challenge', async () => {
    const response = await deliver(signedRequest({ type: 'url_verification', challenge: 'abc123' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ challenge: 'abc123' });
  });

  it('runs a poll end to end: post, seed reactions, store, tally, close', async () => {
    await deliver(signedRequest(mention('poll lunch? | pizza | sushi')));

    const [pollMessage] = posted();
    expect(String(pollMessage.body.text)).toContain(':one: pizza');
    expect(pollMessage.body.thread_ts).toBe('111.222');

    // the bot seeded both options, so nobody has voted yet
    const seeded = calls.filter((c) => c.method === 'reactions.add').map((c) => c.body.name);
    expect(seeded).toEqual(['one', 'two']);

    const store = new D1Store(db);
    const stored = await store.latestOpenPoll('C1');
    expect(stored?.question).toBe('lunch?');
    expect(stored?.options).toEqual(['pizza', 'sushi']);

    // two people vote pizza, one votes sushi
    reactions.one = [BOT, 'U1', 'U2'];
    reactions.two = [BOT, 'U3'];
    calls = [];

    await deliver(signedRequest(mention('end poll')));
    const update = calls.find((c) => c.method === 'chat.update');
    expect(String(update?.body.text)).toContain('poll closed · 3 votes from 3 people');
    expect(update?.body.ts).toBe(pollMessage.ts);
    expect(await store.latestOpenPoll('C1')).toBeNull();
  });

  it('tallies without closing on `poll results`', async () => {
    await deliver(signedRequest(dm('poll tea? | chai | green')));
    const ts = posted()[0].ts;
    reactions.one = [BOT, 'U1'];
    calls = [];

    await deliver(signedRequest(dm('poll results')));

    const reply = posted()[0];
    expect(reply.body.channel).toBe('D1');
    expect(String(reply.body.text)).toContain(':one: chai · *1* vote');
    expect(calls.some((c) => c.method === 'chat.update')).toBe(false);
    expect((await new D1Store(db).latestOpenPoll('D1'))?.messageTs).toBe(ts);
  });

  it('says what to do when the reactions scope is missing', async () => {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const method = String(url).split('/api/')[1] ?? '';
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ method, body, ts: 'msg-1' });
      if (method === 'reactions.add') return json({ ok: false, error: 'missing_scope' });
      return json(method === 'chat.postMessage' ? { ok: true, ts: 'msg-1' } : { ok: true });
    });

    await deliver(signedRequest(dm('poll lunch? | pizza | sushi')));

    const reply = posted().at(-1);
    expect(String(reply?.body.text)).toContain('reactions:write');
    expect(await new D1Store(db).latestOpenPoll('D1')).toBeNull();
  });

  it('answers ordinary chatter with the help text', async () => {
    await deliver(signedRequest(dm('hello')));

    const reply = posted()[0];
    expect(String(reply.body.text)).toContain('reaction polls');
    expect(String(reply.body.text)).toContain('poll lunch? | pizza | sushi | tacos');
  });

  it('explains a broken poll instead of posting nothing', async () => {
    await deliver(signedRequest(dm('poll lunch?')));

    const reply = posted()[0];
    expect(String(reply.body.text)).toContain('options');
  });
});
