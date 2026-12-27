import mongoose, { Schema, type HydratedDocument } from "mongoose";

export interface InningsSummaryRecord {
  matchId: string;
  generation: number;
  innings: number;
  battingTeamName: string;
  bowlingTeamName: string;
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
  overview: string;
  highlights: [string, string, string];
  provider: string;
  createdAt: Date;
}

export type InningsSummaryRecordDocument = HydratedDocument<InningsSummaryRecord>;

const inningsSummaryRecordSchema = new Schema<InningsSummaryRecord>(
  {
    matchId: { type: String, required: true },
    generation: { type: Number, required: true, min: 1 },
    innings: { type: Number, required: true, min: 1, max: 2 },
    battingTeamName: { type: String, required: true },
    bowlingTeamName: { type: String, required: true },
    runs: { type: Number, required: true, min: 0 },
    wickets: { type: Number, required: true, min: 0, max: 10 },
    overs: { type: String, required: true },
    runRate: { type: Number, required: true, min: 0 },
    overview: { type: String, required: true },
    highlights: {
      type: [String],
      required: true,
      validate: {
        validator: (items: string[]) => Array.isArray(items) && items.length === 3,
        message: "Innings summary must contain exactly 3 highlights",
      },
    },
    provider: { type: String, required: true },
    createdAt: { type: Date, required: true, default: Date.now },
  },
  { versionKey: false },
);

inningsSummaryRecordSchema.index(
  { matchId: 1, generation: 1, innings: 1 },
  { unique: true },
);

export const InningsSummaryModel = mongoose.model<InningsSummaryRecord>(
  "InningsSummary",
  inningsSummaryRecordSchema,
);
