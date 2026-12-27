import { z } from "zod";

export const chatMessageSchema = z
  .object({
    text: z
      .string()
      .transform((value) => value.replace(/\s+/g, " ").trim())
      .pipe(z.string().min(1).max(500)),
  })
  .strict();

export type ChatMessageInput = z.infer<typeof chatMessageSchema>;
