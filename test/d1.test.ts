import { describe, expect, it } from 'vitest';
import { D1Store } from '../src/d1';
import { createD1 } from './sqlite-d1';

const freshStore = () => new D1Store(createD1());

describe('D1Store', () => {
  it('stores a poll with its options as json and reads it back', async () => {
    const store = freshStore();
    const poll = await store.addPoll({
      userId: 'U1',
      channelId: 'C1',
      messageTs: '1700.0001',
      question: 'lunch?',
      options: ['pizza', 'sushi'],
    });

    expect(poll.id).toBeGreaterThan(0);
    expect(poll.closed).toBe(false);

    const stored = await store.latestOpenPoll('C1');
    expect(stored?.question).toBe('lunch?');
    expect(stored?.options).toEqual(['pizza', 'sushi']);
    expect(stored?.messageTs).toBe('1700.0001');
  });

  it('lists a user open polls newest first, and closed ones only on request', async () => {
    const store = freshStore();
    const first = await store.addPoll({
      userId: 'U1',
      channelId: 'C1',
      messageTs: '1.1',
      question: 'first?',
      options: ['a', 'b'],
    });
    await store.addPoll({ userId: 'U1', channelId: 'C1', messageTs: '1.2', question: 'second?', options: ['a', 'b'] });
    await store.addPoll({ userId: 'U2', channelId: 'C1', messageTs: '1.3', question: 'not mine?', options: ['a', 'b'] });

    expect((await store.listPolls('U1')).map((p) => p.question)).toEqual(['second?', 'first?']);

    await store.closePoll(first.id);
    expect((await store.listPolls('U1')).map((p) => p.question)).toEqual(['second?']);
    expect((await store.listPolls('U1', true)).map((p) => p.question)).toEqual(['second?', 'first?']);
  });

  it('finds the newest open poll per channel, skipping closed ones', async () => {
    const store = freshStore();
    const older = await store.addPoll({
      userId: 'U1',
      channelId: 'C1',
      messageTs: '1.1',
      question: 'older?',
      options: ['a', 'b'],
    });
    await store.addPoll({ userId: 'U1', channelId: 'C1', messageTs: '1.2', question: 'newer?', options: ['a', 'b'] });
    await store.addPoll({ userId: 'U1', channelId: 'C2', messageTs: '1.3', question: 'other channel?', options: ['a', 'b'] });

    expect((await store.latestOpenPoll('C1'))?.question).toBe('newer?');
    expect((await store.latestOpenPoll('C2'))?.question).toBe('other channel?');
    expect(await store.latestOpenPoll('C9')).toBeNull();

    // closing the newest leaves the one before it as the next `end poll` target
    const newer = await store.latestOpenPoll('C1');
    await store.closePoll(newer!.id);
    expect((await store.latestOpenPoll('C1'))?.question).toBe('older?');
    expect(older.closed).toBe(false);
  });
});
