import type { NewPoll, Poll, Store } from './store';

/** The slice of the D1 API this store needs. Keeps the package dependency-free. */
export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  all<T = unknown>(): Promise<{ results?: T[] }>;
  first<T = unknown>(): Promise<T | null>;
  run(): Promise<unknown>;
}

export interface D1Like {
  prepare(sql: string): D1Statement;
}

interface PollRow {
  id: number;
  user_id: string;
  channel_id: string;
  message_ts: string;
  question: string;
  options: string;
  closed: number;
  created_at: number;
}

/** Options are stored as a JSON array, so a poll is still one row. */
function parseOptions(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((option): option is string => typeof option === 'string') : [];
  } catch {
    return [];
  }
}

const toPoll = (row: PollRow): Poll => ({
  id: row.id,
  userId: row.user_id,
  channelId: row.channel_id,
  messageTs: row.message_ts,
  question: row.question,
  options: parseOptions(row.options),
  closed: row.closed !== 0,
  createdAt: row.created_at,
});

/** D1-backed store. Schema lives in schema.sql. */
export class D1Store implements Store {
  constructor(private readonly db: D1Like) {}

  async addPoll(poll: NewPoll): Promise<Poll> {
    const createdAt = Date.now();
    const { results } = await this.db
      .prepare(
        'insert into polls (user_id, channel_id, message_ts, question, options, closed, created_at) values (?, ?, ?, ?, ?, 0, ?) returning *',
      )
      .bind(poll.userId, poll.channelId, poll.messageTs, poll.question, JSON.stringify(poll.options), createdAt)
      .all<PollRow>();
    const row = results?.[0];
    return row ? toPoll(row) : { id: 0, closed: false, createdAt, ...poll };
  }

  async listPolls(userId: string, includeClosed = false): Promise<Poll[]> {
    const sql = includeClosed
      ? 'select * from polls where user_id = ? order by id desc'
      : 'select * from polls where user_id = ? and closed = 0 order by id desc';
    const { results } = await this.db.prepare(sql).bind(userId).all<PollRow>();
    return (results ?? []).map(toPoll);
  }

  async latestOpenPoll(channelId: string): Promise<Poll | null> {
    const row = await this.db
      .prepare('select * from polls where channel_id = ? and closed = 0 order by id desc limit 1')
      .bind(channelId)
      .first<PollRow>();
    return row ? toPoll(row) : null;
  }

  async closePoll(id: number): Promise<void> {
    await this.db.prepare('update polls set closed = 1 where id = ?').bind(id).run();
  }
}
