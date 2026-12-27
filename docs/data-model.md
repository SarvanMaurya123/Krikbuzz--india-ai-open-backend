# Data Model

MongoDB is authoritative for all durable state. Mongoose schemas live in
`src/models/`, and `src/config/database.ts` syncs indexes at startup.

## Collections and indexes

| Collection | Purpose | Key indexes / constraints |
| --- | --- | --- |
| `users` | Accounts, roles, status | unique `{ email: 1 }`; `{ status: 1 }`; `{ role: 1 }` |
| `refreshtokens` | Hashed rotating refresh tokens | unique token hash; TTL/user expiry queries |
| `matches` | Match, teams, scoreboard, simulator lease | `_id` string (`demo` for demo match) |
| `balls` | Immutable committed deliveries | unique `{ matchId: 1, seq: 1 }`; replay query index |
| `predictions` | Fan over predictions | unique `{ matchId, innings, overIndex, userId }`; leaderboard/scoring indexes |
| `usermatchscores` | Leaderboard aggregate | unique `{ matchId: 1, userId: 1 }` |
| `chatmessages` | Approved chat messages | `{ matchId: 1, createdAt: -1 }` |
| `ratelimitbuckets` | Persistent chat/Ask rate limits | namespaced key + window expiry |
| `commentaries` | Persisted commentary results | unique `{ matchId: 1, seq: 1 }` |
| `commentaryjobs` | Durable commentary queue | unique `{ matchId: 1, seq: 1 }`; `{ status, nextAttemptAt }`; `{ status, lockedUntil }` |
| `adminauditlogs` | Append-only admin action audit records | `{ targetUserId, createdAt: -1 }`; `{ actorId, createdAt: -1 }`; `{ createdAt: -1, _id: -1 }` |
| `adminoperationlocks` | Short-lived singleton lock for role/status changes | `{ expiresAt: 1 }` TTL; `_id` fixed |

### Admin audit and lock records

`AdminAuditLog` stores `actorType` (`user` or `cli`), nullable `actorId`,
`action`, `targetUserId`, `details` before/after values, `requestId`, `ip`, and
`createdAt`. It never stores passwords, tokens, or cookies.

`AdminOperationLock` is a single document with a fixed `_id`, owner UUID, and
15-second lease. Acquisition is conditional on expiry; a concurrent attempt
hits the unique `_id` constraint and maps to `409 ADMIN_OPERATION_IN_PROGRESS`.
The TTL index is only cleanup; correctness uses the `expiresAt` condition and
`_id` uniqueness. Release is owner-checked in `finally`.

## Match and ball invariants

- `Match.nextSeq` starts at `1`; the committed high-water mark is
  `nextSeq - 1`.
- Every committed `Ball` receives the exact reserved integer sequence.
- Sequence numbers are never reused or reset, including across starts and
  generation changes.
- Total runs and wicket state are computed by backend scoring code from the
  persisted delivery and scoreboard; providers never alter them.
- Overs count legal deliveries only. Wides/no-balls do not increment legal
  balls; byes/leg-byes are legal deliveries without batter runs.

## Simulator lease

The `Match.simulator` object contains `enabled`, `generation`, optional
`leaseOwner`, and `leaseExpiresAt`. Acquiring/renewing the lease is a conditional
MongoDB update with TTL. A worker that cannot hold the lease skips generation.
Pausing clears lease fields. This provides one active simulator per match
without a process-local lock or Redis dependency.

## Prediction state

A prediction is unique per user, innings, and over. The first delivery of an
over atomically locks all predictions for that over. When enough balls have
committed to score an over, the scoring path marks predictions `scored` with
points and actual runs, and idempotently updates the per-user leaderboard
aggregate. Retries cannot award points twice.

## Commentary queue and result

`CommentaryJob` fields: `matchId`, `seq`, `status` (`queued`, `processing`,
`completed`, `failed`), `attempts`, `maxAttempts`, `nextAttemptAt`,
`lockedBy`, `lockedUntil`, `lastErrorCode`, timestamps.

Claiming is an atomic `findOneAndUpdate` over due queued jobs or jobs whose
processing lease expired. Retry delay is exponential and capped by
`AI_COMMENTARY_RETRY_MAX_MS`. Terminal failure writes a `Commentary` record with
`status: "failed"` so clients/operators can distinguish missing from failed
commentary. Requeue resets attempts after an admin action. A duplicate-key race
on the unique commentary index is handled without overwriting a completed
result.

## Rate-limit buckets

Chat and Ask Match use persistent Mongo conditional updates keyed by logical
namespace (`krikbuzz:rate:chat:<userId>`,
`krikbuzz:rate:ask:<actorKey>`) with fixed windows. They are safe across multiple
processes and do not require Redis. Expired buckets are cleaned up lazily.
