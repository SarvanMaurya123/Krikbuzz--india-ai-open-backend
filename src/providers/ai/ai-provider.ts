export interface ModerationResult {
  status: "approved" | "blocked";
  provider: string;
  reasonCode?: string;
}

export interface ModerationProvider {
  moderateText(input: string): Promise<ModerationResult>;
}

export class ModerationUnavailableError extends Error {
  constructor(message = "Moderation provider unavailable") {
    super(message);
    this.name = "ModerationUnavailableError";
  }
}

export interface BallCommentaryInput {
  matchId: string;
  seq: number;
  innings: number;
  over: number;
  totalRuns: number;
  isWicket: boolean;
  text?: string;
  deliveryInOver?: number;
  batterId?: string;
  nonStrikerId?: string;
  bowlerId?: string;
  batterName?: string;
  bowlerName?: string;
  batterRuns?: number;
  extras?: number;
  extraType?: string | null;
  isLegalDelivery?: boolean;
  wicketType?: string | null;
  dismissedPlayerName?: string | null;
}

export class CommentaryGenerationError extends Error {
  constructor(
    message: string,
    public readonly retryable = true,
    public readonly errorCode = "COMMENTARY_PROVIDER_UNAVAILABLE",
  ) {
    super(message);
    this.name = "CommentaryGenerationError";
  }
}

export interface CommentaryProvider {
  readonly name?: string;
  generateBallCommentary(input: BallCommentaryInput): Promise<string>;
}

export interface VerifiedMatchContext {
  intent: string;
  facts: Record<string, string | number | boolean | null>;
  question: string;
}

export interface MatchAnswerProvider {
  readonly name?: string;
  phraseVerifiedAnswer(input: VerifiedMatchContext): Promise<string>;
}

export type PredictionBucket = "0-5" | "6-10" | "11+";

export interface MatchPredictionContext {
  matchId: string;
  innings: number;
  over: number;
  facts: Record<string, string | number | boolean | null>;
}

export interface MatchPredictionResult {
  bucket: PredictionBucket;
  confidence: number;
  reasoning: string;
}

export interface MatchPredictionProvider {
  readonly name?: string;
  predict(input: MatchPredictionContext): Promise<MatchPredictionResult>;
}
