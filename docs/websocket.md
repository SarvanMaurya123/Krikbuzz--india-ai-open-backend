# WebSocket Protocol

Connect with a native WebSocket client:

```text
ws://<host>/ws?matchId=demo&since=0
```

- `matchId` is required and restricted to `[A-Za-z0-9._:-]`, max 100 chars.
- `since` is an optional single non-negative safe integer (default `0`).
- Browser `Origin` headers are checked against `FRONTEND_ORIGIN`; disallowed
  origins are rejected during upgrade with HTTP `403`.
- Invalid query parameters are rejected during upgrade with HTTP `400`.
- Unknown matches close with WebSocket code `4404` (`match_not_found`).

## Events

All frames are JSON.

### Ball

```json
{
  "type": "ball",
  "seq": 42,
  "matchId": "demo",
  "data": {
    "innings": 1,
    "over": 6,
    "overIndex": 6,
    "deliveryInOver": 5,
    "batterId": "mum-1",
    "nonStrikerId": "mum-3",
    "bowlerId": "che-6",
    "batterRuns": 4,
    "extras": 0,
    "totalRuns": 4,
    "extraType": null,
    "isLegalDelivery": true,
    "isWicket": false,
    "wicketType": null,
    "dismissedPlayerId": null,
    "generation": 1,
    "timestamp": "2026-12-24T00:00:00.000Z"
  }
}
```

### Chat

```json
{
  "type": "chat",
  "matchId": "demo",
  "data": {
    "id": "message-id",
    "user": { "id": "user-id", "name": "Cricket Fan" },
    "text": "What a shot!",
    "createdAt": "2026-12-24T00:00:00.000Z"
  }
}
```

### Commentary

Commentary is a separate event, emitted asynchronously after ball persistence
and provider completion. It has no ordering guarantee relative to later balls.

```json
{
  "type": "commentary",
  "matchId": "demo",
  "seq": 42,
  "data": {
    "text": "Tejas Naik to Aarav Mehta, driven away for four!",
    "provider": "gemini",
    "createdAt": "2026-12-24T00:00:00.100Z"
  }
}
```

## Replay and delivery semantics

1. On connect, the gateway subscribes to live events before reading the
   committed high-water mark (`nextSeq - 1`).
2. Durable balls with `seq > since` are paged and sent in ascending order.
3. Live events arriving during replay are buffered.
4. After replay, buffered ball events are sent in sequence order, then buffered
   chat/commentary events, then ongoing live events.
5. A detected gap triggers a bounded database recovery query.
6. Slow consumers exceeding the combined 2,000-event queue or 1 MiB buffered
   payload are closed with code `1013`, reason `buffer_overflow`. Reconnect from
   the last applied `seq`.
7. Server shutdown closes clients with `1013`, reason `server_shutdown`.

Delivery is at-least-once. Clients must deduplicate ball events by
`(matchId, seq)` and should sort/ignore non-increasing sequences. Chat events
deduplicate by `data.id`; commentary events by `(matchId, seq)`.

## Multi-process mode

When `MONGO_EVENT_BRIDGE=true`, the API watches persisted collection changes
and emits them locally to WebSocket subscribers. Separate simulator and
commentary workers therefore remain visible to API clients. A claim registry
avoids duplicate local delivery when the API process itself also emits an event.
