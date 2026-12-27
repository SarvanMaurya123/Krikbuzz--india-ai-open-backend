import { describe, expect, it } from "vitest";
import { buildDemoTeams } from "../modules/simulator/demo-match.js";
import {
  applyDelivery,
  bucketForRuns,
  calculateRunRate,
  createScoreboard,
  formatOvers,
  pickNextBowler,
  scorePrediction,
  type ScoringDelivery,
} from "../modules/scoring/scoring.js";

const teams = buildDemoTeams();
const initial = createScoreboard(teams.home, teams.away);

function delivery(overrides: Partial<ScoringDelivery> = {}): ScoringDelivery {
  return {
    batterId: initial.strikerId,
    nonStrikerId: initial.nonStrikerId,
    bowlerId: initial.bowlerId,
    batterRuns: 0,
    extras: 0,
    totalRuns: 0,
    extraType: null,
    isLegalDelivery: true,
    isWicket: false,
    wicketType: null,
    dismissedPlayerId: null,
    ...overrides,
  };
}

describe("cricket scoring engine", () => {
  it("adds batter runs and legal ball for a boundary", () => {
    const next = applyDelivery(
      initial,
      delivery({ batterRuns: 4, totalRuns: 4 }),
    );

    expect(next.runs).toBe(4);
    expect(next.legalBalls).toBe(1);
    expect(next.wickets).toBe(0);
    expect(next.strikerId).toBe(initial.strikerId);
    expect(next.nonStrikerId).toBe(initial.nonStrikerId);
    expect(next.batters.find((b) => b.playerId === initial.strikerId)).toMatchObject({
      runs: 4,
      balls: 1,
      fours: 1,
      sixes: 0,
    });
    expect(next.bowlers.find((b) => b.playerId === initial.bowlerId)).toMatchObject({
      balls: 1,
      runsConceded: 4,
      wickets: 0,
    });
  });

  it("swaps strike after an odd number of runs", () => {
    const next = applyDelivery(initial, delivery({ batterRuns: 1, totalRuns: 1 }));

    expect(next.runs).toBe(1);
    expect(next.strikerId).toBe(initial.nonStrikerId);
    expect(next.nonStrikerId).toBe(initial.strikerId);
  });

  it("does not advance legal balls for a wide and charges the bowler", () => {
    const next = applyDelivery(
      initial,
      delivery({ extras: 1, totalRuns: 1, extraType: "wide", isLegalDelivery: false }),
    );

    expect(next.runs).toBe(1);
    expect(next.legalBalls).toBe(0);
    expect(next.extras.wides).toBe(1);
    expect(next.extras.total).toBe(1);
    expect(next.deliveriesInOver).toBe(1);
    expect(next.strikerId).toBe(initial.strikerId);
    expect(next.batters.find((b) => b.playerId === initial.strikerId)?.balls).toBe(0);
    expect(next.bowlers.find((b) => b.playerId === initial.bowlerId)).toMatchObject({
      balls: 0,
      runsConceded: 1,
    });
  });

  it("counts no-ball extras and batter runs without a legal ball", () => {
    const next = applyDelivery(
      initial,
      delivery({
        batterRuns: 2,
        extras: 1,
        totalRuns: 3,
        extraType: "no_ball",
        isLegalDelivery: false,
      }),
    );

    expect(next.runs).toBe(3);
    expect(next.legalBalls).toBe(0);
    expect(next.extras.noBalls).toBe(1);
    expect(next.batters.find((b) => b.playerId === initial.strikerId)).toMatchObject({
      runs: 2,
      balls: 1,
    });
    expect(next.bowlers.find((b) => b.playerId === initial.bowlerId)).toMatchObject({
      balls: 0,
      runsConceded: 3,
    });
  });

  it("treats byes and leg-byes as legal and rotates strike on odd runs", () => {
    const bye = applyDelivery(
      initial,
      delivery({ extras: 1, totalRuns: 1, extraType: "bye" }),
    );
    expect(bye.runs).toBe(1);
    expect(bye.legalBalls).toBe(1);
    expect(bye.extras.byes).toBe(1);
    expect(bye.strikerId).toBe(initial.nonStrikerId);
    expect(bye.bowlers.find((b) => b.playerId === initial.bowlerId)?.runsConceded).toBe(0);

    const legBye = applyDelivery(
      initial,
      delivery({ extras: 1, totalRuns: 1, extraType: "leg_bye" }),
    );
    expect(legBye.legalBalls).toBe(1);
    expect(legBye.extras.legByes).toBe(1);
    expect(legBye.runs).toBe(1);
  });

  it("records a wicket against the bowler and brings in the next batter", () => {
    const nextBatterId = teams.home.players[2]!.id;
    const next = applyDelivery(
      initial,
      delivery({
        isWicket: true,
        wicketType: "bowled",
        dismissedPlayerId: initial.strikerId,
      }),
      { nextBatterId },
    );

    expect(next.wickets).toBe(1);
    expect(next.legalBalls).toBe(1);
    expect(next.strikerId).toBe(nextBatterId);
    expect(next.nonStrikerId).toBe(initial.nonStrikerId);
    expect(next.batters.find((b) => b.playerId === initial.strikerId)).toMatchObject({
      isOut: true,
      dismissalType: "bowled",
    });
    expect(next.batters.find((b) => b.playerId === nextBatterId)).toBeDefined();
    expect(next.bowlers.find((b) => b.playerId === initial.bowlerId)?.wickets).toBe(1);
  });

  it("does not credit run-outs to the bowler", () => {
    const next = applyDelivery(
      initial,
      delivery({
        isWicket: true,
        wicketType: "run_out",
        dismissedPlayerId: initial.strikerId,
      }),
      { nextBatterId: teams.home.players[2]!.id },
    );

    expect(next.wickets).toBe(1);
    expect(next.bowlers.find((b) => b.playerId === initial.bowlerId)?.wickets).toBe(0);
  });

  it("ends the over after six legal balls, swaps strike and changes bowler", () => {
    const nextBowlerId = pickNextBowler(teams.away, 1, initial.bowlerId);
    let scoreboard = initial;

    for (let ball = 0; ball < 6; ball += 1) {
      const isLastBall = ball === 5;
      scoreboard = applyDelivery(
        scoreboard,
        delivery({
          batterId: scoreboard.strikerId,
          nonStrikerId: scoreboard.nonStrikerId,
          bowlerId: scoreboard.bowlerId,
        }),
        isLastBall ? { nextBowlerId } : {},
      );
    }

    expect(scoreboard.legalBalls).toBe(6);
    expect(scoreboard.deliveriesInOver).toBe(0);
    expect(scoreboard.strikerId).toBe(initial.nonStrikerId);
    expect(scoreboard.nonStrikerId).toBe(initial.strikerId);
    expect(scoreboard.bowlerId).toBe(nextBowlerId);
    expect(scoreboard.bowlers.some((b) => b.playerId === nextBowlerId)).toBe(true);
  });

  it("formats overs, run rate, and zero-ball behavior", () => {
    expect(formatOvers(0)).toBe("0.0");
    expect(formatOvers(6)).toBe("1.0");
    expect(formatOvers(7)).toBe("1.1");
    expect(calculateRunRate(12, 6)).toBe(12);
    expect(calculateRunRate(7, 12)).toBe(3.5);
    expect(calculateRunRate(5, 0)).toBe(0);
  });
});

describe("prediction bucket scoring", () => {
  it("maps runs into ordered buckets", () => {
    expect(bucketForRuns(0)).toBe("0-5");
    expect(bucketForRuns(5)).toBe("0-5");
    expect(bucketForRuns(6)).toBe("6-10");
    expect(bucketForRuns(10)).toBe("6-10");
    expect(bucketForRuns(11)).toBe("11+");
  });

  it("awards exact, adjacent, and non-adjacent points", () => {
    expect(scorePrediction("0-5", 4)).toBe(10);
    expect(scorePrediction("6-10", 7)).toBe(10);
    expect(scorePrediction("11+", 12)).toBe(10);
    expect(scorePrediction("6-10", 4)).toBe(3);
    expect(scorePrediction("11+", 7)).toBe(3);
    expect(scorePrediction("0-5", 7)).toBe(3);
    expect(scorePrediction("11+", 4)).toBe(0);
    expect(scorePrediction("0-5", 12)).toBe(0);
  });
});
