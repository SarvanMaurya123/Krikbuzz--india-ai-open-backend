# Operations Runbook

## Configuration

Required:

- `MONGODB_URI` — MongoDB connection string.
- `JWT_ACCESS_SECRET` — at least 16 characters; use a long random secret.

Important optional settings:

| Variable | Default | Notes |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development`, `test`, or `production` |
| `PORT` | `4000` | API port |
| `TRUST_PROXY` | `false` | Set `true` only behind a trusted single proxy/load balancer so client IPs are correct for limits/audit |
| `API_BASE_PATH` | `/api` | Must start with `/` |
| `FRONTEND_ORIGIN` | `http://localhost:3000` | Comma-separated CORS/WS origins |
| `JWT_ACCESS_TTL` | `10m` | Access-token lifetime |
| `JWT_REFRESH_TTL_MS` | 7 days | Rotating refresh lifetime |
| `PASSWORD_HASH_COST` | `12` | bcrypt cost 10–15 |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | empty | Empty key uses local fallback providers for Ask Match, commentary, and predictions |
| `SIMULATOR_ENABLED` | `true` | Starts simulator generation in API process |
| `SIMULATOR_INTERVAL_MS` | `3000` | Capped at 3000 ms |
| `SIMULATOR_LEASE_TTL_MS` | `10000` | Simulator lease duration |
| `RUN_SIMULATOR_WORKER` | `true` | API process role flag |
| `RUN_COMMENTARY_WORKER` | `true` | API process role flag |
| `MONGO_EVENT_BRIDGE` | `false` | Required for separate worker processes |
| `AI_COMMENTARY_MAX_ATTEMPTS` | `3` | Bounded job retries |
| `AI_COMMENTARY_POLL_MS` | `1000` | Queue poll interval |
| `AI_COMMENTARY_LEASE_MS` | `30000` | Job claim lease |
| `ASK_RATE_LIMIT_COUNT` / `ASK_RATE_LIMIT_WINDOW_MS` | `20` / `60000` | Ask limit |
| `AUTH_RATE_LIMIT_COUNT` / `AUTH_RATE_LIMIT_WINDOW_MS` | `30` / `900000` | Signup/login limits |
| `CHAT_RATE_LIMIT_COUNT` / `CHAT_RATE_LIMIT_WINDOW_MS` | `5` / `10000` | Chat limit |
| `LOG_LEVEL` | `info` | Pino level |

Invalid configuration fails fast at startup. Secrets belong in a secret manager
or untracked `.env`; never commit real `.env` files.

## Local startup

Local: `pnpm install && pnpm dev`.

Run the API and workers as separate Node.js processes when you need isolated
worker ownership. The simulator lease ensures one active simulator leader.
Durable coordination uses MongoDB unique indexes, conditional updates, and
leases.

Production topology:

- Managed MongoDB replica set with authentication, backups, and tested restore.
- One or more API/WS replicas with `MONGO_EVENT_BRIDGE=true`.
- Independent simulator worker (lease elects one active per match).
- Independent commentary workers; scale by job backlog (`AI_COMMENTARY_POLL_MS`).
- Load balancer supporting WebSocket upgrade and idle timeouts.
- TLS termination and secrets injected at runtime.

## Admin bootstrap

Signup cannot choose a role. Promote an existing user through the controlled
CLI with production environment variables loaded:

```bash
pnpm admin:promote admin@example.com
pnpm admin:demote admin@example.com
```

The CLI connects to MongoDB, updates only `role` through the same serialized,
audited admin service used by the API, logs no credentials, refuses to remove
the last active admin, and exits non-zero if the account does not exist.
Disabled accounts remain unable to authenticate. Public signup cannot choose a
role.

### Admin lifecycle and incident response

- Grant least privilege: use the CLI only for bootstrap/break-glass and use
  `/api/admin/users/:id/role` for normal changes.
- Self-demotion/disable is blocked by API; if an admin must step down, another
  active admin performs it or an operator uses the CLI.
- A demoted/disabled admin loses access on their next protected request because
  auth middleware loads current role/status from MongoDB; their refresh tokens
  are also revoked.
- If a session is suspected compromised, use
  `POST /api/admin/users/:id/sessions/revoke`. Existing short-lived access
  tokens remain bound to current DB status/role, and disabling blocks them.
- Review `GET /api/admin/audit-logs` or the `adminauditlogs` collection for who
  changed roles/statuses or revoked sessions. Audit records include actor,
  target, request ID, IP, timestamp, and before/after details, never secrets.
- If an admin mutation returns `409 ADMIN_OPERATION_IN_PROGRESS`, retry after
  the hint; the lock lease is 15 seconds and is released in `finally`.
- Enable `TRUST_PROXY=true` only behind a trusted load balancer; otherwise
  per-IP auth rate limits and audit IP fields may reflect the proxy address.

## Observability

The service emits structured Pino JSON logs (pretty output in development)
with request IDs, match IDs, ball sequence, worker/provider fields, latency,
and error classification. Sensitive values (passwords, cookies, bearer tokens,
password hashes) are redacted. Never log raw provider requests or API keys.

There is no standalone Prometheus `/metrics` endpoint in the current build.
Use log aggregation and MongoDB operational queries for monitoring:

- HTTP request rate/latency/errors and WebSocket connect/disconnect events from
  Pino HTTP/socket logs.
- Simulator throughput and last committed ball from `"Simulator ball committed"`
  logs and `matches.nextSeq`.
- Simulator lease changes via lease warnings and `match.simulator.leaseOwner`.
- Commentary backlog/errors from `CommentaryJob` counts by status and
  `lastErrorCode`, plus worker/provider latency logs.
- Chat moderation decision/block rate, provider latency, and errors from logs.
- Rate-limit issues from HTTP `429` responses and `RateLimitBucket` expiry.

Suggested alerts:

- No committed demo ball for > 3× `SIMULATOR_INTERVAL_MS`.
- Simulator lease owner changes repeatedly.
- Commentary `queued` backlog or oldest due job exceeds service objective.
- Spike in 5xx/503, moderation blocks/unavailability, or WebSocket
  disconnects/`buffer_overflow`.
- MongoDB unavailable or replication lag.

## Runbooks

### Demo match stops generating

1. Check simulator worker logs and process health.
2. `GET /api/matches/demo` and verify `status` and `simulator.enabled`.
3. Confirm `mongo` is healthy and `simulator.leaseExpiresAt` is advancing on
   the active worker.
4. Resume with an admin `POST /api/matches/demo/simulate` body
   `{"action":"resume"}` (or `start`), then inspect next committed `seq`.
5. If multiple workers flap the lease, check clock skew and restart loops.

### Commentary backlog or failures

1. Count `commentaryjobs` by `status` and inspect `lastErrorCode`.
2. Check whether provider credentials/network are valid. Transient failures
   retry with bounded backoff; non-retryable provider rejections fail fast.
3. Scale commentary workers or reduce `AI_COMMENTARY_POLL_MS`.
4. After fixing the cause, requeue a terminal job as admin:
   `POST /api/matches/:id/commentary/:seq/reprocess` (returns `202`).

### Moderation or Ask provider outage

- Chat moderation fails closed with `503 MODERATION_UNAVAILABLE`; chat is not
  stored or broadcast.
- Ask Match and commentary fall back to deterministic local output when the
  provider errors or returns invalid output. Check provider latency/error logs
  and `GEMINI_API_KEY`; no match scoring is affected.
- If credentials are missing in non-test environments, local providers are
  selected and no external call is made.

### WebSocket disconnect storm

1. Reconnecting clients should reconnect to `/ws?matchId=<id>&since=<lastSeq>`.
2. An overflow close is `1013` with reason `buffer_overflow`; verify consumer
   speed and reconnect behavior.
3. Validate load balancer WebSocket idle/upgrade settings and allowed
   `FRONTEND_ORIGIN` values (disallowed origins return HTTP `403`).

### Graceful shutdown and deploy drain

The process handles `SIGTERM`/`SIGINT` by stopping HTTP acceptance, stopping the
simulator and commentary workers (finishing in-flight work/releasing leases),
stopping the Mongo event bridge, closing WebSockets with retryable `1013`
(`server_shutdown`), closing HTTP, disconnecting MongoDB, then exiting. Set
orchestrator grace periods above in-flight provider timeouts plus drain time.
Run workers independently from API deploys.

### Backup and restore

Use managed MongoDB snapshots/backups. Periodically restore to an isolated
replica set and verify `users`, `matches`, `balls`, `predictions`,
`usermatchscores`, `chatmessages`, `commentaries`, and `commentaryjobs` counts
and that `balls` has a unique `(matchId, seq)` index. Never restore over a live
cluster without stopping writers.

### Dependency and source scanning

Run `pnpm audit` (or your registry scanner) in CI after lockfile changes and
run source security checks before deployment. Never bake `.env` or secrets
into release artifacts.
