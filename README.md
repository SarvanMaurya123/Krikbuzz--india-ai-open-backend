# Krikbuzz Live — Backend

Real-time cricket backend built with **Node.js, TypeScript, Express, MongoDB/Mongoose, native WebSockets (`ws`), and Google Gemini AI (`gemini-3.5-flash-lite`)**. Match scoring is strictly server-authoritative — clients and AI providers never decide official scores.

> **No Redis and no Docker required.** Leases, job queues, rate-limit buckets, and optional multi-instance fan-out (`MONGO_EVENT_BRIDGE=true`) all run on MongoDB.

---

## Live Links

| Service | URL |
| --- | --- |
| Live API (Railway) | https://krikbuzz-india-ai-open-backend-production.up.railway.app |
| Health Check | https://krikbuzz-india-ai-open-backend-production.up.railway.app/api/health |
| Swagger / OpenAPI Docs | https://krikbuzz-india-ai-open-backend-production.up.railway.app/api-docs/ |
| Live Frontend (Vercel) | https://krikbuzz-india-ai-open-frontend.vercel.app/ |
| Frontend GitHub | https://github.com/SarvanMaurya123/Krikbuzz--india-ai-open-frontend |

---

## Test Accounts

| Role | Email | Notes |
| --- | --- | --- |
| Fan | `abc@gmail.com` | Standard fan account (predictions, chat, Ask AI, reactions). Set password via DB/seed or sign up any new fan at `/signup`. |
| Admin | `admin@gmail.com` | Admin account (simulator control, failed commentary retry, user & audit management). |

> Public signup **always** creates a `fan`. Passwords are never committed to source control. Promote any existing account using the controlled CLI:
> ```bash
> pnpm admin:promote admin@gmail.com
> pnpm admin:demote user@example.com
> ```

---

## Local Setup

Requirements: **Node.js 22+**, **pnpm**, and **MongoDB** (local or MongoDB Atlas).

```bash
pnpm install
cp .env.example .env
# Fill in MONGODB_URI, JWT_ACCESS_SECRET, and GEMINI_API_KEY
pnpm dev
```

Useful commands:

```bash
pnpm typecheck    # TypeScript check (tsc --noEmit)
pnpm test         # Run full Vitest suite (28 suites, 236 tests)
pnpm build        # Compile dist/ (tsc -p tsconfig.json)
pnpm start        # Run production build (node dist/server.js)
```

Swagger UI is served at `http://localhost:4000/api-docs/`.

---

## Environment Variables (`.env.example`)

| Variable | Default | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development`, `test`, or `production` |
| `PORT` | `4000` | HTTP + WebSocket listen port |
| `TRUST_PROXY` | `false` | Set `true` behind Railway/Render/reverse proxy |
| `API_BASE_PATH` | `/api` | Base path for REST routes |
| `FRONTEND_ORIGIN` | `http://localhost:3000` | Comma-separated allowed CORS & WS origins |
| `MONGODB_URI` | *(required)* | MongoDB connection string |
| `JWT_ACCESS_SECRET` | *(required, ≥16 chars)* | HS256 signing secret |
| `JWT_ACCESS_TTL` | `10m` | Short-lived access token lifetime |
| `JWT_REFRESH_TTL_MS` | `604800000` | Refresh token TTL (7 days) |
| `PASSWORD_HASH_COST` | `12` | bcrypt hash cost |
| `AI_PROVIDER` | `gemini` | Gemini-only provider |
| `GEMINI_API_KEY` | `""` | Google AI Studio API key (falls back locally if empty) |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Fast low-latency Gemini model |
| `MODERATION_TIMEOUT_MS` | `3000` | Per-attempt moderation timeout |
| `MODERATION_MAX_ATTEMPTS` | `2` | Bounded moderation retries |
| `AI_COMMENTARY_TIMEOUT_MS` | `3000` | Commentary provider timeout |
| `AI_COMMENTARY_MAX_ATTEMPTS` | `3` | Max job attempts before marking failed |
| `AI_COMMENTARY_RETRY_BASE_MS` | `1000` | Exponential backoff base delay |
| `AI_COMMENTARY_RETRY_MAX_MS` | `30000` | Exponential backoff cap |
| `AI_COMMENTARY_POLL_MS` | `1000` | Commentary worker poll interval |
| `AI_COMMENTARY_LEASE_MS` | `30000` | Job lease duration |
| `AI_ASK_TIMEOUT_MS` | `3000` | Timeout for Ask Match, predictions, and innings summary |
| `ASK_RATE_LIMIT_COUNT` / `ASK_RATE_LIMIT_WINDOW_MS` | `20` / `60000` | Ask Match rate limit |
| `SIMULATOR_ENABLED` | `true` | Auto-start demo match simulator |
| `SIMULATOR_INTERVAL_MS` | `3000` | Ball interval (≤ 3s) |
| `SIMULATOR_LEASE_TTL_MS` | `10000` | Single-writer MongoDB lease TTL |
| `RUN_SIMULATOR_WORKER` | `true` | Run simulator inside API process |
| `RUN_COMMENTARY_WORKER` | `true` | Run commentary worker inside API process |
| `MONGO_EVENT_BRIDGE` | `false` | Set `true` to fan out events via Mongo change streams |
| `AUTH_RATE_LIMIT_COUNT` / `AUTH_RATE_LIMIT_WINDOW_MS` | `30` / `900000` | Signup/login rate limit |
| `CHAT_RATE_LIMIT_COUNT` / `CHAT_RATE_LIMIT_WINDOW_MS` | `5` / `10000` | Fan chat rate limit (5 msgs / 10s) |
| `LOG_LEVEL` | `info` | Pino log level |

---

## Feature Status

### Mandatory Requirements
| ID | Requirement | Status | Implementation |
| --- | --- | :---: | --- |
| M1 | Auth & RBAC (`fan`/`admin`, Bearer + cookies) | ✅ Done | `auth.routes.ts`, `require-auth.ts`, `require-role.ts`; per-request DB revalidation of `role` & `status` |
| M2 | Live feed, sequenced balls, legal-ball overs, run rate | ✅ Done | `simulator.engine.ts`, `scoring.ts`, unique `(matchId, seq)` index, `GET /api/matches/:id/balls?since=` |
| M3 | Realtime WS `<1s` + race-free reconnect replay | ✅ Done | `/ws?matchId=<id>&since=<seq>`, `ReplayCoordinator`, gap recovery, bounded buffers (`1013`), tested at 50 concurrent clients |
| M4 | Pre-over predictions, lock, score (10/3), leaderboard | ✅ Done | `prediction.service.ts`, unique `(matchId, innings, overIndex, userId)`, live WS `leaderboard` push |
| M5 | Realtime fan chat, `5/10s` rate limit, AI moderation (`422`) | ✅ Done | `chat.service.ts`, MongoDB rate-limit buckets, `ResilientModerationProvider` |
| M6 | Async ball commentary + grounded Ask the Match | ✅ Done | `commentary.worker.ts` durable queue, `ask.service.ts` intent classifier + numeric validator |
| M7 | Product quality, tests, Swagger docs | ✅ Done | 30 OpenAPI-documented HTTP routes, 28 suites / 236 Vitest tests passing |

### Good-to-Have & Advanced Features
| Feature | Status | Details |
| --- | :---: | --- |
| G1 Multi-instance WS scaling (no Redis) | ✅ Optional | `MONGO_EVENT_BRIDGE=true` MongoDB change-stream bridge + deduplication claim registry |
| G2 AI innings summary (3 highlights) | ✅ Done | `innings-summary.worker.ts`, numeric validation, persisted & broadcast over WS |
| Live WS Viewer Presence | ✅ Done | Coalesced `presence` broadcast (500ms debounce) + `GET /api/matches/:id/viewers` |
| Live Emoji Reactions | ✅ Done | Atomic `$inc` counters + WS `reaction` broadcast (`GET/POST /api/matches/:id/reactions`) |
| Live Match Analytics | ✅ Done | `GET /api/matches/:id/analytics` (win probability, partnership, run distribution, fall of wickets) |
| Calibrated AI Over Forecast | ✅ Done | `POST /api/matches/:id/predictions/insight` (phase, per-over rate, striker SR, bowler econ, probabilities, 20s cache) |
| Admin Overview & Audit Console | ✅ Done | `GET /api/admin/overview`, `AdminOperationLock`, last-admin guard, append-only `AdminAuditLog` |

---

## AI Usage Log

**Provider & Model:** Google Gemini REST API — **`gemini-3.5-flash-lite`** (single constant `DEFAULT_GEMINI_MODEL` in `src/providers/ai/gemini.provider.ts`).

| AI Feature | Temperature | Guardrails & Validation | Fallback Behavior |
| --- | :---: | --- | --- |
| **Ball-by-ball Commentary** (`commentary.worker.ts`) | `0.4` | Structured delivery facts only (`overNumber` 1-based + `overDisplay`), max 280 chars, plain text, async durable queue so live feed never blocks | Exponential backoff retry (up to 3 attempts), then terminal `failed` record + admin retry endpoint |
| **Chat Moderation** (`moderation.provider.ts`) | `0` | Strict JSON `{"allowed": boolean, "reasonCode": string}`, fast local blocklist runs first for abuse/profanity/prompt-injection (`422 MESSAGE_BLOCKED`) | `ResilientModerationProvider`: 15s cooldown + local safety fallback on Gemini HTTP `429`/timeout (fail-closed `503` preserved in `chat.service.ts` unit tests) |
| **Ask the Match** (`ask.service.ts`) | `0.2` | Prompt-injection regex filter, fixed intent classifier, verified Mongo stats only, numeric-token validator rejects any invented number | Deterministic template answer (`answer-template.ts`) |
| **Over Prediction Forecast** (`prediction-insight.service.ts`) | `0.15` | Strict JSON schema (`bucket`, `confidence`, `expectedRuns`, normalized `probabilities`, `factors`); 20s cache per `(matchId, innings, over, nextSeq)` | Calibrated local probabilistic model using phase, normalized 6-ball pace, wickets, boundaries, dots, SR, economy, RRR |
| **Innings Summary** (`innings-summary.worker.ts`) | `0.25` | Strict JSON with exactly 3 highlights; numeric-token validator rejects hallucinated numbers | Deterministic 3-highlight local summary |

### Notable AI Engineering Changes
- **Model migration:** switched from `gemini-2.5-flash` (which began returning HTTP `404` for new API keys) to **`gemini-3.5-flash-lite`** — verified live across all 5 providers in ~0.87–1.02s.
- **Over wording fix:** passed 1-based `overNumber` and `overDisplay` (`"4.1"`) so commentary says *"5th over"* instead of *"fourth over"*.
- **Prediction calibration fix:** replaced raw 12-ball sum (which treated 2 overs as 1) with normalized 6-ball `recentPerOverRate` plus match phase and player form.
- **Provider cleanup:** removed unused Mistral/OpenRouter providers and kept Gemini-only.

---

## Documentation Index

- [ARCHITECTURE.md](ARCHITECTURE.md) — Diagrams, data model, and engineering trade-offs
- [docs/api.md](docs/api.md) — HTTP endpoint reference
- [docs/websocket.md](docs/websocket.md) — WebSocket protocol & replay semantics
- [docs/data-model.md](docs/data-model.md) — Collection schemas & indexes
- [docs/operations.md](docs/operations.md) — Operational runbook
- [docs/load-testing.md](docs/load-testing.md) — Measured load conditions & limits

## Verification

Latest verification:
- `pnpm typecheck` (`tsc --noEmit`): **Passed (0 errors)**
- `pnpm test` (`vitest run`): **28/28 suites, 236/236 tests passed** (includes 50-simultaneous-client WebSocket replay & ordering test)
- `pnpm build` (`tsc -p tsconfig.json`): **Passed**
