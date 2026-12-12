# unproductiveness

A Slack bot that runs polls. That's the whole product. It has no todos, no reminders, no memory, no model behind it: it posts a poll, counts taps, and stays out of the way.

Reaction polls, because they need nothing but the Slack API:

```
you:  @unproductiveness poll lunch? | pizza | sushi | tacos
bot:  📊 *lunch?*

      1️⃣ pizza
      2️⃣ sushi
      3️⃣ tacos

      tap a number to vote · `poll results` for a tally · `end poll` to close
```

The bot adds one number reaction per option, so voting is a single tap. Votes are those reactions, so Slack is the ballot box and `reactions.get` is the count: no votes table, no interactivity URL, nothing to keep in sync.

## Commands

| what you type | what happens |
| --- | --- |
| `poll lunch? \| pizza \| sushi \| tacos` | posts the poll, seeds a number reaction per option |
| `poll lunch: pizza, sushi, tacos` | same thing, commas instead of pipes |
| `poll results` (or `poll tally`) | posts the current tally, poll stays open |
| `end poll` (or `close poll`) | posts the tally and edits the poll message closed |
| `polls` | lists the polls you still have open |

Rules that come from the medium:

- two to nine options, since Slack's number reactions only go up to nine (`:keycap_ten:` exists and looks wrong next to the rest)
- reaction polls cannot enforce a single choice. Someone can tap two options, and the tally counts both taps.
- a poll needs a channel, so start it with an @mention where people can see it. A poll in a DM has exactly one voter.

## Setup

```sh
npm install
npx wrangler login
npx wrangler deploy
npx wrangler d1 execute unproductiveness --remote --file=./schema.sql
```

The D1 database is created on first deploy: the `DB` binding in `wrangler.jsonc` names `unproductiveness` and leaves out `database_id` on purpose. Then set the two secrets and the Slack app:

```sh
npx wrangler secret put SLACK_BOT_TOKEN      # xoxb-...
npx wrangler secret put SLACK_SIGNING_SECRET # from the app's Basic Information page
```

1. Create the app from `manifest.json` at https://api.slack.com/apps (Create New App → From an app manifest), swapping `YOUR-SUBDOMAIN` for your workers.dev subdomain.
2. Install it to the workspace and copy the bot token and signing secret into the two secrets above.
3. Invite the bot to a channel and mention it.

Scopes it needs, all in the manifest: `app_mentions:read`, `chat:write`, `im:history`, `im:read`, `im:write`, `reactions:read`, `reactions:write`, `users:read`.

No terminal? Create the app from the manifest in the dashboard, then paste `src/worker.ts` into a Worker in the Cloudflare dashboard, add a D1 database bound as `DB`, and run `schema.sql` in the D1 console. Same result, more clicking.

## Local dev

```sh
cp .dev.vars.example .dev.vars   # add the bot token and signing secret
npm run dev                      # http://localhost:8787/slack/events
cloudflared tunnel --url http://localhost:8787
```

Point the app's request URL at the tunnel, and polls work against your local Worker.

## Layout

| file | what's in it |
| --- | --- |
| `src/worker.ts` | fetch handler: signature check, 3s ack, then work in `waitUntil`; the Slack API calls |
| `src/polls.ts` | parsing, message rendering, reaction tallying, the command handlers |
| `src/store.ts` | the `Store` interface (polls only) plus an in-memory implementation for tests |
| `src/d1.ts` | the D1 implementation |
| `schema.sql` | one table, `polls`; there is no votes table |

## Checks

```sh
npm run typecheck # tsc, source and tests
npm test          # vitest, 38 tests
npm run build     # wrangler deploy --dry-run, bundles without deploying
```

## How a poll is tracked

`polls` holds `id, user_id, channel_id, message_ts, question, options` (a JSON array), `closed` and `created_at`. `poll results` and `end poll` both look up the newest open poll in the channel, read `reactions.get` with `full: true`, and subtract the bot's own seeding reactions so its taps don't count as opinions. `end poll` also flips `closed` and rewrites the message with the final counts.

## Limits

Reaction counts are capped by Slack's API on very large messages, and the tally is a snapshot: `poll results` reads the reactions at the moment you ask, so nothing is stored per vote and the poll keeps collecting taps until `end poll`.

If the bot cannot add reactions at all, it edits the poll message into a warning naming the missing `reactions:write` scope instead of pretending the poll works.
