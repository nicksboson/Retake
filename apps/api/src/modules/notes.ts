import { Router } from 'express';
import { z } from 'zod';
import { addNote, listNotes, changeNote, type AuthService } from '@retake/domain';
import type { AppConfig } from '../config/env';
import { asyncHandler as handle } from '../lib/async-handler';
import { createRequireAuthMiddleware } from '../middleware/auth';
import { requireCsrfToken } from '../middleware/csrf';
export function notesRouter(auth: AuthService, config: AppConfig) {
  const r = Router(),
    guard = [createRequireAuthMiddleware(auth, config), requireCsrfToken];
  r.get(
    '/videos/:id/notes',
    ...guard,
    handle(async (req, res) => {
      res.json(
        await listNotes(req.auth!.workspaceId, req.params.id!, z.string().parse(req.query.runId)),
      );
    }),
  );
  r.post(
    '/videos/:id/notes',
    ...guard,
    handle(async (req, res) => {
      const a = req.auth!;
      const seed = z
        .object({ seed: z.literal(true), runId: z.string() })
        .strict()
        .safeParse(req.body);
      if (seed.success) {
        res.json(await listNotes(a.workspaceId, req.params.id!, seed.data.runId, true));
        return;
      }
      res.status(201).json(await addNote(a.workspaceId, a.userId, req.params.id!, req.body));
    }),
  );
  for (const method of ['patch', 'delete'] as const)
    r[method](
      '/notes/:id',
      ...guard,
      handle(async (req, res) => {
        res.json(
          await changeNote(req.auth!.workspaceId, req.params.id!, req.body, method === 'delete'),
        );
      }),
    );
  return r;
}
