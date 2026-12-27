import { z } from "zod";

export const createPredictionSchema = z
  .object({
    innings: z.coerce.number().int().min(1).max(100),
    over: z.coerce.number().int().min(0).max(1000),
    bucket: z.enum(["0-5", "6-10", "11+"]),
  })
  .strict();

export type CreatePredictionInput = z.infer<typeof createPredictionSchema>;

export const createPredictionInsightSchema = z
  .object({
    innings: z.coerce.number().int().min(1).max(100),
    over: z.coerce.number().int().min(0).max(1000),
  })
  .strict();

export type CreatePredictionInsightInput = z.infer<
  typeof createPredictionInsightSchema
>;
