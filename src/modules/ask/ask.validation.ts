import { z } from "zod";

export const askQuestionSchema = z
  .object({
    question: z
      .string()
      .transform((value) => value.replace(/\s+/g, " ").trim())
      .pipe(z.string().min(1).max(500)),
  })
  .strict();

export type AskQuestionInput = z.infer<typeof askQuestionSchema>;
