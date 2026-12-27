import type { ExtraType } from "../../models/ball.model.js";
import type {
  BatterScore,
  BowlerScore,
  Player,
  Scoreboard,
  Team,
} from "../../models/match.model.js";

export type PredictionBucket = "0-5" | "6-10" | "11+";

export const PREDICTION_BUCKETS: readonly PredictionBucket[] = [
  "0-5",
  "6-10",
  "11+",
];

export interface ScoringDelivery {
  batterId: string;
  nonStrikerId: string;
  bowlerId: string;
  batterRuns: number;
  extras: number;
  totalRuns: number;
  extraType?: ExtraType | null;
  isLegalDelivery: boolean;
  isWicket: boolean;
  wicketType?: string | null;
  dismissedPlayerId?: string | null;
}

export interface ApplyDeliveryContext {
  nextBatterId?: string;
  nextBowlerId?: string;
}

const NON_BOWLER_WICKETS = new Set(["run_out", "retired_hurt", "obstructing"]);

function createBatterScore(playerId: string): BatterScore {
  return {
    playerId,
    runs: 0,
    balls: 0,
    fours: 0,
    sixes: 0,
    isOut: false,
    dismissalType: null,
  };
}

function createBowlerScore(playerId: string): BowlerScore {
  return {
    playerId,
    balls: 0,
    runsConceded: 0,
    wickets: 0,
  };
}

export function getBowlingOptions(team: Team): Player[] {
  const bowlers = team.players.filter(
    (player) => player.role === "bowler" || player.role === "all_rounder",
  );
  return bowlers.length > 0 ? bowlers : team.players;
}

export function pickOpeningBowler(team: Team): Player {
  const [bowler] = getBowlingOptions(team);
  if (!bowler) {
    throw new Error(`Team ${team.id} has no players available to bowl`);
  }
  return bowler;
}

export function pickNextBowler(
  team: Team,
  overIndex: number,
  currentBowlerId: string,
): string {
  const options = getBowlingOptions(team);
  if (options.length === 0) {
    throw new Error(`Team ${team.id} has no players available to bowl`);
  }
  let index = overIndex % options.length;
  if (options[index]?.id === currentBowlerId && options.length > 1) {
    index = (index + 1) % options.length;
  }
  return options[index]!.id;
}

export function createScoreboard(battingTeam: Team, bowlingTeam: Team): Scoreboard {
  const [striker, nonStriker] = battingTeam.players;
  if (!striker || !nonStriker) {
    throw new Error(`Team ${battingTeam.id} needs at least two batters`);
  }
  const bowler = pickOpeningBowler(bowlingTeam);

  return {
    battingTeamId: battingTeam.id,
    bowlingTeamId: bowlingTeam.id,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    deliveriesInOver: 0,
    extras: {
      wides: 0,
      noBalls: 0,
      byes: 0,
      legByes: 0,
      penalty: 0,
      total: 0,
    },
    strikerId: striker.id,
    nonStrikerId: nonStriker.id,
    bowlerId: bowler.id,
    batters: [createBatterScore(striker.id), createBatterScore(nonStriker.id)],
    bowlers: [createBowlerScore(bowler.id)],
    target: null,
  };
}

export function applyDelivery(
  current: Scoreboard,
  delivery: ScoringDelivery,
  context: ApplyDeliveryContext = {},
): Scoreboard {
  const extras = { ...current.extras };
  const batters = current.batters.map((batter) => ({ ...batter }));
  const bowlers = current.bowlers.map((bowler) => ({ ...bowler }));

  const ensureBatter = (playerId: string): BatterScore => {
    let batter = batters.find((entry) => entry.playerId === playerId);
    if (!batter) {
      batter = createBatterScore(playerId);
      batters.push(batter);
    }
    return batter;
  };

  const ensureBowler = (playerId: string): BowlerScore => {
    let bowler = bowlers.find((entry) => entry.playerId === playerId);
    if (!bowler) {
      bowler = createBowlerScore(playerId);
      bowlers.push(bowler);
    }
    return bowler;
  };

  const strikerStats = ensureBatter(delivery.batterId);
  if (delivery.extraType !== "wide") {
    strikerStats.balls += 1;
  }
  strikerStats.runs += delivery.batterRuns;
  if (delivery.batterRuns === 4) {
    strikerStats.fours += 1;
  }
  if (delivery.batterRuns === 6) {
    strikerStats.sixes += 1;
  }

  const dismissedPlayerId = delivery.isWicket
    ? (delivery.dismissedPlayerId ?? delivery.batterId)
    : null;
  if (delivery.isWicket && dismissedPlayerId) {
    const dismissed = ensureBatter(dismissedPlayerId);
    dismissed.isOut = true;
    dismissed.dismissalType = delivery.wicketType ?? "out";
  }

  switch (delivery.extraType) {
    case "wide":
      extras.wides += delivery.extras;
      break;
    case "no_ball":
      extras.noBalls += delivery.extras;
      break;
    case "bye":
      extras.byes += delivery.extras;
      break;
    case "leg_bye":
      extras.legByes += delivery.extras;
      break;
    case "penalty":
      extras.penalty += delivery.extras;
      break;
    default:
      break;
  }
  extras.total =
    extras.wides +
    extras.noBalls +
    extras.byes +
    extras.legByes +
    extras.penalty;

  const runs = current.runs + delivery.batterRuns + delivery.extras;
  const legalBalls = current.legalBalls + (delivery.isLegalDelivery ? 1 : 0);
  const wickets = current.wickets + (delivery.isWicket ? 1 : 0);

  const bowlerStats = ensureBowler(delivery.bowlerId);
  if (delivery.isLegalDelivery) {
    bowlerStats.balls += 1;
  }
  const concededExtras =
    delivery.extraType === "wide" || delivery.extraType === "no_ball"
      ? delivery.extras
      : 0;
  bowlerStats.runsConceded += delivery.batterRuns + concededExtras;
  if (
    delivery.isWicket &&
    !NON_BOWLER_WICKETS.has(delivery.wicketType ?? "")
  ) {
    bowlerStats.wickets += 1;
  }

  const overCompleted = delivery.isLegalDelivery && legalBalls % 6 === 0;
  const deliveriesInOver = overCompleted
    ? 0
    : current.deliveriesInOver + 1;

  let strikerId = current.strikerId;
  let nonStrikerId = current.nonStrikerId;

  if (delivery.isWicket && dismissedPlayerId) {
    if (context.nextBatterId) {
      ensureBatter(context.nextBatterId);
      if (dismissedPlayerId === nonStrikerId) {
        nonStrikerId = context.nextBatterId;
      } else {
        strikerId = context.nextBatterId;
      }
    }
  } else {
    const runsRan =
      delivery.batterRuns +
      (delivery.extraType === "bye" || delivery.extraType === "leg_bye"
        ? delivery.extras
        : 0);
    if (runsRan % 2 === 1) {
      const previousStriker = strikerId;
      strikerId = nonStrikerId;
      nonStrikerId = previousStriker;
    }
  }

  let bowlerId = current.bowlerId;
  if (overCompleted) {
    const previousStriker = strikerId;
    strikerId = nonStrikerId;
    nonStrikerId = previousStriker;

    if (context.nextBowlerId) {
      bowlerId = context.nextBowlerId;
      ensureBowler(bowlerId);
    }
  }

  return {
    ...current,
    runs,
    wickets,
    legalBalls,
    deliveriesInOver,
    extras,
    strikerId,
    nonStrikerId,
    bowlerId,
    batters,
    bowlers,
  };
}

export function formatOvers(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function calculateRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  const rate = runs / (legalBalls / 6);
  return Number(rate.toFixed(2));
}

export function bucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return "0-5";
  if (runs <= 10) return "6-10";
  return "11+";
}

export function scorePrediction(
  predictedBucket: PredictionBucket,
  actualRuns: number,
): 0 | 3 | 10 {
  const actualBucket = bucketForRuns(actualRuns);
  if (predictedBucket === actualBucket) return 10;
  const predictedIndex = PREDICTION_BUCKETS.indexOf(predictedBucket);
  const actualIndex = PREDICTION_BUCKETS.indexOf(actualBucket);
  return Math.abs(predictedIndex - actualIndex) === 1 ? 3 : 0;
}
