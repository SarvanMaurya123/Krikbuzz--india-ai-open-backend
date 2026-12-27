import { describe, expect, it } from "vitest";
import type { Match } from "../models/match.model.js";
import {
  DEMO_MATCH_ID,
  createDemoMatchState,
} from "../modules/simulator/demo-match.js";
import {
  advanceMatch,
  createSeededRng,
  seedForDelivery,
  type Rng,
} from "../modules/simulator/simulator.engine.js";

const FIXED_NOW = new Date("2026-01-01T00:00:00.000Z");

function sequenceRng(values: number[]): Rng {
  let index = 0;
  return () => values[Math.min(index++, values.length - 1)] ?? 0;
}

function applyNext(match: Match, next: ReturnType<typeof advanceMatch>["next"]): Match {
  return {
    ...match,
    status: next.status,
    currentInnings: next.currentInnings,
    currentOver: next.currentOver,
    legalBallsInOver: next.legalBallsInOver,
    nextSeq: next.nextSeq,
    scoreboard: next.scoreboard,
    innings: next.innings,
    simulator: {
      ...match.simulator,
      generation: next.generation,
    },
  };
}

describe("demo match simulator engine", () => {
  it("is deterministic for the same match state and seed", () => {
    const state = createDemoMatchState(FIXED_NOW);
    const seed = seedForDelivery(DEMO_MATCH_ID, 1, state.nextSeq);

    const first = advanceMatch(state, createSeededRng(seed), FIXED_NOW);
    const second = advanceMatch(state, createSeededRng(seed), FIXED_NOW);

    expect(first).toEqual(second);
  });

  it("normalizes mongoose-style documents before scoring", () => {
    const state = createDemoMatchState(FIXED_NOW);
    const documentLike = {
      toObject: () => state,
    } as unknown as Match;

    const result = advanceMatch(documentLike, () => 0.7, FIXED_NOW);

    expect(result.ball.batterRuns).toBe(4);
    expect(result.next.scoreboard.runs).toBe(4);
    expect(result.next.scoreboard.battingTeamId).toBe(
      state.scoreboard.battingTeamId,
    );
    expect(result.next.scoreboard.batters[0]?.balls).toBe(1);
  });

  it("generates ordered deliveries with valid totals and transitions", () => {
    let state = createDemoMatchState(FIXED_NOW);
    const balls = [];

    for (let count = 0; count < 800; count += 1) {
      const seed = seedForDelivery(
        DEMO_MATCH_ID,
        state.simulator.generation,
        state.nextSeq,
      );
      const result = advanceMatch(state, createSeededRng(seed), FIXED_NOW);
      balls.push(result.ball);
      state = applyNext(state, result.next);
    }

    expect(balls.map((ball) => ball.seq)).toEqual(
      Array.from({ length: 800 }, (_, index) => index + 1),
    );
    for (const ball of balls) {
      expect(ball.totalRuns).toBe(ball.batterRuns + ball.extras);
      expect(ball.overIndex).toBeGreaterThanOrEqual(0);
      expect(ball.deliveryInOver).toBeGreaterThanOrEqual(1);
      if (ball.isWicket) {
        expect(ball.dismissedPlayerId).toBeTruthy();
      }
    }

    const generations = new Set(balls.map((ball) => ball.generation));
    expect(generations.has(1)).toBe(true);
    expect(generations.has(2)).toBe(true);
    expect(state.nextSeq).toBe(801);
    expect(state.currentInnings).toBeGreaterThanOrEqual(1);

    const inningsNumbers = new Set(balls.map((ball) => ball.innings));
    expect(inningsNumbers.has(1)).toBe(true);
    expect(inningsNumbers.has(2)).toBe(true);
  });

  it("sets a chase target after the first innings", () => {
    let state = createDemoMatchState(FIXED_NOW);
    let sawSecondInnings = false;

    for (let count = 0; count < 800 && !sawSecondInnings; count += 1) {
      const seed = seedForDelivery(
        DEMO_MATCH_ID,
        state.simulator.generation,
        state.nextSeq,
      );
      const result = advanceMatch(state, createSeededRng(seed), FIXED_NOW);
      state = applyNext(state, result.next);
      if (state.currentInnings === 2) {
        sawSecondInnings = true;
        const firstInnings = state.innings.find((entry) => entry.innings === 1);
        expect(firstInnings?.completed).toBe(true);
        expect(state.scoreboard.target).toBe((firstInnings?.runs ?? 0) + 1);
        expect(state.scoreboard.battingTeamId).toBe(firstInnings?.bowlingTeamId);
      }
    }

    expect(sawSecondInnings).toBe(true);
  });

  it("keeps legal-ball over progression and changes bowler after an over", () => {
    let state = createDemoMatchState(FIXED_NOW);
    const balls = [];

    for (let count = 0; count < 7; count += 1) {
      const result = advanceMatch(state, () => 0, FIXED_NOW);
      balls.push(result.ball);
      state = applyNext(state, result.next);
    }

    expect(balls.slice(0, 6).every((ball) => ball.overIndex === 0)).toBe(true);
    expect(balls.slice(0, 6).every((ball) => ball.isLegalDelivery)).toBe(true);
    expect(balls[6]!.overIndex).toBe(1);
    expect(balls[6]!.bowlerId).not.toBe(balls[0]!.bowlerId);
    expect(state.scoreboard.legalBalls).toBe(7);
    expect(state.currentOver).toBe(1);
    expect(state.legalBallsInOver).toBe(1);
  });

  it("does not advance legal balls for a wide", () => {
    const state = createDemoMatchState(FIXED_NOW);
    const result = advanceMatch(state, () => 0.89, FIXED_NOW);

    expect(result.ball.extraType).toBe("wide");
    expect(result.ball.isLegalDelivery).toBe(false);
    expect(result.ball.totalRuns).toBe(1);
    expect(result.next.scoreboard.legalBalls).toBe(0);
    expect(result.next.scoreboard.runs).toBe(1);
    expect(result.next.currentOver).toBe(0);
  });

  it("advances overs only on legal deliveries, not wides or no-balls", () => {
    const outcomes: number[][] = [
      [0],
      [0],
      [0.89],
      [0],
      [0],
      [0.915, 0.8],
      [0],
      [0],
      [0],
    ];
    let state = createDemoMatchState(FIXED_NOW);
    const balls = [];
    const rng = sequenceRng(outcomes.flat());

    for (let index = 0; index < outcomes.length; index += 1) {
      const result = advanceMatch(state, rng, FIXED_NOW);
      balls.push(result.ball);
      state = applyNext(state, result.next);
    }

    expect(balls.slice(0, 8).every((ball) => ball.overIndex === 0)).toBe(true);
    expect(balls[8]!.overIndex).toBe(1);
    expect(balls[8]!.deliveryInOver).toBe(1);

    expect(balls[2]!).toMatchObject({
      extraType: "wide",
      isLegalDelivery: false,
      extras: 1,
      totalRuns: 1,
    });
    expect(balls[5]!).toMatchObject({
      extraType: "no_ball",
      isLegalDelivery: false,
      extras: 1,
      batterRuns: 1,
      totalRuns: 2,
    });

    expect(balls.map((ball) => ball.deliveryInOver)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 1,
    ]);
    expect(state.scoreboard.legalBalls).toBe(7);
    expect(state.scoreboard.runs).toBe(3);
    expect(state.scoreboard.extras).toMatchObject({
      wides: 1,
      noBalls: 1,
      total: 2,
    });
    expect(state.currentOver).toBe(1);
    expect(state.legalBallsInOver).toBe(1);
    expect(state.scoreboard.bowlerId).not.toBe(balls[0]!.bowlerId);
  });

  it("records wickets and brings in the next batter", () => {
    const state = createDemoMatchState(FIXED_NOW);
    const result = advanceMatch(state, sequenceRng([0.99, 0.1]), FIXED_NOW);

    expect(result.ball.isWicket).toBe(true);
    expect(result.ball.wicketType).toBe("bowled");
    expect(result.ball.dismissedPlayerId).toBe(state.scoreboard.strikerId);
    expect(result.next.scoreboard.wickets).toBe(1);
    expect(result.next.scoreboard.strikerId).toBe(
      state.teams.home.players[2]!.id,
    );
    expect(
      result.next.scoreboard.batters.find(
        (batter) => batter.playerId === state.scoreboard.strikerId,
      )?.isOut,
    ).toBe(true);
  });

  it("generates fours, sixes, and boundary stats", () => {
    const state = createDemoMatchState(FIXED_NOW);
    const four = advanceMatch(state, () => 0.7, FIXED_NOW);
    expect(four.ball.batterRuns).toBe(4);
    expect(four.next.scoreboard.runs).toBe(4);

    const six = advanceMatch(state, () => 0.8, FIXED_NOW);
    expect(six.ball.batterRuns).toBe(6);
    expect(six.next.scoreboard.runs).toBe(6);
  });
});
