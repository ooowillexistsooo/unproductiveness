import { describe, expect, it } from 'vitest';
import {
  MAX_OPTIONS,
  handlePollCommand,
  parsePollCommand,
  renderPoll,
  tallyVotes,
} from '../src/polls';
import type { PollSlack } from '../src/polls';
import { MemoryStore } from '../src/store';

const BOT = 'UBOT';

interface Fake extends PollSlack {
  posts: { channelId: string; text: string; threadTs?: string }[];
  updates: { ts: string; text: string }[];
  /** emoji -> users, as if people had tapped reactions. */
  reactions: Record<string, string[]>;
  failReactions: boolean;
}

function fakeSlack(): Fake {
  const state: Fake = {
    posts: [],
    updates: [],
    reactions: {},
    failReactions: false,
    async post(channelId, text, threadTs) {
      state.posts.push({ channelId, text, threadTs });
      return '1700.0001';
    },
    async update(_channelId, ts, text) {
      state.updates.push({ ts, text });
    },
    async react(_channelId, _ts, emoji) {
      if (state.failReactions) return false;
      state.reactions[emoji] = [...(state.reactions[emoji] ?? []), BOT];
      return true;
    },
    async votes() {
      return state.reactions;
    },
    async botUserId() {
      return BOT;
    },
  };
  return state;
}

function deps(slack: PollSlack) {
  return {
    store: new MemoryStore(),
    slack,
    userId: 'U1',
    channelId: 'C1',
    threadTs: '1700.0000',
  };
}

describe('parsePollCommand', () => {
  it('reads a pipe separated poll', () => {
    expect(parsePollCommand('poll lunch? | pizza | sushi')).toEqual({
      kind: 'create',
      question: 'lunch?',
      options: ['pizza', 'sushi'],
    });
  });

  it('reads a colon separated poll', () => {
    expect(parsePollCommand('poll best editor: neovim, zed, vscode')).toEqual({
      kind: 'create',
      question: 'best editor',
      options: ['neovim', 'zed', 'vscode'],
    });
  });

  it('drops duplicate and blank options', () => {
    const command = parsePollCommand('poll tea? | chai | Chai | | green');
    expect(command).toMatchObject({ kind: 'create', options: ['chai', 'green'] });
  });

  it('explains the format when options are missing', () => {
    expect(parsePollCommand('poll lunch?')).toMatchObject({ kind: 'bad' });
    expect(parsePollCommand('poll lunch? | pizza')).toMatchObject({ kind: 'bad' });
  });

  it('refuses more options than there are number reactions', () => {
    const many = Array.from({ length: MAX_OPTIONS + 1 }, (_, i) => `opt${i}`).join(' | ');
    expect(parsePollCommand(`poll too many | ${many}`)).toMatchObject({ kind: 'bad' });
  });

  it('knows results, end and list', () => {
    expect(parsePollCommand('poll results')).toEqual({ kind: 'results' });
    expect(parsePollCommand('poll tally')).toEqual({ kind: 'results' });
    expect(parsePollCommand('end poll')).toEqual({ kind: 'end' });
    expect(parsePollCommand('close poll')).toEqual({ kind: 'end' });
    expect(parsePollCommand('polls')).toEqual({ kind: 'list' });
  });

  it('leaves ordinary messages alone', () => {
    expect(parsePollCommand('remind me to vote on the poll')).toBeNull();
    expect(parsePollCommand('polling is boring')).toBeNull();
    expect(parsePollCommand('')).toBeNull();
  });
});

describe('tallyVotes', () => {
  it('does not count the bot seeding reactions as votes', () => {
    const tally = tallyVotes(['a', 'b'], { one: [BOT, 'U1', 'U2'], two: [BOT] }, BOT);
    expect(tally.counts).toEqual([2, 0]);
    expect(tally.votes).toBe(2);
    expect(tally.voters).toBe(2);
  });

  it('counts a person who voted twice once as a voter', () => {
    const tally = tallyVotes(['a', 'b'], { one: [BOT, 'U1'], two: [BOT, 'U1'] }, BOT);
    expect(tally.counts).toEqual([1, 1]);
    expect(tally.votes).toBe(2);
    expect(tally.voters).toBe(1);
  });

  it('ignores reactions that are not options', () => {
    const tally = tallyVotes(['a'], { one: [BOT, 'U1'], taco: ['U9'] }, BOT);
    expect(tally.counts).toEqual([1]);
    expect(tally.votes).toBe(1);
  });
});

describe('renderPoll', () => {
  it('shows numbered options and the voting hint', () => {
    const body = renderPoll({ question: 'lunch?', options: ['pizza', 'sushi'] });
    expect(body).toContain(':bar_chart: *lunch?*');
    expect(body).toContain(':one: pizza');
    expect(body).toContain(':two: sushi');
    expect(body).toContain('`end poll`');
  });

  it('shows counts when closed', () => {
    const body = renderPoll(
      { question: 'lunch?', options: ['pizza', 'sushi'] },
      { tally: { counts: [2, 1], votes: 3, voters: 2 }, closed: true },
    );
    expect(body).toContain(':one: pizza · *2* votes');
    expect(body).toContain('poll closed · 3 votes from 2 people');
  });

  it('uses singulars for one vote from one person', () => {
    const body = renderPoll(
      { question: 'lunch?', options: ['pizza', 'sushi'] },
      { tally: { counts: [1, 0], votes: 1, voters: 1 } },
    );
    expect(body).toContain('1 vote from 1 person');
  });
});

describe('handlePollCommand', () => {
  it('posts a poll, seeds a reaction per option and stores it', async () => {
    const slack = fakeSlack();
    const d = deps(slack);
    const reply = await handlePollCommand({ kind: 'create', question: 'lunch?', options: ['pizza', 'sushi'] }, d);

    expect(slack.posts).toHaveLength(1);
    expect(slack.posts[0].threadTs).toBe('1700.0000');
    expect(slack.posts[0].text).toContain(':one: pizza');
    expect(Object.keys(slack.reactions)).toEqual(['one', 'two']);
    expect(reply).toContain('poll up');

    const stored = await d.store.latestOpenPoll('C1');
    expect(stored?.question).toBe('lunch?');
    expect(stored?.messageTs).toBe('1700.0001');
  });

  it('says the reactions scope is missing when seeding fails', async () => {
    const slack = fakeSlack();
    slack.failReactions = true;
    const d = deps(slack);
    const reply = await handlePollCommand({ kind: 'create', question: 'lunch?', options: ['pizza', 'sushi'] }, d);

    expect(reply).toContain('reactions:write');
    expect(slack.updates[0].text).toContain(':warning:');
    expect(await d.store.latestOpenPoll('C1')).toBeNull();
  });

  it('tallies the newest open poll without closing it', async () => {
    const slack = fakeSlack();
    const d = deps(slack);
    await handlePollCommand({ kind: 'create', question: 'lunch?', options: ['pizza', 'sushi'] }, d);
    slack.reactions.two.push('U2', 'U3');

    const reply = await handlePollCommand({ kind: 'results' }, d);

    expect(reply).toContain(':two: sushi · *2* votes');
    expect(reply).toContain('still open');
    expect(slack.updates).toHaveLength(0);
    expect(await d.store.latestOpenPoll('C1')).not.toBeNull();
  });

  it('edits the message and closes the poll on end', async () => {
    const slack = fakeSlack();
    const d = deps(slack);
    await handlePollCommand({ kind: 'create', question: 'lunch?', options: ['pizza', 'sushi'] }, d);
    slack.reactions.one.push('U2');

    const reply = await handlePollCommand({ kind: 'end' }, d);

    expect(reply).toContain('closed *lunch?*');
    expect(slack.updates[0].text).toContain('poll closed');
    expect(await d.store.latestOpenPoll('C1')).toBeNull();
    expect(await handlePollCommand({ kind: 'results' }, d)).toContain('no open poll');
  });

  it('lists the polls the user opened', async () => {
    const slack = fakeSlack();
    const d = deps(slack);
    await handlePollCommand({ kind: 'create', question: 'lunch?', options: ['pizza', 'sushi'] }, d);

    const reply = await handlePollCommand({ kind: 'list' }, d);
    expect(reply).toContain('lunch?');
    expect(reply).toContain('2 options');
  });
});
