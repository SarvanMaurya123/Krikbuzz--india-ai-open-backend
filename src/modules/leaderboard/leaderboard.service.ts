import { UserMatchScoreModel } from "../../models/leaderboard.model.js";
import { MatchModel } from "../../models/match.model.js";
import { UserModel } from "../../models/user.model.js";
import { AppError } from "../../shared/errors/app-error.js";

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  totalPoints: number;
  correctPredictions: number;
  adjacentPredictions: number;
  predictionCount: number;
  updatedAt: Date;
}

export async function getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
  const matchExists = await MatchModel.exists({ _id: matchId });
  if (!matchExists) {
    throw new AppError(404, "MATCH_NOT_FOUND", "Match not found");
  }

  const scores = await UserMatchScoreModel.find({ matchId }).lean();
  if (scores.length === 0) return [];

  const sorted = [...scores].sort((left, right) => {
    const pointsDiff = (right.totalPoints ?? 0) - (left.totalPoints ?? 0);
    if (pointsDiff !== 0) return pointsDiff;
    const correctDiff =
      (right.correctPredictions ?? 0) - (left.correctPredictions ?? 0);
    if (correctDiff !== 0) return correctDiff;
    const leftId = String(left.userId);
    const rightId = String(right.userId);
    if (leftId === rightId) return 0;
    return leftId < rightId ? -1 : 1;
  });

  const userIds = sorted.map((score) => score.userId);
  const users = await UserModel.find({ _id: { $in: userIds } })
    .select("name")
    .lean();
  const names = new Map(
    users.map((user) => [
      String((user as { _id?: unknown })._id),
      user.name,
    ]),
  );

  return sorted.map((score, index) => ({
    rank: index + 1,
    userId: String(score.userId),
    name: names.get(String(score.userId)) ?? "Cricket Fan",
    totalPoints: score.totalPoints ?? 0,
    correctPredictions: score.correctPredictions ?? 0,
    adjacentPredictions: score.adjacentPredictions ?? 0,
    predictionCount: score.predictionCount ?? 0,
    updatedAt: score.updatedAt,
  }));
}
