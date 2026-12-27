# Krikbuzz Live Backend

TypeScript, Express, MongoDB, and native WebSocket backend for a live cricket
fan experience. Match scoring is server-authoritative; clients and AI providers
never determine official scores.

## Features

- JWT access cookies, rotating hashed refresh tokens, fan/admin roles.
- Deterministic demo match simulator with durable sequence allocation and a
  MongoDB-backed single-writer lease.
- Native WebSocket `/ws` feed with durable replay, live handoff, gap recovery,
  and bounded client queues.
- Innings prediction locking, idempotent scoring, and a leaderboard aggregate.
- Persisted, rate-limited, moderated chat with realtime delivery.
- Asynchronous ball commentary with durable retry jobs and safe reprocessing.
- Ask-the-Match answers grounded in stored statistics, with explicit refusals
  and numeric-output validation.
- OpenAPI/Swagger and a comprehensive Vitest suite.

## Quick start

Requirements: Node.js 22+, pnpm, and MongoDB. MongoDB transactions require a
replica set; the simulator falls back safely when transactions are unavailable.
The implementation uses MongoDB for leases, rate limits, and job queues.

```bash
pnpm install
cp .env.example .env
# Set MONGODB_URI, JWT_ACCESS_SECRET, and optionally GEMINI_API_KEY
pnpm dev
```

Useful commands:

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm start
pnpm admin:promote you@example.com
```

Swagger UI is served at `/api-docs/` when the API is running.

## Admin bootstrap

Public signup always creates a `fan`. Promote an existing account with the
controlled CLI (never via a public endpoint):

```bash
pnpm admin:promote admin@example.com
pnpm admin:demote admin@example.com
```

Promotion/demotion is serialized with a short-lived MongoDB lock, refuses to
remove the last active admin, revokes the target's refresh sessions, and writes
an admin audit record. Public signup always creates a `fan`.

Admin-only management APIs:

- `GET /api/admin/users` — safe paginated search/filter listing
- `PATCH /api/admin/users/:id/role` — role changes with self/last-admin guards
- `PATCH /api/admin/users/:id/status` — enable/disable with self/last-admin guards
- `POST /api/admin/users/:id/sessions/revoke` — revoke refresh sessions
- `GET /api/admin/audit-logs` — recent admin audit events

Protected routes revalidate the active user and current role from MongoDB, so
demotion, disabling, or session revocation cannot be bypassed with a stale
access token during its remaining lifetime.

## Documentation

- [Architecture](docs/architecture.md)
- [HTTP API](docs/api.md)
- [WebSocket protocol](docs/websocket.md)
- [Data model](docs/data-model.md)
- [Operations runbook](docs/operations.md)
- [Load testing](docs/load-testing.md)

## Verification

Latest local verification: `pnpm typecheck`, `pnpm test`, and `pnpm build`
pass. The WebSocket suite covers 50 simultaneous clients, reconnect replay,
ordering, origin validation, and backpressure. See
[load-testing.md](docs/load-testing.md) for measured conditions and limits;
no 100,000-fan capacity claim is made.
