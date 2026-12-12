/** A poll message. Votes are number reactions on that one message, so no vote rows. */
export interface Poll {
  id: number;
  userId: string;
  channelId: string;
  messageTs: string;
  question: string;
  options: string[];
  closed: boolean;
  createdAt: number;
}

/** What a new poll needs. The message timestamp comes back from Slack, not the user. */
export interface NewPoll {
  userId: string;
  channelId: string;
  messageTs: string;
  question: string;
  options: string[];
}

/**
 * The only thing this bot remembers: which message in which channel is a poll.
 * Both the D1 store (production) and the in-memory store (tests) implement this,
 * so the poll code never knows which one it is talking to.
 */
export interface Store {
  addPoll(poll: NewPoll): Promise<Poll>;
  /** Newest first. */
  listPolls(userId: string, includeClosed?: boolean): Promise<Poll[]>;
  /** Newest still-open poll in a channel: the one `end poll` closes. */
  latestOpenPoll(channelId: string): Promise<Poll | null>;
  closePoll(id: number): Promise<void>;
}

/** In-memory implementation for tests and local experiments. */
export class MemoryStore implements Store {
  private polls: Poll[] = [];
  private seq = 1;

  async addPoll(poll: NewPoll): Promise<Poll> {
    const stored: Poll = { id: this.seq++, closed: false, createdAt: Date.now(), ...poll };
    this.polls.push(stored);
    return stored;
  }

  async listPolls(userId: string, includeClosed = false): Promise<Poll[]> {
    return this.polls
      .filter((poll) => poll.userId === userId && (includeClosed || !poll.closed))
      .slice()
      .reverse();
  }

  async latestOpenPoll(channelId: string): Promise<Poll | null> {
    const open = this.polls.filter((poll) => poll.channelId === channelId && !poll.closed);
    return open.length ? open[open.length - 1] : null;
  }

  async closePoll(id: number): Promise<void> {
    const poll = this.polls.find((candidate) => candidate.id === id);
    if (poll) poll.closed = true;
  }
}
