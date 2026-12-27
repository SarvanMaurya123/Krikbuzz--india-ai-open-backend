import mongoose, { Schema, type HydratedDocument } from "mongoose";

export type MatchStatus = "scheduled" | "live" | "innings_break" | "completed";
export type MatchFormat = "T20" | "ODI" | "TEST" | "CUSTOM";
export type PlayerRole = "batter" | "bowler" | "all_rounder";

export interface Player {
  id: string;
  name: string;
  role: PlayerRole;
}

export interface Team {
  id: string;
  name: string;
  shortName: string;
  players: Player[];
}

export interface BatterScore {
  playerId: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  isOut: boolean;
  dismissalType?: string | null;
}

export interface BowlerScore {
  playerId: string;
  balls: number;
  runsConceded: number;
  wickets: number;
}

export interface ExtrasBreakdown {
  wides: number;
  noBalls: number;
  byes: number;
  legByes: number;
  penalty: number;
  total: number;
}

export interface Scoreboard {
  battingTeamId: string;
  bowlingTeamId: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  deliveriesInOver: number;
  extras: ExtrasBreakdown;
  strikerId: string;
  nonStrikerId: string;
  bowlerId: string;
  batters: BatterScore[];
  bowlers: BowlerScore[];
  target: number | null;
}

export interface InningsSummary {
  innings: number;
  battingTeamId: string;
  bowlingTeamId: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  completed: boolean;
}

export interface SimulatorState {
  enabled: boolean;
  generation: number;
  leaseOwner?: string | null;
  leaseExpiresAt?: Date | null;
}

export interface Match {
  _id: string;
  status: MatchStatus;
  format: MatchFormat;
  totalOvers: number;
  teams: {
    home: Team;
    away: Team;
  };
  currentInnings: number;
  currentOver: number;
  legalBallsInOver: number;
  nextSeq: number;
  predictionRevision: number;
  scoreboard: Scoreboard;
  innings: InningsSummary[];
  simulator: SimulatorState;
  createdAt: Date;
  updatedAt: Date;
}

export type MatchDocument = HydratedDocument<Match>;

const playerSchema = new Schema<Player>(
  {
    id: { type: String, required: true },
    name: { type: String, required: true },
    role: {
      type: String,
      enum: ["batter", "bowler", "all_rounder"],
      required: true,
    },
  },
  { _id: false },
);

const teamSchema = new Schema<Team>(
  {
    id: { type: String, required: true },
    name: { type: String, required: true },
    shortName: { type: String, required: true },
    players: { type: [playerSchema], default: [] },
  },
  { _id: false },
);

const batterScoreSchema = new Schema<BatterScore>(
  {
    playerId: { type: String, required: true },
    runs: { type: Number, default: 0 },
    balls: { type: Number, default: 0 },
    fours: { type: Number, default: 0 },
    sixes: { type: Number, default: 0 },
    isOut: { type: Boolean, default: false },
    dismissalType: { type: String, default: null },
  },
  { _id: false },
);

const bowlerScoreSchema = new Schema<BowlerScore>(
  {
    playerId: { type: String, required: true },
    balls: { type: Number, default: 0 },
    runsConceded: { type: Number, default: 0 },
    wickets: { type: Number, default: 0 },
  },
  { _id: false },
);

const extrasSchema = new Schema<ExtrasBreakdown>(
  {
    wides: { type: Number, default: 0 },
    noBalls: { type: Number, default: 0 },
    byes: { type: Number, default: 0 },
    legByes: { type: Number, default: 0 },
    penalty: { type: Number, default: 0 },
    total: { type: Number, default: 0 },
  },
  { _id: false },
);

const scoreboardSchema = new Schema<Scoreboard>(
  {
    battingTeamId: { type: String, required: true },
    bowlingTeamId: { type: String, required: true },
    runs: { type: Number, default: 0 },
    wickets: { type: Number, default: 0 },
    legalBalls: { type: Number, default: 0 },
    deliveriesInOver: { type: Number, default: 0 },
    extras: { type: extrasSchema, default: () => ({}) },
    strikerId: { type: String, required: true },
    nonStrikerId: { type: String, required: true },
    bowlerId: { type: String, required: true },
    batters: { type: [batterScoreSchema], default: [] },
    bowlers: { type: [bowlerScoreSchema], default: [] },
    target: { type: Number, default: null },
  },
  { _id: false },
);

const inningsSummarySchema = new Schema<InningsSummary>(
  {
    innings: { type: Number, required: true },
    battingTeamId: { type: String, required: true },
    bowlingTeamId: { type: String, required: true },
    runs: { type: Number, default: 0 },
    wickets: { type: Number, default: 0 },
    legalBalls: { type: Number, default: 0 },
    completed: { type: Boolean, default: false },
  },
  { _id: false },
);

const matchSchema = new Schema<Match>(
  {
    _id: { type: String, required: true },
    status: {
      type: String,
      enum: ["scheduled", "live", "innings_break", "completed"],
      default: "scheduled",
    },
    format: {
      type: String,
      enum: ["T20", "ODI", "TEST", "CUSTOM"],
      default: "T20",
    },
    totalOvers: { type: Number, required: true, min: 1 },
    teams: {
      home: { type: teamSchema, required: true },
      away: { type: teamSchema, required: true },
    },
    currentInnings: { type: Number, default: 1, min: 1 },
    currentOver: { type: Number, default: 0, min: 0 },
    legalBallsInOver: { type: Number, default: 0, min: 0, max: 5 },
    nextSeq: { type: Number, default: 1, min: 1 },
    predictionRevision: { type: Number, default: 0, min: 0 },
    scoreboard: { type: scoreboardSchema, required: true },
    innings: { type: [inningsSummarySchema], default: [] },
    simulator: {
      enabled: { type: Boolean, default: true },
      generation: { type: Number, default: 1, min: 1 },
      leaseOwner: { type: String, default: null },
      leaseExpiresAt: { type: Date, default: null },
    },
  },
  { timestamps: true, minimize: false },
);

matchSchema.index({ status: 1 });
matchSchema.index({ "simulator.enabled": 1 });

export const MatchModel = mongoose.model<Match>("Match", matchSchema);
