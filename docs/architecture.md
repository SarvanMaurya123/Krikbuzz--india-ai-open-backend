# Architecture

## Overview

The backend is a modular monolith with separately runnable worker entrypoints:

```text
HTTP clients / native WebSocket clients
                |
          Express + ws (/ws)
                |
        MongoDB (authoritative)
         ^      ^          ^
         |      |          |
 simulator   commentary   API chat/ask
  worker      worker     services
```

- `src/server.ts` starts the API, WebSocket gateway, and (by default) workers.
- `src/worker-simulator.ts` runs only demo match generation.
- `src/worker-commentary.ts` runs only commentary job processing.
- `MONGO_EVENT_BRIDGE=true` starts change-stream watchers in the API process.
  Persisted ball inserts, approved chat inserts, and completed commentary
  records are fanned out to local WebSocket subscribers. Direct in-process event
  publication is claimed against the bridge to avoid duplicate local delivery.

## Scoring and persistence

1. The simulator acquires/renews its lease stored on the `Match` document.
2. A deterministic delivery is computed from match identity, generation, and
   `nextSeq`.
3. `commitSimulatedDelivery` atomically advances `nextSeq`, updates the
   scoreboard/innings, and inserts one `Ball` with that sequence number. When
   the deployment supports transactions, all three happen in one transaction;
   otherwise the compare-and-set guard protects against stale writers.
4. Only after commit does the worker publish the ball event.
5. Post-commit hooks enqueue idempotent prediction scoring and commentary jobs.
   Each hook is isolated; hook failure never rolls back or hides the committed
   ball.

`nextSeq` is never reset. Durable `(matchId, seq)` unique indexes enforce the
sequence invariant across restarts.

## Realtime delivery

- Native WebSocket endpoint: `/ws?matchId=<id>&since=<seq>`.
- `ReplayCoordinator` subscribes to the local match stream before reading the
  committed high-water mark (`nextSeq - 1`), then pages durable balls in
  ascending order, then flushes buffered live events.
- Ball events take priority over queued chat/commentary events. Queue and byte
  limits close slow clients with retryable code `1013` (`buffer_overflow`).
- Clients should reconnect from their last applied `seq` and deduplicate by
  `(matchId, seq)`.
- Horizontal API instances each receive events through the optional MongoDB
  change-stream bridge. There is no Redis Pub/Sub dependency in the current
  implementation.

## Predictions

- One prediction per `(matchId, innings, overIndex, userId)` is enforced by a
  unique index.
- The first delivery of an over atomically locks that over.
- Scoring converts actual over runs into `0-5`, `6-10`, or `11+` buckets and
  awards `10` (exact) or `3` (adjacent) points. Prediction status and the
  `UserMatchScore` aggregate are updated idempotently.

## Chat and moderation

- Auth required, per-user persistent rate limit, strict body validation.
- Moderation runs before persistence and broadcast. Provider failures fail
  closed with `503 MODERATION_UNAVAILABLE`; blocked messages return
  `422 MESSAGE_BLOCKED` and are never stored or broadcast.
- Only approved messages are stored and published as `chat` events.

## AI commentary

- `CommentaryJob` is the durable queue; `Commentary` stores the result with a
  unique `(matchId, seq)` index.
- Workers atomically claim due jobs with a lease, retry transient provider
  failures with bounded exponential backoff, and mark terminal failures.
- The provider receives structured persisted ball fields and allowed player
  names only. It never receives arbitrary database access.
- Completed commentary is persisted before publication. Duplicate workers use
  the stored result for the event so clients receive the same text that was
  stored.
- Admins can requeue terminal failures through
  `POST /api/matches/:id/commentary/:seq/reprocess`.

## Ask the Match

1. Validate and normalize the question.
2. Look up the match and enforce a persistent actor/IP rate limit.
3. Reject prompt-injection patterns and classify into a fixed intent.
4. Run fixed read queries and compute statistics in backend code.
5. Refuse explicitly if the required data is absent.
6. Ask the provider only to phrase a typed verified context.
7. Validate the response and reject unsupported numeric tokens; fall back to
   deterministic templates on any provider failure or invalid output.

Supported intents: current score, wickets/overs, current run rate, top scorer,
top wicket-taker, named batter stats, recent deliveries, and innings totals.

## Security and operations

- Helmet headers, strict CORS allowlist plus local dev origins, JSON body limit,
  Zod validation, bcrypt password hashes, HttpOnly cookies, short-lived JWT
  expiry, HS256 verification, and server-side role checks.
- Protected middleware revalidates active status and current role from MongoDB
  on every request, so disabled/demoted accounts cannot retain access with an
  unexpired token.
- Signup/login are rate limited per IP and login per account. Admin mutations
  use a bounded MongoDB singleton lock, last-active-admin protection, session
  revocation, and append-only audit records.
- WebSocket disallowed browser origins are rejected with HTTP `403`; invalid
  query parameters with HTTP `400`; unknown matches close with `4404`.
- Passwords, JWTs, cookies, and API keys are redacted from logs.
- `SIGTERM`/`SIGINT` stops workers, closes the event bridge and WebSocket
  connections with a retryable reason, closes HTTP, then disconnects MongoDB.
