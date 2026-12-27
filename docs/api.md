# HTTP API

Base path: `/api`. Interactive schema and examples: `/api-docs/`.

Auth uses HttpOnly cookies set by signup/login/refresh (`accessToken`, `refreshToken`)
and also supports `Authorization: Bearer <token>` on protected routes.
Signup and login both return the short-lived access token in the JSON body (`{ token, user }`). Error bodies use:

```json
{ "error": { "code": "STABLE_CODE", "message": "Safe message", "details": [] } }
```

## Health

| Method | Path | Auth | Response |
| --- | --- | --- | --- |
| GET | `/health` | none | `200 { "status": "ok" }` |

## Auth

| Method | Path | Auth | Request | Success |
| --- | --- | --- | --- | --- |
| POST | `/auth/signup` | none | `{ name, email, password }` | `201 { token, user }` + cookies |
| POST | `/auth/login` | none | `{ email, password }` | `200 { token, user }` + cookies |
| POST | `/auth/refresh` | refresh cookie | empty | `200 { token, user }` + rotated cookies |
| POST | `/auth/logout` | optional refresh cookie | empty | `200 { message }` |
| GET | `/auth/me` | access token | — | `200 { user }` |

`user` is `{ id, name, email, role }`; password hashes are never returned.
Signup always creates `fan`. Login failures use `401 INVALID_CREDENTIALS`.
Duplicate email returns `409 EMAIL_TAKEN`. Validation failures return `400`.
Signup/login are rate limited per client IP with `429 RATE_LIMITED` and
`Retry-After`; login also applies a per-account bucket. Protected routes
revalidate the active user and current role in MongoDB on every request.

## Admin management

All routes below require a current active `admin` account. Actor, request ID,
target, and before/after values are recorded in an audit log. Role/status
changes acquire a short-lived distributed mutation lock.

| Method | Path | Request | Success |
| --- | --- | --- | --- |
| GET | `/admin/users?page=&limit=&search=&role=&status=` | — | `200 { users, pagination }` |
| PATCH | `/admin/users/:id/role` | `{ "role": "fan" \| "admin" }` | `200 { user }` |
| PATCH | `/admin/users/:id/status` | `{ "status": "active" \| "disabled" }` | `200 { user }` |
| POST | `/admin/users/:id/sessions/revoke` | empty | `200 { revokedSessions }` |
| GET | `/admin/audit-logs?limit=50` | — | `200 { logs }` |

`page` defaults to `1`, `limit` to `20` (max `100`), `search` is escaped and
bounded to 100 characters, and audit log `limit` is max `100`. Admin users
include safe fields only: `id`, `name`, `email`, `role`, `status`, timestamps.

Safety rules:

- Admins cannot change their own role or status through these routes.
- The last active admin cannot be demoted or disabled; `409 LAST_ADMIN_PROTECTION`.
- Role/status changes revoke refresh sessions; disabling also blocks access
  tokens immediately through per-request active-user validation.
- A held mutation lock returns `409 ADMIN_OPERATION_IN_PROGRESS` with retry hint.
- Unknown target returns `404 USER_NOT_FOUND`; invalid IDs/bodies return `400`.
- Use the controlled CLI (`pnpm admin:promote` / `pnpm admin:demote`) for
  break-glass role changes.

## Matches and balls

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/matches` | none | `200 { matches }` |
| GET | `/matches/:id` | none | `200 { match }`; `404 MATCH_NOT_FOUND` |
| GET | `/matches/:id/balls?since=0&limit=1000` | none | Balls with `seq > since`, ascending, max limit 5000 |
| POST | `/matches/:id/simulate` | admin | `{ "action": "start" \| "pause" \| "resume" }` |

`GET /matches/:id/balls` returns
`{ balls, hasMore, nextSince }`. `since` defaults to `0`; `limit` defaults to
`1000`. Match response includes teams, scoreboard, overs, run rate, innings,
next sequence, and simulator enabled/generation state.

Admin simulation actions are `start` (sets status live and enabled), `pause`
(disables simulator and clears lease fields), and `resume` (enables without
resetting status). Fan requests receive `403`.

## Predictions and leaderboard

| Method | Path | Auth | Request | Success |
| --- | --- | --- | --- | --- |
| GET | `/matches/:id/predictions/me` | any active user | — | `200 { predictions }` |
| POST | `/matches/:id/predictions/insight` | none | `{ innings, over }` | `200 { insight }` |
| POST | `/matches/:id/predictions` | fan | `{ innings, over, bucket }` | `201 { prediction }` |
| GET | `/matches/:id/leaderboard` | none | — | `200 { leaderboard }` |

`bucket` is `"0-5"`, `"6-10"`, or `"11+"`. Predictions lock when the over's
first ball commits; late submissions, edits, and duplicates are rejected.
Points are `10` exact and `3` adjacent. Ensure a prediction targets the current
open innings/over established by match state.

The insight endpoint produces a Gemini-backed forecast when configured,
otherwise it falls back to a bounded local model. It uses only verified match
facts and returns a bucket, confidence, explanation, source, and basis.

## Chat

| Method | Path | Auth | Request | Success |
| --- | --- | --- | --- | --- |
| GET | `/matches/:id/chat?limit=50` | none | — | `200 { messages }` |
| POST | `/matches/:id/chat` | any active user | `{ "text": "..." }` | `201 { message }` |

Text is normalized, 1–500 characters. Per-user rate limit returns
`429 RATE_LIMITED` with `Retry-After`. Moderation block returns
`422 MESSAGE_BLOCKED`; moderation outage returns `503 MODERATION_UNAVAILABLE`.
Approved messages persist and publish a `chat` WebSocket event.

## Ask Match

| Method | Path | Auth | Request | Success |
| --- | --- | --- | --- | --- |
| POST | `/matches/:id/ask` | none (rate limited) | `{ "question": "..." }` | `200 { "answer": "..." }` |

Question length is 1–500 characters after whitespace normalization. Supported
questions cover score, wickets/overs, run rate, top scorer, top wicket-taker,
named batter runs/balls, recent deliveries, and innings totals. Unsupported or
unavailable information returns `200` with an explicit refusal/not-available
answer rather than a guess. Rate limiting returns `429 RATE_LIMITED` with
`Retry-After`. Prompt-injection patterns are refused without calling the LLM.

## Commentary and innings summaries

| Method | Path | Auth | Success |
| --- | --- | --- | --- |
| GET | `/matches/:id/commentary?since=0&limit=200` | none | `200 { commentary }` |
| GET | `/matches/:id/innings-summaries` | none | `200 { summaries }` |
| POST | `/matches/:id/commentary/:seq/reprocess` | admin | `202 { "status": "queued" }` |

Only terminally failed jobs are requeued. Unknown commentary returns
`404 COMMENTARY_NOT_FOUND`; non-failed jobs return `409 COMMENTARY_NOT_FAILED`.
