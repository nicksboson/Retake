import { z } from 'zod';
export const noteFields = z.object({
  body: z.string().trim().min(1).max(3000),
  startMs: z.number().int().nonnegative().nullable(),
  endMs: z.number().int().nonnegative().nullable(),
  visibility: z.enum(['internal', 'creator_facing']).default('internal'),
  selectedForDraft: z.boolean().default(false),
  resolved: z.boolean().default(false),
});
export const createNote = noteFields
  .extend({
    runId: z.string().min(1),
    findingId: z.string().nullable().default(null),
    clientId: z.string().uuid(),
  })
  .strict();
export const editNote = noteFields
  .partial()
  .extend({ expectedRevision: z.number().int().positive() })
  .strict();
export type Note = {
  id: string;
  runId: string | null;
  videoId: string;
  videoVersion: number;
  authorId: string;
  findingId: string | null;
  source: 'ai' | 'manual';
  revision: number;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  originalBody: string | null;
  blocked: boolean;
} & Omit<z.infer<typeof noteFields>, 'resolved'>;
