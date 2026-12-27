# Krikbuzz Live — Backend Architecture

## 1. High-Level Architecture

The backend is a modular monolith in TypeScript/Express with native WebSockets (`ws`), MongoDB as the single durable source of truth, and separately runnable worker entrypoints (`src/worker-simulator.ts`, `src/worker-commentary.ts`). No Redis or Docker is required.

```mermaid
flowchart LR
  subgraph Clients["Clients"]
    Web["Next.js Web App (Vercel)"]
    Swag["Swagger / API Clients"]
  end

  subgraph Backend["Krikbuzz Live Backend (Railway / Node 22)"]
    API["Express REST API (/api/*)"]
    WS["Native WebSocket Hub (/ws)"]
    Stream["In-Process MatchStream + Event Claims"]
    Sim["Simulator Worker (3s tick, Mongo lease)"]
    Comm["Commentary Worker (durable job queue)"]
    Sum["Innings Summary Generator"]
  end

  subgraph Data["External Services"]
    DB[("MongoDB / Atlas (authoritative)")]
    AI["Gemini 3.5 Flash-Lite API"]
  end

  Web -->|HTTPS /api/*| API
  Swag -->|HTTPS /api/*| API
  Web <-->|WSS /ws?matchId=demo&since=seq| WS
  API --> DB
  API -->|Chat Moderation / Ask / Forecast| AI
  API --> Stream
  Sim -->|TXN / CAS commit| DB
  Sim --> Stream
  Sim -.->|enqueue job| Comm
  Sim -.->|on innings end| Sum
  Comm --> DB
  Comm --> AI
  Comm --> Stream
  Sum --> DB
  Sum --> AI
  Sum --> Stream
  Stream --> WS
```

---

## 2. Race-Free WebSocket Reconnect Replay

```mermaid
sequenceDiagram
  participant C as WebSocket Client
  participant GW as ReplayCoordinator
  participant S as MatchStream (live)
  participant DB as MongoDB

  C->>GW: Connect /ws?matchId=demo&since=42
  GW->>S: 1. Subscribe FIRST (buffer live events)
  GW->>DB: 2. Read Match.nextSeq (highWaterMark = nextSeq - 1)
  loop Paged durable replay (500 balls/page)
    GW->>DB: 3. Find balls seq > cursor && seq <= highWaterMark
    GW->>C: Send ball frames in ascending seq
  end
  GW->>GW: 4. Sort & flush buffered live balls (gap recovery if needed)
  GW->>C: 5. Flush non-ball events (chat, commentary, summary, reaction, leaderboard)
  S-->>GW: 6. Steady-state live delivery (<1s)
```

Key safeguards (`src/realtime/replay-coordinator.ts`, `src/realtime/websocket-server.ts`):
- **No missed balls:** subscribing before reading `nextSeq` prevents any commit-between-read-and-subscribe race.
- **No duplicates on reconnect:** client tracks `lastSeq` and drops frames with `seq <= lastSeq`; server advances `lastSentSeq` only after `send()`.
- **Gap recovery:** if a live ball jumps ahead (`seq > lastSentSeq + 1`), a bounded DB query fills the gap before forwarding.
- **Backpressure:** combined `2,000`-event queue / `1 MiB` buffered-byte limit closes slow consumers with retryable code `1013`.
- **Presence storm protection:** viewer counts (`presence` events) are debounced 500ms per match to avoid O(N²) reconnect storms.

---

## 3. Grounded AI Pipeline (Ask the Match)

```mermaid
flowchart LR
  Q["User Question"] --> V["Validate & Rate Limit"]
  V --> PI["Prompt-Injection Filter"]
  PI -->|"injection"| Refusal["Explicit Refusal (200)"]
  PI --> IC["Fixed Intent Classifier"]
  IC -->|"unsupported"| Refusal
  IC --> DB["Fixed Mongo Read Queries"]
  DB --> Ctx["VerifiedMatchContext (exact stats)"]
  Ctx --> LLM["Gemini 3.5 Flash-Lite (phrasing only)"]
  LLM --> Num["Numeric-Token Validator"]
  Num -->|"all numbers verified"| Out["Return Phrased Answer"]
  Num -->|"invented number / error"| Tpl["Deterministic Template Answer"]
```

---

## 4. Data Model (13 MongoDB Collections)

All indexes are synced on startup in `src/config/database.ts`.

| Collection | Model File | Purpose | Key Indexes / Invariants |
| --- | --- | --- | --- |
| `users` | `user.model.ts` | Accounts, roles (`fan`/`admin`), status (`active`/`disabled`) | unique `{ email: 1 }`; `{ role: 1 }`; `{ status: 1 }` |
| `refreshtokens` | `refresh-token.model.ts` | SHA-256 hashed rotating refresh tokens | unique `{ tokenHash: 1 }`; TTL `{ expiresAt: 1 }` |
| `matches` | `match.model.ts` | Teams, scoreboard, innings summaries, simulator lease | `_id` string (`"demo"`); `nextSeq` starts at `1`, never reset |
| `balls` | `ball.model.ts` | Immutable committed deliveries | unique `{ matchId: 1, seq: 1 }`; replay & stats indexes |
| `predictions` | `prediction.model.ts` | Pre-over fan bucket picks (`0-5`/`6-10`/`11+`) | unique `{ matchId, innings, overIndex, userId }` |
| `usermatchscores` | `leaderboard.model.ts` | Aggregated prediction standings | unique `{ matchId: 1, userId: 1 }`; sort index |
| `chatmessages` | `chat-message.model.ts` | Approved moderated chat messages | `{ matchId: 1, createdAt: -1 }` |
| `ratelimitbuckets` | `rate-limit.model.ts` | Persistent rate-limit windows (auth, chat, ask, reactions) | unique `{ key: 1 }`; TTL `{ expiresAt: 1 }` |
| `commentaries` | `commentary.model.ts` | Completed or terminally failed AI ball commentary | unique `{ matchId: 1, seq: 1 }` |
| `commentaryjobs` | `commentary-job.model.ts` | Durable async retry queue with lease | unique `{ matchId: 1, seq: 1 }`; due & lease indexes |
| `inningssummaries` | `innings-summary.model.ts` | AI innings summary + 3 highlights | unique `{ matchId, generation, innings }` |
| `matchreactions` | `match-reaction.model.ts` | Atomic emoji reaction counters (`🔥👏🏏😱💯🎉`) | unique `{ matchId: 1 }` |
| `adminauditlogs` | `admin-audit-log.model.ts` | Append-only admin action trail | `{ targetUserId, createdAt: -1 }`; `{ createdAt: -1 }` |
| `adminoperationlocks` | `admin-operation-lock.model.ts` | 15s singleton lock for role/status changes | fixed `_id`; TTL `{ expiresAt: 1 }` |

*(14 Mongoose models total, covering all domain state, locks, audit trails, and durable queues.)*

---

## 5. Key Engineering Trade-Offs

| Decision | Benefit | Trade-Off / Mitigation |
| --- | --- | --- |
| **MongoDB instead of Redis** | Zero extra infrastructure; durable leases, queues, and rate limits survive restarts | Higher write contention under extreme scale; mitigate with in-memory/Redis tier at 100k+ fans |
| **Transactions with CAS fallback** | Atomic ball + scoreboard + `nextSeq` commit on replica sets, still safe on standalone Mongo | Slightly more code in `simulator.service.ts` and `prediction.service.ts`, shared via `mongo-errors.ts` |
| **Durable `CommentaryJob` queue** | Live ball feed never waits on Gemini latency or outages | Commentary arrives asynchronously slightly after the ball frame |
| **`ResilientModerationProvider`** | Chat stays responsive when free-tier Gemini hits HTTP `429` (15s cooldown + local blocklist) | Subtle abuse during cooldown relies on regex blocklist; paid Gemini tier removes this pressure |
| **Per-over prediction cache (20s)** | Avoids burning Gemini quota when many fans click Forecast during the same over break | Keyed by `(matchId, innings, over, nextSeq)` so it invalidates automatically on the next ball |
| **Debounced `presence` (500ms)** | Prevents O(N²) viewer-count broadcast storms during reconnect spikes | Count lags by up to 0.5s; opt-in via `enablePresence: true` |
| **Per-request DB role/status check** | Demotion or disabling blocks access immediately even with an unexpired JWT | One indexed PK lookup per protected request (negligible at moderate scale) |
| **Same-origin cookie + Bearer auth** | Works cleanly in browsers (HttpOnly cookies via Next.js proxy) and automated tests/Swagger (`Authorization: Bearer`) | Requires keeping `FRONTEND_ORIGIN` aligned with deployed frontend domain for WS `Origin` check |

---

## 6. What Breaks First at 100,000 Fans

1. **Single-process WebSocket fan-out:** memory, file descriptors, and event-loop CPU serializing & writing to 100k sockets.
   - *Next step:* serialize each frame once, shard across stateless WS gateway instances behind a load balancer, and add a pub/sub fan-out layer.
2. **MongoDB hot-path contention:** replay queries, polling fallbacks, reaction `$inc`, and rate-limit bucket writes.
   - *Next step:* CDN-cache public `GET /matches` and `/analytics`, move ephemeral rate limits/reactions into Redis/edge counters, and batch flushes.
3. **External LLM quota (Gemini):** free-tier RPM limits trigger `429` quickly under 20 balls/min + live chat.
   - *Next step:* dedicated paid quota, response caching (already in place for forecasts), and batched/fallback local commentary.
