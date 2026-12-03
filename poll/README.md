# AI with Jay polls

Anonymous polls at the bottom of the AI with Jay pages. This folder is the whole thing, published so anyone
can check what a vote does.

## What a vote does

1. The page script (`/poll.js` in this repo) sends the option you picked to the poll service:
   `POST /polls/<poll id>/vote` with `{"option":"<option id>"}`. Nothing else is sent: no cookie, no name,
   no browser id. The script asks the browser not to send credentials.
2. The poll service (`src/server.ts`, running on Google Cloud Run in London) checks that the poll is open and
   the option exists (`CastVote` in `src/polls.ts`).
3. The database (Google Firestore) adds 1 to that option's count in one step. No record of the vote itself is
   written, so there is no voter to look up.
4. Your browser remembers that you voted, on your own machine only, so it can show you the totals.

## What is stored

One document per poll: the question, the options, one count per option, and whether the poll is open. That
is all (see the top of `src/polls.ts`).

## What is not stored

- **IP addresses.** Cloud Run normally logs every request with the caller's IP address. That log is
  switched off for this service by a logging exclusion (`aiwj-poll-no-request-logs`). Google's front door
  still sees addresses in passing, as it does for every site it serves.
- **Who you are.** It is never sent, so it can't be kept.
- **When you voted**, not as such. Firestore does record when a poll's document last changed, and keeps
  earlier versions for one hour, so someone with access to the database could tell roughly when recent votes
  arrived, though never who cast them.

## The honest limits

- Reading this code shows what the page sends and what the service is written to do. It does not prove the
  running service was built from this exact code; the deployed version answers `GET /version` with the
  commit it says it came from, which you have to take on trust.
- One vote per browser is enforced only by that browser. Someone determined could vote twice. These are
  team polls, not ballots.

## Running it (Jay)

`.env.example` lists every setting; copy it to `.env`. Then `bun src/cli.ts help` (installed on Yummy as
`aiwj-poll`): `create`, `list`, `close`, `open`, `backend` (a local page showing exactly what the database
holds), `watch` (Telegram and email when the totals change), `reviewed`. `bun run check` runs the type
check and tests.

Deploy: `gcloud run deploy aiwj-poll --source poll …` in the project and region in `.env.example`, with the
service account `aiwj-poll` (database access only) and the build account `aiwj-poll-build`.

`vendor/mediator` is a synced copy of the MIT-licensed [@garkpit/mediator](https://github.com/garkpit/GarkpitMediator).
