import type { Poll, Store } from './store';

/**
 * Polls, reaction flavoured. The bot posts one message with numbered options and
 * seeds a number reaction for each, so voting is a tap and there is nothing to
 * store per vote: Slack is the ballot box and `reactions.get` is the count.
 */

/** Number reactions, in option order. Ten would need `keycap_ten`, so nine it is. */
export const VOTE_EMOJI = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'] as const;
export const MAX_OPTIONS = VOTE_EMOJI.length;
export const MIN_OPTIONS = 2;

/** The Slack methods a poll needs. The Worker supplies the real one, tests a fake. */
export interface PollSlack {
  post(channelId: string, text: string, threadTs?: string): Promise<string | null>;
  update(channelId: string, ts: string, text: string): Promise<void>;
  /** Adds a reaction to a message. False when Slack refused. */
  react(channelId: string, ts: string, emoji: string): Promise<boolean>;
  /** Emoji name -> everyone who reacted with it, the bot included. */
  votes(channelId: string, ts: string): Promise<Record<string, string[]>>;
  /** The bot's own user id, so its seeding reactions do not count as votes. */
  botUserId(): Promise<string | null>;
}

export interface PollDeps {
  store: Store;
  slack: PollSlack;
  userId: string;
  channelId: string;
  threadTs?: string;
}

export type PollCommand =
  | { kind: 'create'; question: string; options: string[] }
  | { kind: 'results' }
  | { kind: 'end' }
  | { kind: 'list' }
  | { kind: 'bad'; message: string };

const LIST = /^polls$/i;
const END = /^(?:end|close)\s+poll$/i;
const RESULTS = /^poll\s+(?:results?|tally)$/i;
const CREATE = /^poll[:,]?\s+([\s\S]+)$/i;

const HOW_TO = 'like this: `poll lunch? | pizza | sushi | tacos`';

export const HELP = [
  '*unproductiveness* runs reaction polls.',
  '',
  '`poll lunch? | pizza | sushi | tacos` starts one',
  '`poll results` tallies the newest open poll in this channel',
  '`end poll` closes it and edits the message with the final counts',
  '`polls` lists the polls you have open',
  '',
  'or `poll lunch: pizza, sushi, tacos` if pipes feel aggressive.',
  'people vote by tapping a number reaction, so one tap is one vote (and yes, they can tap two).',
].join('\n');

function bad(message: string): PollCommand {
  return { kind: 'bad', message };
}

/** Turns the bit after `poll` into a question and some options, or an explanation. */
function parseCreate(body: string): PollCommand {
  const text = body.trim();
  if (!text) return bad(`what should the poll ask? ${HOW_TO}`);

  let question = '';
  let options: string[] = [];

  if (text.includes('|')) {
    const [head, ...rest] = text.split('|').map((part) => part.trim());
    question = head;
    options = rest;
  } else {
    // `poll lunch: pizza, sushi, tacos`
    const colon = text.indexOf(':');
    if (colon === -1) return bad(`i need the options separated by \`|\`. ${HOW_TO}`);
    question = text.slice(0, colon).trim();
    options = text
      .slice(colon + 1)
      .split(/\s*[,/]\s*|\s+\+\s+/)
      .map((option) => option.trim());
  }

  if (!question) return bad(`the poll needs a question. ${HOW_TO}`);

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const option of options) {
    if (!option) continue;
    const key = option.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(option);
  }

  if (unique.length < MIN_OPTIONS) return bad(`a poll needs at least ${MIN_OPTIONS} options. ${HOW_TO}`);
  if (unique.length > MAX_OPTIONS) {
    return bad(`that is ${unique.length} options, and i can only do ${MAX_OPTIONS}.`);
  }

  return { kind: 'create', question, options: unique };
}

/** Null means "not a poll command", so the worker can answer with the help text instead. */
export function parsePollCommand(text: string): PollCommand | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (LIST.test(trimmed)) return { kind: 'list' };
  if (END.test(trimmed)) return { kind: 'end' };
  if (RESULTS.test(trimmed)) return { kind: 'results' };

  const create = CREATE.exec(trimmed);
  return create ? parseCreate(create[1]) : null;
}

export interface Tally {
  /** Votes per option, in option order. */
  counts: number[];
  votes: number;
  voters: number;
}

/**
 * Counts reactions into votes. The bot's own seeding reactions are on the same
 * message, so they are subtracted instead of counting as somebody's opinion.
 */
export function tallyVotes(
  options: string[],
  reactions: Record<string, string[]>,
  botUserId: string | null,
): Tally {
  const voters = new Set<string>();
  const counts = options.map((_, index) => {
    const users = (reactions[VOTE_EMOJI[index]] ?? []).filter((user) => user !== botUserId);
    for (const user of users) voters.add(user);
    return users.length;
  });

  return { counts, votes: counts.reduce((sum, count) => sum + count, 0), voters: voters.size };
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

/** The poll message body, with counts when there is a tally and the hint when there is not. */
export function renderPoll(
  poll: Pick<Poll, 'question' | 'options'>,
  options: { tally?: Tally; closed?: boolean } = {},
): string {
  const { tally, closed = false } = options;
  const lines = [`:bar_chart: *${poll.question}*`, ''];

  poll.options.forEach((option, index) => {
    const emoji = `:${VOTE_EMOJI[index]}:`;
    if (tally) {
      const votes = tally.counts[index];
      lines.push(`${emoji} ${option} · *${votes}* ${plural(votes, 'vote', 'votes')}`);
    } else {
      lines.push(`${emoji} ${option}`);
    }
  });

  lines.push('');

  if (tally) {
    const closedNote = closed ? 'poll closed · ' : '';
    lines.push(
      `${closedNote}${tally.votes} ${plural(tally.votes, 'vote', 'votes')} from ${tally.voters} ${plural(tally.voters, 'person', 'people')}`,
    );
    if (!closed) lines.push('still open · `end poll` to close it');
  } else {
    lines.push('tap a number to vote · `poll results` for a tally · `end poll` to close');
  }

  return lines.join('\n');
}

function link(channelId: string, ts: string): string {
  return `https://slack.com/archives/${channelId}/p/${ts.replace('.', '')}`;
}

export async function startPoll(question: string, options: string[], deps: PollDeps): Promise<string> {
  const ts = await deps.slack.post(deps.channelId, renderPoll({ question, options }), deps.threadTs);
  if (!ts) return "slack wouldn't let me post the poll here. invite me to the channel and try again.";

  let seeded = 0;
  for (let index = 0; index < options.length; index++) {
    if (await deps.slack.react(deps.channelId, ts, VOTE_EMOJI[index])) seeded++;
  }

  if (seeded === 0) {
    await deps.slack.update(
      deps.channelId,
      ts,
      [
        ':warning: i could not add the number reactions, so nobody can vote yet.',
        'the slack app is missing the *reactions:write* scope. add it, reinstall the app, then `poll ...` again.',
        '',
        renderPoll({ question, options }),
      ].join('\n'),
    );
    return 'the poll is posted but i cannot add reactions to it, so voting is off. i need the reactions:write scope on the slack app.';
  }

  const poll = await deps.store.addPoll({
    userId: deps.userId,
    channelId: deps.channelId,
    messageTs: ts,
    question,
    options,
  });
  if (!poll.id) console.error('[polls] stored a poll without an id');

  const missing = options.length - seeded;
  return [
    `poll up: *${question}* · ${options.length} options`,
    missing > 0 ? `(${missing} of the number reactions failed, so those options may not be votable)` : '',
    `${link(deps.channelId, ts)} · \`poll results\` for a tally, \`end poll\` to close`,
  ]
    .filter(Boolean)
    .join('\n');
}

async function countPoll(poll: Poll, deps: PollDeps): Promise<Tally> {
  const reactions = await deps.slack.votes(deps.channelId, poll.messageTs);
  const botUserId = await deps.slack.botUserId();
  return tallyVotes(poll.options, reactions, botUserId);
}

async function showResults(deps: PollDeps, close: boolean): Promise<string> {
  const poll = await deps.store.latestOpenPoll(deps.channelId);
  if (!poll) return 'no open poll in this channel. `poll question? | option | option` starts one.';

  const tally = await countPoll(poll, deps);
  const body = renderPoll(poll, { tally, closed: close });

  if (close) {
    await deps.slack.update(deps.channelId, poll.messageTs, body);
    await deps.store.closePoll(poll.id);
    return `closed *${poll.question}* · ${tally.votes} ${plural(tally.votes, 'vote', 'votes')} from ${tally.voters} ${plural(tally.voters, 'person', 'people')}`;
  }

  return body;
}

async function listPolls(deps: PollDeps): Promise<string> {
  const polls = await deps.store.listPolls(deps.userId);
  if (!polls.length) return 'you have no open polls. `poll question? | option | option` starts one.';
  const lines = polls.map((poll, index) => `${index + 1}. ${poll.question} (${poll.options.length} options)`);
  return ['*your open polls*', ...lines, '', '`end poll` closes the newest one in this channel'].join('\n');
}

export async function handlePollCommand(command: PollCommand, deps: PollDeps): Promise<string> {
  switch (command.kind) {
    case 'bad':
      return command.message;

    case 'create':
      return startPoll(command.question, command.options, deps);

    case 'results':
      return showResults(deps, false);

    case 'end':
      return showResults(deps, true);

    case 'list':
      return listPolls(deps);
  }
}
