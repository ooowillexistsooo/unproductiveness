-- unproductiveness schema. Apply with:
--   npx wrangler d1 execute unproductiveness --remote --file=./schema.sql

-- Polls. Votes are number reactions on the poll message, so there is no votes table.
create table if not exists polls (
  id integer primary key autoincrement,
  user_id text not null,
  channel_id text not null,
  message_ts text not null,
  question text not null,
  options text not null,
  closed integer not null default 0,
  created_at integer not null
);

create index if not exists polls_by_channel on polls (channel_id, closed, id);
create index if not exists polls_by_user on polls (user_id, closed, id);
