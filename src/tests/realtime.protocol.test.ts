import { describe, expect, it } from "vitest";
import type { Ball } from "../models/ball.model.js";
import {
  parseWsQuery,
  toBallEvent,
  WsQueryError,
} from "../realtime/protocol.js";

function makeBall(overrides: Partial<Ball> = {}): Ball {
  return {
    matchId: "demo",
    seq: 7,
    innings: 2,
    overIndex: 16,
    deliveryInOver: 4,
    batterId: "batter-1",
    nonStrikerId: "batter-2",
    bowlerId: "bowler-1",
    batterRuns: 4,
    extras: 0,
    totalRuns: 4,
    extraType: null,
    isLegalDelivery: true,
    isWicket: false,
    wicketType: null,
    dismissedPlayerId: null,
    generation: 3,
    timestamp: new Date("2026-01-01T00:00:03.000Z"),
    ...overrides,
  };
}

describe("parseWsQuery", () => {
  it("parses matchId and optional since", () => {
    expect(
      parseWsQuery(new URLSearchParams("matchId=demo&since=12")),
    ).toEqual({ matchId: "demo", since: 12 });
    expect(
      parseWsQuery(new URLSearchParams("matchId=abc_DEF-1.2:3")),
    ).toEqual({ matchId: "abc_DEF-1.2:3", since: 0 });
    expect(
      parseWsQuery(new URLSearchParams("matchId=demo&since=")),
    ).toEqual({ matchId: "demo", since: 0 });
  });

  it.each([
    "",
    "since=1",
    "matchId=",
    "matchId=demo&since=-1",
    "matchId=demo&since=1.5",
    "matchId=demo&since=abc",
    "matchId=demo&since=1&since=2",
    `matchId=${"a".repeat(101)}`,
    "matchId=bad%20id",
  ])("rejects invalid query %s", (query) => {
    expect(() => parseWsQuery(new URLSearchParams(query))).toThrow(
      WsQueryError,
    );
  });
});

describe("toBallEvent", () => {
  it("maps the persisted ball into the documented WebSocket event shape", () => {
    expect(toBallEvent(makeBall())).toEqual({
      type: "ball",
      seq: 7,
      matchId: "demo",
      data: {
        innings: 2,
        over: 16,
        overIndex: 16,
        deliveryInOver: 4,
        batterId: "batter-1",
        nonStrikerId: "batter-2",
        bowlerId: "bowler-1",
        batterRuns: 4,
        extras: 0,
        totalRuns: 4,
        extraType: null,
        isLegalDelivery: true,
        isWicket: false,
        wicketType: null,
        dismissedPlayerId: null,
        generation: 3,
        timestamp: "2026-01-01T00:00:03.000Z",
      },
    });
  });

  it("preserves extras and wicket details", () => {
    const event = toBallEvent(
      makeBall({
        extras: 1,
        totalRuns: 1,
        extraType: "wide",
        isLegalDelivery: false,
        isWicket: true,
        wicketType: "run_out",
        dismissedPlayerId: "batter-2",
      }),
    );

    expect(event.data).toMatchObject({
      extras: 1,
      totalRuns: 1,
      extraType: "wide",
      isLegalDelivery: false,
      isWicket: true,
      wicketType: "run_out",
      dismissedPlayerId: "batter-2",
    });
  });
});
