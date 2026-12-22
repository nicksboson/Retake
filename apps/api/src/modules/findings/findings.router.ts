import type { AssessmentService, AuthService } from '@retake/domain';
import { Router } from 'express';
import type { AppConfig } from '../../config/env';
import { asyncHandler } from '../../lib/async-handler';
import { createRequireAuthMiddleware } from '../../middleware/auth';
import { requireCsrfToken } from '../../middleware/csrf';
import { createIdempotencyMiddleware } from '../../middleware/idempotency';

export function createFindingsRouter(deps: {
  authService: AuthService;
  assessmentService: AssessmentService;
  config: AppConfig;
}): Router {
  const router = Router();
  const requireAuth = createRequireAuthMiddleware(deps.authService, deps.config);
  const idempotency = createIdempotencyMiddleware();

  router.patch(
    '/:id/override',
    requireAuth,
    requireCsrfToken,
    idempotency,
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      const findingId = req.params['id'] ?? '';
      const result = await deps.assessmentService.overrideFinding({
        workspaceId: auth.workspaceId,
        actorId: auth.userId,
        findingId,
        body: req.body,
      });
      res.status(200).json(result);
    })
  );

  return router;
}
