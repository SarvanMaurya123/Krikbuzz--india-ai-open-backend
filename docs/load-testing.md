# Load and Resilience Testing

## Automated 50-client WebSocket scenario

Reproduce locally:

```bash
pnpm vitest run src/tests/realtime.websocket.test.ts \
  -t "delivers every live ball in order to 50 simultaneous clients within one second"
```

The test starts a real native WebSocket server on an ephemeral port, opens 50
simultaneous `ws` clients, waits for all 50 to subscribe, then publishes 5
balls. For each ball it waits until all 50 clients receive it and asserts the
fan-out took less than 1000 ms. Every client's sequence must be exactly
`[1, 2, 3, 4, 5]`.

### Report — local automated run

| Metric | Observed |
| --- | --- |
| Concurrent WebSocket clients | 50 |
| Published live balls | 5 |
| Event deliveries | 250 (50 × 5) |
| Missed events | 0 |
| Duplicate events | 0 |
| Sequence gaps / reordering | 0 |
| Publish-to-all-clients latency | Under 1 s assertion per ball |
| Observed test wall time | 319 ms in the latest local run |
| Server transport | Native `ws`, in-process `MatchStream` |
| Environment | Local developer machine, mocked Mongo query layer, Vitest |

This is an integration/load smoke test, not a staging benchmark: it does not
report p50/p95/p99 latency, 500–1,000 client scale, sustained high chat rate,
or MongoDB primary failover. No 100,000-client capacity claim is made.

## Other resilience tests in the suite

- Replay from `since` with paged history and live handoff during replay.
- Unknown match close (`4404`), invalid upgrade (`400`), disallowed origin
  (`403`), and slow-client queue overflow (`1013 buffer_overflow`).
- Concurrent chat/commentary queue limits and ordering after replay.
- Simulator lease exclusion, stale compare-and-set rejection, and post-commit
  hook failure not hiding the committed ball.
- Commentary idempotent enqueue, transient retry, terminal failure, stale job
  lease, and publication only after persistence.
- Prediction duplicate prevention, over lock concurrency, and idempotent score
  aggregation.
- Ask refusal, prompt-injection rejection, rate limiting, numeric validation,
  and provider fallback.
- Moderation fail-closed and block behavior.

## Scenarios to run in staging before capacity claims

1. 50, 500, and 1,000 WebSocket clients with sustained live balls; record
   p50/p95/p99 and max latency, misses, duplicates, gaps, CPU, and memory.
2. Burst reconnect after a simulated network outage using `since`.
3. High chat submission rate with rate-limit and moderation latency.
4. Slow AI provider with growing commentary backlog and worker scale-out.
5. MongoDB replica-set primary failover during live generation/replay.
6. Process/container restart during active simulator and commentary jobs.
