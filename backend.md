# Krikbuzz Live --- Advanced Backend Engineering Plan

**Document type:** Backend architecture and implementation
specification\
**Backend stack:** Node.js, Express.js, TypeScript, MongoDB, Mongoose,
Socket.IO, Redis, BullMQ\
**Primary objective:** Deliver a reliable, testable, horizontally
scalable real-time cricket backend that satisfies the required API and
WebSocket contracts.

------------------------------------------------------------------------

## 1. Project goals and engineering principles

Krikbuzz Live is a real-time match centre. The backend is responsible
for authoritative match state, ball sequencing, delivery persistence,
live fan-out, reconnect recovery, predictions, leaderboard scoring, chat
moderation, and grounded AI features.

### Mandatory outcomes

1.  Secure signup/login with server-enforced `fan` and `admin` roles.
2.  An always-live demo match with ID `demo`, producing at least one
    delivery every three seconds.
3.  Every delivery persisted with a strictly increasing per-match
    sequence number.
4.  Correct score calculation, including legal-ball-only over
    progression.
5.  A WebSocket endpoint at `/ws?matchId=<id>&since=<seq>`.
6.  Race-free reconnect replay: all missed events arrive in sequence
    before newer live events.
7.  Prediction locking, one prediction per fan per over, deterministic
    scoring, and a correct leaderboard.
8.  Realtime chat, distributed rate limiting, and AI moderation.
9.  Asynchronous AI commentary that never blocks delivery persistence or
    live score delivery.
10. Ask-the-match answers grounded in stored match data, with explicit
    refusal when the data cannot answer.
11. Contract, unit, integration, concurrency, and load tests.
12. Operational visibility, graceful shutdown, recovery, and deployment
    documentation.

### Engineering principles

-   **Database is authoritative:** clients and AI never determine the
    official score.
-   **Persist before publish:** a ball is committed before it is
    broadcast.
-   **At-least-once transport, idempotent processing:** clients
    deduplicate by `(matchId, seq)`.
-   **Explicit ordering:** ordering guarantees are designed, not assumed
    from network delivery.
-   **No hidden correctness in the UI:** locks, roles, rate limits, and
    scoring are enforced server-side.
-   **AI is non-critical:** match progression continues if an AI
    provider is slow or unavailable.
-   **Measured scalability:** do not claim a fan capacity without
    load-test evidence.

------------------------------------------------------------------------

## 2. Technology choices

  -----------------------------------------------------------------------
  Layer                   Technology              Purpose
  ----------------------- ----------------------- -----------------------
  Runtime                 Supported Node.js LTS   Backend runtime

  Language                TypeScript, strict mode Type safety

  HTTP                    Express.js              REST API

  Validation              Zod                     Request and environment
                                                  validation

  Database                MongoDB + Mongoose      Durable application and
                                                  match data

  Realtime                Socket.IO               WebSocket connections,
                                                  rooms, reconnection

  Cross-instance fan-out  Redis + Socket.IO Redis Broadcast across
                          adapter                 backend instances

  Cache / coordination    Redis                   Rate limits,
                                                  short-lived state,
                                                  locks where appropriate

  Jobs                    BullMQ + Redis          AI commentary,
                                                  moderation workflows,
                                                  summaries

  Authentication          JWT access tokens +     User authentication
                          bcrypt or Argon2id      

  Logging                 Pino                    Structured logs

  API docs                OpenAPI / Swagger       Contract documentation

  Tests                   Vitest or Jest +        Unit and API tests
                          Supertest               

  Realtime tests          Socket.IO client / `ws` Connection and replay
                          test clients            tests

  Load tests              k6 or Artillery         HTTP and WebSocket load
                                                  tests

  Local infrastructure    Node.js + MongoDB        Local development
  -----------------------------------------------------------------------

### Important protocol compatibility decision

The required contract describes a WebSocket endpoint at `/ws`. Socket.IO
is not the same wire protocol as a raw WebSocket server. Therefore:

-   Implement the required `/ws` endpoint using a **native WebSocket
    server** (for example, `ws`) if the evaluator uses a standard
    WebSocket client.
-   Socket.IO may be used separately for application features if
    desired, but do not assume a Socket.IO endpoint is compatible with a
    raw WebSocket test.
-   A clean implementation can use `ws` for `/ws`, with Redis Pub/Sub or
    Redis Streams for cross-instance distribution.
-   Document the exact handshake, message format, and authentication
    behavior.

This avoids a common integration failure where the server appears
realtime in the browser but fails an evaluator's raw WebSocket contract.

------------------------------------------------------------------------

## 3. High-level architecture

``` text
                         Fans / Admins
                               |
                         CDN / WAF / TLS
                               |
                         Load Balancer
                               |
             +-----------------+-----------------+
             |                 |                 |
        Express API       WebSocket Node     WebSocket Node
        Instance A         Instance A         Instance B
             |                 |                 |
             +-----------------+-----------------+
                               |
                     Redis / Redis Streams
                     |        |          |
                  Pub/Sub   Rate limit  Job queues
                     |                   |
                     |              AI Workers
                     |                   |
                     |              LLM Provider
                     |
                  MongoDB
              (authoritative data)
                     |
             Simulator Coordinator
```

### Service responsibilities

-   **HTTP API:** authentication, match reads, predictions, chat
    submissions, Ask Match, admin controls.
-   **Simulator worker:** generates demo deliveries and owns the
    single-writer lease for the demo match.
-   **Match event publisher:** publishes committed delivery events to
    the event distribution layer.
-   **WebSocket gateway:** authenticates connections where required,
    subscribes to match events, performs replay, and streams live
    events.
-   **Prediction service:** enforces locks, records predictions, scores
    completed overs, and maintains leaderboard data.
-   **Chat service:** validates, rate-limits, moderates, persists, and
    publishes messages.
-   **AI workers:** produce commentary and innings summaries
    asynchronously.
-   **Ask Match service:** queries authoritative statistics and uses an
    LLM only to phrase verified results.

Start with a modular monolith. Split services only when measured load,
team ownership, or deployment requirements justify it.

------------------------------------------------------------------------

## 4. Repository structure

``` text
krikbuzz-live/
├── apps/
│   └── backend/
│       ├── src/
│       │   ├── app.ts
│       │   ├── server.ts
│       │   ├── config/
│       │   │   ├── env.ts
│       │   │   ├── database.ts
│       │   │   ├── redis.ts
│       │   │   └── logger.ts
│       │   ├── modules/
│       │   │   ├── auth/
│       │   │   ├── users/
│       │   │   ├── matches/
│       │   │   ├── innings/
│       │   │   ├── balls/
│       │   │   ├── scoreboard/
│       │   │   ├── simulator/
│       │   │   ├── predictions/
│       │   │   ├── leaderboard/
│       │   │   ├── chat/
│       │   │   ├── commentary/
│       │   │   ├── ask-match/
│       │   │   └── admin/
│       │   ├── realtime/
│       │   │   ├── websocket-server.ts
│       │   │   ├── match-stream.ts
│       │   │   ├── replay-coordinator.ts
│       │   │   ├── event-publisher.ts
│       │   │   └── protocol.ts
│       │   ├── jobs/
│       │   │   ├── queues.ts
│       │   │   ├── commentary.worker.ts
│       │   │   ├── moderation.worker.ts
│       │   │   └── innings-summary.worker.ts
│       │   ├── providers/
│       │   │   └── ai/
│       │   │       ├── ai-provider.ts
│       │   │       ├── gemini.provider.ts
│       │   │       ├── moderation.provider.ts
│       │   │       └── prompts/
│       │   ├── middleware/
│       │   ├── shared/
│       │   │   ├── errors/
│       │   │   ├── types/
│       │   │   ├── validation/
│       │   │   ├── utils/
│       │   │   └── constants/
│       │   ├── models/
│       │   ├── routes/
│       │   └── tests/
│       ├── package.json
│       └── tsconfig.json
├── packages/
│   └── contracts/
│       ├── http/
│       ├── realtime/
│       └── shared/
├── infra/
│   └── mongo/
├── docs/
│   ├── architecture.md
│   ├── api.md
│   ├── websocket.md
│   ├── data-model.md
│   ├── operations.md
│   └── load-testing.md
├── package.json
└── README.md
```

Keep route handlers thin. Put domain rules in services and transaction
boundaries in repositories or dedicated unit-of-work functions.

------------------------------------------------------------------------

## 5. Domain model and database design

### 5.1 User

``` ts
type UserRole = "fan" | "admin";

interface User {
  _id: ObjectId;
  name: string;
  email: string;          // normalized lowercase
  passwordHash: string;
  role: UserRole;
  status: "active" | "disabled";
  createdAt: Date;
  updatedAt: Date;
}
```

Indexes: - Unique index on normalized `email`. - Optional index on
`status`.

Security: - Never return `passwordHash`. - Never accept `role` from
public signup input. - Create the initial admin through a protected
seed/bootstrap process or controlled administrative operation. - Use
generic login failure messages to reduce account enumeration.

### 5.2 Match

``` ts
interface Match {
  _id: string;             // "demo" for the demo match
  status: "scheduled" | "live" | "innings_break" | "completed";
  format: "T20" | "ODI" | "TEST" | "CUSTOM";
  teams: {
    home: Team;
    away: Team;
  };
  currentInnings: number;
  currentOver: number;
  legalBallsInOver: number;
  nextSeq: number;
  scoreboard: Scoreboard;
  simulator: {
    enabled: boolean;
    generation: number;
    leaseOwner?: string;
    leaseExpiresAt?: Date;
  };
  createdAt: Date;
  updatedAt: Date;
}
```

Use a stable string match ID so the required `demo` identifier remains
exact.

### 5.3 Ball

``` ts
interface Ball {
  matchId: string;
  seq: number;
  innings: number;
  overIndex: number;       // zero-based internal over index
  deliveryInOver: number;  // delivery count, including illegal deliveries
  batterId: string;
  nonStrikerId: string;
  bowlerId: string;
  batterRuns: number;
  extras: number;
  totalRuns: number;
  extraType?: "wide" | "no_ball" | "bye" | "leg_bye" | "penalty";
  isLegalDelivery: boolean;
  isWicket: boolean;
  wicketType?: string;
  dismissedPlayerId?: string;
  timestamp: Date;
}
```

Indexes: - Unique `{ matchId: 1, seq: 1 }`. - Query index
`{ matchId: 1, innings: 1, overIndex: 1, seq: 1 }`. - Optional batter
and bowler analytics indexes if required.

Sequence numbers are strictly increasing per match and are never reused,
including after a simulator restart or match reset. A new simulated
match cycle should use an explicit generation/innings identity rather
than resetting `seq`.

### 5.4 Prediction

``` ts
type PredictionBucket = "0-5" | "6-10" | "11+";

interface Prediction {
  matchId: string;
  userId: ObjectId;
  innings: number;
  overIndex: number;
  bucket: PredictionBucket;
  status: "open" | "locked" | "scored";
  points?: 0 | 3 | 10;
  actualRuns?: number;
  createdAt: Date;
  scoredAt?: Date;
}
```

Indexes: - Unique
`{ matchId: 1, innings: 1, overIndex: 1, userId: 1 }`. - Leaderboard
index `{ matchId: 1, userId: 1, points: -1 }` or use a dedicated
aggregate collection.

### 5.5 ChatMessage

``` ts
interface ChatMessage {
  _id: ObjectId;
  matchId: string;
  userId: ObjectId;
  text: string;
  moderation: {
    status: "approved" | "blocked";
    provider?: string;
    reasonCode?: string;
  };
  createdAt: Date;
}
```

Indexes: - `{ matchId: 1, createdAt: -1 }`. - Optional TTL only for
temporary moderation metadata, never for messages unless retention
policy explicitly allows it.

### 5.6 Commentary

``` ts
interface Commentary {
  matchId: string;
  seq: number;
  text: string;
  provider: string;
  status: "completed" | "failed";
  createdAt: Date;
}
```

Unique index `{ matchId: 1, seq: 1 }`.

### 5.7 Leaderboard aggregate

For predictable reads, use a materialized aggregate:

``` ts
interface UserMatchScore {
  matchId: string;
  userId: ObjectId;
  totalPoints: number;
  correctPredictions: number;
  adjacentPredictions: number;
  predictionCount: number;
  updatedAt: Date;
}
```

Unique index `{ matchId: 1, userId: 1 }`. Update this aggregate
idempotently when a prediction is scored. Keep predictions as the audit
source of truth.

------------------------------------------------------------------------

## 6. Cricket scoring rules

Scoring must be implemented in deterministic domain code and covered
with unit tests.

### Legal delivery rules

-   Normal delivery: legal.
-   Wide: illegal; adds at least one extra; does not advance the
    legal-ball count.
-   No-ball: illegal; adds the no-ball extra plus any batter runs; does
    not advance the legal-ball count.
-   Bye and leg-bye: normally legal; count as legal balls.
-   Wicket: whether it is legal depends on the delivery type and wicket
    rules. Do not treat every wicket as a legal ball automatically.
-   Penalty runs: represent separately and apply according to the chosen
    ruleset.

### Score calculation

For each ball: - `totalRuns = batterRuns + extras`. - Add total runs to
the innings total. - Increment wickets only for a valid dismissal. -
Increment legal balls only when `isLegalDelivery === true`. - Overs are
derived from legal balls: `floor(legalBalls / 6)` plus the remainder. -
Run rate is `runs / (legalBalls / 6)`; define zero-ball behavior
explicitly. - Maintain striker rotation and over-end changes in the
simulator/domain engine.

Do not calculate overs by counting stored delivery documents because
wides and no-balls are deliveries but not legal balls.

### Scoreboard consistency

The ball insert and scoreboard update must be atomic from the
application's perspective. Prefer a MongoDB transaction on a replica
set: 1. Validate expected sequence and match generation. 2. Insert the
ball. 3. Update match scoreboard and next sequence. 4. Insert an outbox
event. 5. Commit. 6. Publish the outbox event asynchronously.

If transactions are unavailable in local development, clearly document
that limitation and do not claim production-grade atomicity.

------------------------------------------------------------------------

## 7. Demo match simulator

### Requirements

-   Match ID must be `demo`.
-   Start automatically when the designated simulator process starts.
-   Produce at least one ball every three seconds while the demo is
    live.
-   Continue indefinitely by moving through innings and match cycles.
-   Persist all balls and preserve sequence monotonicity.
-   Avoid duplicate simulator writers across multiple backend instances.
-   Recover safely after process restart.

### Single-writer coordination

Do not let every API instance run its own simulator loop.

Recommended approach: - Run a dedicated simulator worker process. -
Acquire a renewable Redis lease for `simulator:demo`. - Store a lease
owner and expiry. - Renew the lease periodically. - Stop generation
immediately if lease renewal fails. - Use a database compare-and-set
check on the expected `nextSeq` as the final duplicate protection. - Use
a unique index on `(matchId, seq)`.

Redis lease acquisition can use `SET key value NX PX ttl`; renew and
release with Lua scripts that verify the owner token. The database
remains the final authority.

### Delivery generation

Use a deterministic, testable simulator engine: - Separate random
outcome selection from state transitions. - Allow a seeded random
generator in tests. - Generate plausible batter runs, extras, and
wickets. - Track striker, non-striker, bowler, over, innings, and
team. - Include realistic over and innings transitions. - Make simulator
speed configurable through environment variables, with a default
interval no greater than 3000 ms.

### Admin simulation endpoint

`POST /api/matches/:id/simulate` must: - Require a valid JWT. - Require
`role === "admin"` on the server. - Validate requested action and match
ID. - Support only documented actions such as start, pause, or resume if
those actions are implemented. - Never allow a fan to control the
simulator.

------------------------------------------------------------------------

## 8. Race-free realtime delivery and reconnect replay

This is the highest-risk engineering requirement.

### Required connection

`GET` is not used here; the client opens:

``` text
ws://<host>/ws?matchId=demo&since=100
```

A ball event must be JSON:

``` json
{
  "type": "ball",
  "seq": 101,
  "matchId": "demo",
  "data": {
    "innings": 1,
    "over": 16,
    "totalRuns": 4
  }
}
```

The exact `data` fields can be expanded, but `type`, `seq`, and a stable
match identifier must be present.

### Why naive replay fails

The following is unsafe:

1.  Query MongoDB for balls after `since`.
2.  Send them.
3.  Subscribe to live events.

A ball can be committed between steps 1 and 3 and never reach the
client.

Subscribing first and replaying without coordination can also cause
duplicates or out-of-order events.

### Recommended replay/live handoff

Use a durable event source such as Redis Streams or a MongoDB outbox
with a monotonic per-match sequence.

A robust connection flow:

1.  Validate `matchId` and parse `since` as a non-negative safe integer.
2.  Establish a live subscription and buffer incoming events for that
    connection.
3.  Capture a committed high-water mark `H` from the authoritative
    match/event stream.
4.  Query durable balls where `seq > since AND seq <= H`, sorted
    ascending.
5.  Send replay events in ascending sequence.
6.  Drain buffered events with `seq > H`, sorted ascending.
7.  Switch to live mode.
8.  Deduplicate every outbound event by sequence.
9.  If a gap is detected, pause live delivery and recover the missing
    range from durable storage.
10. Bound the buffer; if it overflows, close with a retryable code and
    require reconnect from the last acknowledged sequence.

The subscription and high-water mark must be coordinated through one
ordered event stream or a carefully designed outbox consumer. Do not
rely on timing assumptions.

### Event publishing

Recommended outbox pattern: - Ball and outbox record commit in the same
MongoDB transaction. - A publisher worker reads unpublished outbox
records in sequence order. - It publishes to Redis Streams or Pub/Sub. -
It marks the outbox record published only after successful
publication. - Consumers are idempotent and deduplicate by
`(matchId, seq)`.

Redis Pub/Sub alone is not durable. If a consumer is offline during
publication, it can miss events. Use Redis Streams or durable database
replay as the recovery source.

### Client contract

The client should: - Persist its last successfully processed sequence. -
Reconnect with `since=<lastSeq>`. - Process only the next expected
sequence. - Ignore duplicate sequences. - Detect gaps and request
recovery/reconnect. - Update the stored cursor only after successfully
applying an event.

### Latency target

Measure from committed ball publication to client receipt. The target is
delivery to all 50 connected test clients within one second under the
defined test environment. Record p50, p95, p99, maximum latency, missed
events, duplicates, and sequence gaps.

------------------------------------------------------------------------

## 9. REST API contract

All routes use `/api`. Use consistent JSON responses, validation, and
HTTP status codes. Do not break the required endpoint paths or response
shapes.

### Health

`GET /api/health`

Response:

``` json
{ "status": "ok" }
```

A separate readiness endpoint may check MongoDB and Redis connectivity.
Keep health and readiness semantics distinct.

### Authentication

`POST /api/auth/signup`

Request:

``` json
{
  "email": "fan@example.com",
  "password": "strong-password",
  "name": "Cricket Fan"
}
```

`POST /api/auth/login`

Request:

``` json
{
  "email": "fan@example.com",
  "password": "strong-password"
}
```

Response for both:

``` json
{
  "token": "<jwt>",
  "user": {
    "id": "user-id",
    "name": "Cricket Fan",
    "email": "fan@example.com",
    "role": "fan"
  }
}
```

Use appropriate `201`, `200`, `400`, `401`, `409`, and `429` statuses.

### Matches

-   `GET /api/matches`
-   `GET /api/matches/:id`
-   `GET /api/matches/:id/balls?since=<seq>`

Ball response:

``` json
{
  "balls": []
}
```

Always sort by ascending sequence. Validate pagination and avoid
unbounded responses. The `since` contract must return every ball after
the supplied sequence; use pagination internally or a documented cursor
strategy without silently omitting records.

### Predictions

`POST /api/matches/:id/predictions`

Request:

``` json
{
  "innings": 1,
  "over": 5,
  "bucket": "6-10"
}
```

Allowed buckets: `0-5`, `6-10`, `11+`.

Validate that: - User is authenticated. - User role is `fan`. - Match
and innings exist. - The over is the current eligible upcoming over. -
The over has not started. - No prediction already exists for this user
and over.

Use a unique index to prevent duplicate submissions under concurrency.
Return `409 Conflict` for locked or duplicate predictions.

### Leaderboard

`GET /api/matches/:id/leaderboard`

Return stable ranking data, total points, and tie-break fields. Define
deterministic tie-breaking, for example: 1. Total points descending. 2.
Correct predictions descending. 3. Earlier achievement timestamp or
stable user ID ordering.

Do not expose private user information.

### Chat

`POST /api/matches/:id/chat`

Request:

``` json
{ "text": "What a fantastic six!" }
```

Requirements: - Authentication required. - Validate and normalize
text. - Enforce five messages per rolling ten-second window per user,
preferably using Redis. - Moderate before persistence and broadcast. -
Return HTTP `422` for content blocked by moderation. - Return `429` for
rate-limit violations. - Persist approved messages before
broadcasting. - Do not broadcast blocked or unpersisted messages.

### Ask the match

`POST /api/matches/:id/ask`

Request:

``` json
{ "question": "Who is the top scorer?" }
```

Response:

``` json
{ "answer": "..." }
```

The backend must derive the answerable facts from stored data before
calling the LLM. If the data does not contain the answer, return a clear
unsupported/unavailable answer rather than a guess.

### Simulator

`POST /api/matches/:id/simulate`

Admin only. Define and document the request body and supported actions.
Never make this route public.

------------------------------------------------------------------------

## 10. Prediction lifecycle and scoring

### Lifecycle

1.  A new over becomes eligible before its first delivery.
2.  Fans submit one prediction for that innings and over.
3.  The first delivery of the over atomically changes that over's
    prediction state to locked.
4.  No later submissions or edits are accepted.
5.  When the over is complete, calculate its total runs using the
    defined cricket scoring rules.
6.  Convert actual runs to a bucket.
7.  Score each prediction exactly once.
8.  Update the leaderboard aggregate idempotently.

### Bucket scoring

  Actual bucket   Predicted bucket     Points
  --------------- ------------------ --------
  Same            Same                     10
  Adjacent        Adjacent                  3
  Non-adjacent    Non-adjacent              0

Bucket adjacency is ordered: `0-5`, `6-10`, `11+`. The first and second
are adjacent; the second and third are adjacent.

### Concurrency safeguards

-   Unique prediction index prevents duplicate user predictions.
-   Lock state changes atomically.
-   Prediction submission and over-start locking must contend on the
    same authoritative state.
-   Score records must be idempotent.
-   Use transactions for prediction scoring and aggregate updates where
    supported.
-   Add a unique scoring marker or status transition so retrying a
    worker cannot award points twice.

Clarify what happens for an interrupted or abandoned over. Define
whether it is voided or scored under a documented policy.

------------------------------------------------------------------------

## 11. Fan chat and moderation

### Processing sequence

1.  Authenticate user.
2.  Validate match and message length.
3.  Apply distributed rate limit.
4.  Call moderation provider with a strict timeout.
5.  If blocked, return `422` and do not persist or broadcast.
6.  If approved, persist message.
7.  Publish a chat event to the match stream.
8.  Return the persisted message.

### Rate limiting

Use a Redis atomic operation, such as a Lua-backed sliding window or
token bucket. A process-local counter is insufficient because it resets
on restart and is bypassed across multiple instances.

Limit: five accepted message attempts per user in a rolling ten-second
interval. Define whether blocked attempts consume quota; recommended
policy is to count all submitted attempts to prevent moderation abuse.

### Moderation failure policy

Because the requirement says moderation must block abuse, fail closed
for new public messages if the moderation provider is unavailable,
returning a retryable service error such as `503`. Do not silently
approve unmoderated messages. Apply strict timeouts and bounded retries.

### Chat event

``` json
{
  "type": "chat",
  "matchId": "demo",
  "data": {
    "id": "message-id",
    "user": {
      "id": "user-id",
      "name": "Cricket Fan"
    },
    "text": "What a fantastic six!",
    "createdAt": "2026-12-22T12:00:00.000Z"
  }
}
```

------------------------------------------------------------------------

## 12. AI architecture and guardrails

### Provider abstraction

Create interfaces rather than coupling domain services to one vendor:

``` ts
interface CommentaryProvider {
  generateBallCommentary(input: BallCommentaryInput): Promise<string>;
}

interface ModerationProvider {
  moderateText(input: string): Promise<ModerationResult>;
}

interface MatchAnswerProvider {
  phraseVerifiedAnswer(input: VerifiedMatchContext): Promise<string>;
}
```

Implement Gemini first. Keep API keys only in server-side environment
variables. Add provider timeouts, retry limits, error classification,
and usage logging.

### 12.1 Ball commentary

Required behavior: - One concise line per ball. - Input contains only
structured, persisted ball data and explicitly allowed match context. -
The live feed must not wait for commentary. - Enqueue commentary after
the ball commit. - Enforce unique `(matchId, seq)` commentary. - Retry
transient provider errors with bounded exponential backoff. - Mark
terminal failures and allow safe reprocessing. - Publish a separate
commentary event when ready.

Never let commentary failure roll back or delay a ball.

### 12.2 Ask the match

Use a controlled question-answering pipeline:

1.  Validate question length and match access.
2.  Classify the question into a supported intent.
3.  Execute fixed, reviewed database queries or aggregation pipelines.
4.  Calculate authoritative statistics in backend code.
5.  Construct a typed verified context with source fields and values.
6.  If the required data is absent, refuse or say the information is
    unavailable.
7.  Ask the LLM only to phrase the verified context.
8.  Validate the output and prevent unsupported numeric claims.
9.  Return the answer.

Initial supported intents: - Current team score. - Wickets and overs. -
Current run rate. - Top scorer. - Top wicket-taker. - Batter score and
balls faced, where data supports it. - Recent deliveries. - Innings
totals.

Do not allow the model to generate MongoDB queries, execute tools, or
access arbitrary application data. Do not pass the entire database or
user secrets into prompts.

For numeric answers, prefer deterministic server-generated templates.
Use the LLM for natural-language phrasing, not arithmetic or factual
selection.

### 12.3 AI moderation

-   Moderate before storing and broadcasting.
-   Keep provider response details internal.
-   Return a stable public error code for blocked content.
-   Log provider, latency, and decision metadata without unnecessarily
    storing sensitive prompt content.
-   Test prompt injection and obfuscated abusive text.

### 12.4 Innings summary (good to have)

At innings completion: - Enqueue a summary job. - Query verified innings
statistics and key events. - Generate three highlights. - Store the
result with match and innings identifiers. - Make generation
idempotent. - Do not block innings transition.

------------------------------------------------------------------------

## 13. Redis design

Use separate key namespaces and documented TTLs.

  --------------------------------------------------------------------------
  Key pattern                            Purpose
  -------------------------------------- -----------------------------------
  `krikbuzz:simulator:lease:<matchId>`   Simulator leader lease

  `krikbuzz:rate:chat:<userId>`          Chat rate-limit state

  `krikbuzz:match:<matchId>:state`       Optional short-lived scoreboard
                                         cache

  `krikbuzz:events:<matchId>`            Stream or event coordination

  `krikbuzz:jobs:commentary`             Commentary queue

  `krikbuzz:jobs:moderation`             Moderation queue, if asynchronous
                                         moderation is used

  `krikbuzz:jobs:summary`                Summary queue
  --------------------------------------------------------------------------

Redis is not the only source of truth for balls, predictions, or chat.
Durable records belong in MongoDB. For reconnect correctness, use a
durable event log or MongoDB replay, not Pub/Sub alone.

------------------------------------------------------------------------

## 14. Security requirements

Implement and document:

-   TLS at the edge.
-   Helmet security headers.
-   Strict CORS allowlist.
-   Request body size limits.
-   Zod validation for every external input.
-   JWT verification and expiry.
-   Secure password hashing with appropriate work factor.
-   Server-side role checks.
-   Rate limits on signup, login, Ask Match, chat, and expensive
    endpoints.
-   MongoDB query/operator injection protection.
-   Safe error responses in production.
-   Secrets only in environment/secret manager.
-   No secrets in logs.
-   No stack traces in client responses.
-   Admin bootstrap procedure.
-   WebSocket origin validation.
-   WebSocket message size and connection limits.
-   Graceful shutdown and connection draining.
-   Dependency and container image scanning.

### WebSocket authentication decision

The required URL does not specify an auth token. The live demo feed may
be public and read-only. If authenticated fan-only events are added,
define a secure handshake mechanism (for example, an authenticated
upgrade cookie or a short-lived connection token) and document it. Do
not put long-lived JWTs in query strings because URLs may be logged.

------------------------------------------------------------------------

## 15. Observability and operational readiness

### Structured logging

Use Pino JSON logs. Include: - Request ID. - Match ID. - Ball
sequence. - User ID where appropriate. - Worker/job ID. - Event type. -
Provider name. - Duration and outcome.

Never log passwords, JWTs, API keys, or full sensitive payloads.

### Metrics

Expose metrics for: - HTTP request rate, latency, and error rate. -
Active WebSocket connections. - Reconnect count. - Replay duration and
replay size. - Event publish-to-client latency. - Sequence gaps and
duplicate events. - MongoDB operation latency. - Redis latency and queue
depth. - Simulator heartbeat and last generated ball. - AI provider
latency, errors, and token/cost usage. - Moderation block rate. -
Prediction scoring backlog.

### Alerts

Alert on: - Demo match has not produced a ball within the expected
interval. - Simulator lease repeatedly changes owner. - Outbox backlog
grows. - Event latency exceeds target. - WebSocket disconnects spike. -
Redis or MongoDB becomes unavailable. - AI queue backlog grows beyond
its service objective.

### Graceful shutdown

On SIGTERM: 1. Stop accepting new HTTP connections. 2. Stop simulator
generation if this process owns it. 3. Stop claiming new jobs. 4. Finish
or safely release in-flight work. 5. Close WebSocket connections with a
retryable reason. 6. Close Redis and MongoDB connections. 7. Exit within
the orchestrator's termination grace period.

------------------------------------------------------------------------

## 16. Testing strategy

### Unit tests

-   Legal/illegal delivery calculations.
-   Scoreboard updates.
-   Overs and run rate.
-   Batter/bowler state transitions.
-   Bucket conversion and adjacency.
-   Prediction points.
-   Question intent classification.
-   Verified context generation.
-   Moderation result mapping.

### API contract tests

Verify exact: - Paths. - HTTP methods. - Request schemas. - Response
shapes. - Status codes. - Auth requirements. - Admin restrictions.

At minimum test every required endpoint listed in Section 9.

### Database and concurrency tests

-   Duplicate email signup.
-   Duplicate ball sequence rejection.
-   Concurrent prediction submissions.
-   Prediction racing against over lock.
-   Scoring worker retry.
-   Transaction rollback.
-   Simulator lease loss.
-   Restart recovery.

### WebSocket tests

-   Standard WebSocket client can connect to `/ws`.
-   Correct query parsing.
-   Initial live delivery.
-   Replay after a cursor.
-   Replay/live handoff under concurrent writes.
-   Strict sequence ordering.
-   No missed events.
-   Duplicate tolerance.
-   Gap recovery.
-   Slow client buffer handling.
-   50 simultaneous clients receive every ball.

### AI tests

Use mocked providers for deterministic CI: - Commentary uses only
supplied ball data. - AI outage does not block live delivery. - Ask
Match refuses unsupported data. - Numeric answers match verified
context. - Prompt injection cannot trigger arbitrary data access. -
Moderation blocks configured abusive examples. - Moderation provider
outage fails closed.

### Load and resilience tests

Run separate scenarios: 1. 50 WebSocket clients with live ball events.
2. 500--1,000 concurrent connections as an intermediate scale test. 3.
Burst reconnects after a simulated network outage. 4. High chat
submission rate. 5. Slow AI provider and growing job queue. 6. Redis
restart. 7. MongoDB primary failover in a staging replica set.

Report: - Concurrent clients. - Event count. - p50/p95/p99 latency. -
Maximum latency. - Missed events. - Duplicates. - Sequence gaps. - CPU
and memory. - Redis and MongoDB load.

Do not claim support for 100,000 concurrent fans until a representative
distributed load test proves it.

------------------------------------------------------------------------

## 17. Deployment and environments

### Environments

-   `development`: local Node.js processes with MongoDB.
-   `test`: isolated database and Redis.
-   `staging`: production-like deployment and load tests.
-   `production`: managed MongoDB, Redis, TLS, secrets manager,
    monitoring.

### Environment variables

Create `.env.example`:

``` dotenv
NODE_ENV=development
PORT=4000
API_BASE_PATH=/api
FRONTEND_ORIGIN=http://localhost:3000

MONGODB_URI=mongodb://localhost:27017/krikbuzz
REDIS_URL=redis://localhost:6379

JWT_ACCESS_SECRET=replace-with-long-random-secret
JWT_ACCESS_TTL=15m
PASSWORD_HASH_COST=12

AI_PROVIDER=gemini
GEMINI_API_KEY=
GEMINI_MODEL=

SIMULATOR_ENABLED=true
SIMULATOR_INTERVAL_MS=3000
SIMULATOR_LEASE_TTL_MS=10000

CHAT_RATE_LIMIT_COUNT=5
CHAT_RATE_LIMIT_WINDOW_MS=10000

LOG_LEVEL=debug
```

Validate all required environment variables at startup. Never commit a
real `.env`.

### Production deployment

-   Run API and WebSocket processes horizontally.
-   Run exactly one active simulator leader per match through a lease.
-   Run workers independently and scale by queue backlog.
-   Use managed MongoDB replica set and managed Redis.
-   Use a load balancer configured for WebSocket upgrades and suitable
    idle timeouts.
-   Configure graceful draining during deploys.
-   Keep secrets in a secret manager.
-   Back up MongoDB and test restore procedures.

------------------------------------------------------------------------

## 18. Implementation phases and acceptance gates

### Phase 1 --- Foundation

Deliver: - TypeScript Express application. - Strict compiler settings. -
Config validation. - MongoDB and Redis connections. - Logger and error
middleware. - `GET /api/health`.

**Gate:** application boots, health contract passes, invalid config
fails fast.

### Phase 2 --- Authentication and roles

Deliver: - User model and indexes. - Signup/login. - Password hashing. -
JWT middleware. - Fan/admin authorization.

**Gate:** authentication tests pass; fan cannot access admin routes.

### Phase 3 --- Match domain and scoring

Deliver: - Match, innings, ball models. - Sequence allocation. - Scoring
engine. - Match and ball APIs.

**Gate:** unit tests prove correct score, legal-ball counting, and
unique sequence.

### Phase 4 --- Simulator

Deliver: - Demo match bootstrap. - Dedicated simulator worker. - Redis
lease and database compare-and-set. - Restart-safe generation.

**Gate:** demo emits a ball at least every three seconds and never
duplicates sequence numbers across restarts or multiple workers.

### Phase 5 --- Realtime

Deliver: - Native WebSocket `/ws`. - Event publisher and durable
outbox. - Replay coordinator. - Redis distribution. - Gap recovery and
backpressure handling.

**Gate:** 50-client test passes with no missed sequence and delivery
within one second under test conditions.

### Phase 6 --- Predictions

Deliver: - Prediction endpoint. - Atomic lock. - Scoring worker. -
Leaderboard aggregate and endpoint.

**Gate:** concurrent submissions cannot create duplicates; retries
cannot award points twice.

### Phase 7 --- Chat

Deliver: - Chat endpoint and persistence. - Redis rate limiter. -
Moderation provider. - Realtime chat event.

**Gate:** fifth message is accepted within policy; excess requests are
rate-limited; blocked content returns 422 and is never broadcast.

### Phase 8 --- AI

Deliver: - Provider abstraction. - Async commentary. - Grounded Ask
Match. - Moderation integration. - Optional innings summary.

**Gate:** provider failure does not block ball delivery; unsupported
questions do not produce invented statistics.

### Phase 9 --- Hardening and release

Deliver: - Full contract suite. - Load tests. - OpenAPI docs. -
Runbooks and architecture documentation.

**Gate:** all mandatory tests pass and staging metrics are documented.

------------------------------------------------------------------------

## 19. Definition of done

The backend is complete only when all of the following are true:

-   [ ] `GET /api/health` returns exactly `{ "status": "ok" }`.
-   [ ] Signup and login return a JWT and safe user object.
-   [ ] Roles are enforced server-side.
-   [ ] Demo match ID is exactly `demo`.
-   [ ] Simulator generates at least one ball every three seconds.
-   [ ] Ball sequence is strictly increasing and durable.
-   [ ] Scoreboard is correct to every committed delivery.
-   [ ] Overs count legal deliveries only.
-   [ ] `/api/matches/:id/balls?since=N` returns all later balls in
    ascending order.
-   [ ] Standard WebSocket clients can connect to `/ws`.
-   [ ] Every ball event contains `type: "ball"` and increasing integer
    `seq`.
-   [ ] Reconnect replay has no missing balls and preserves ordering.
-   [ ] Prediction locking is server-side and concurrency-safe.
-   [ ] Duplicate predictions are rejected.
-   [ ] Prediction points and leaderboard are correct.
-   [ ] Chat is realtime, persisted, and rate-limited.
-   [ ] Blocked chat returns HTTP 422 and is not broadcast.
-   [ ] Commentary is asynchronous and does not block the live feed.
-   [ ] Ask Match uses verified database facts and refuses unsupported
    answers.
-   [ ] Admin-only simulation control is protected.
-   [ ] Tests, API docs, environment example, and operational docs are included.
-   [ ] A 50-client WebSocket load-test report is available.

------------------------------------------------------------------------

## 20. Instructions for the AI coding agent

Work in the existing repository if one is provided. Inspect the current
code before changing files.

Follow this sequence:

1.  Report the repository's current state and any existing conventions.
2.  Produce a concise implementation checklist mapped to the phases
    above.
3.  Implement Phase 1 completely and run its tests.
4.  Continue one phase at a time.
5.  Do not generate placeholder controllers, fake persistence, or
    success responses without implementation.
6.  Do not silently change the required API contract.
7.  Do not replace native WebSocket compatibility with Socket.IO-only
    transport.
8.  Do not use in-memory arrays as the authoritative store.
9.  Do not use process-local locks or rate limits in a multi-instance
    design.
10. Do not let AI calls block ball persistence or live event
    publication.
11. Do not allow an LLM to invent or calculate authoritative match
    statistics.
12. Add tests for every correctness-sensitive behavior.
13. Run type checks, lint, unit tests, integration tests, and contract
    tests.
14. Fix failures before moving to the next phase.
15. Update documentation when implementation decisions change.

At the end of each phase, report: - Files created or changed. - Features
implemented. - Commands executed. - Test results. - Known limitations. -
Next phase.

**Final deliverable:** a working, secure, documented, testable
backend---not merely a generated folder structure or a collection of
unconnected API stubs.
