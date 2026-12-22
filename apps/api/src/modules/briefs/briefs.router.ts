import type { AuthService, BriefService, RequirementService } from '@retake/domain';
import { Router } from 'express';
import type { AppConfig } from '../../config/env';
import { asyncHandler } from '../../lib/async-handler';
import { createRequireAuthMiddleware } from '../../middleware/auth';
import { requireCsrfToken } from '../../middleware/csrf';
import { createIdempotencyMiddleware } from '../../middleware/idempotency';
import { createBriefUploadMiddleware } from '../../middleware/upload';
import type { ExtractionDispatcher } from '../../queues/extraction-dispatcher';
import { BriefsController } from './briefs.controller';

export function createBriefsRouter(deps: {
  authService: AuthService;
  briefService: BriefService;
  requirementService: RequirementService;
  extractionDispatcher: ExtractionDispatcher;
  config: AppConfig;
}): Router {
  const router = Router();
  const requireAuth = createRequireAuthMiddleware(deps.authService, deps.config);
  const idempotency = createIdempotencyMiddleware();
  const uploadBrief = createBriefUploadMiddleware(deps.config);
  const controller = new BriefsController(
    deps.briefService,
    deps.requirementService,
    deps.extractionDispatcher,
    deps.config
  );

  router.post(
    '/extract',
    requireAuth,
    requireCsrfToken,
    uploadBrief,
    asyncHandler(controller.extractPreview)
  );

  router.delete(
    '/staged/:stagedUploadId',
    requireAuth,
    requireCsrfToken,
    asyncHandler(controller.discardStaged)
  );

  router.get('/:id', requireAuth, asyncHandler(controller.getById));

  router.post(
    '/:id/extractions',
    requireAuth,
    requireCsrfToken,
    idempotency,
    asyncHandler(controller.enqueueExtraction)
  );

  router.get('/:id/requirements', requireAuth, asyncHandler(controller.getRequirements));

  router.patch(
    '/:id/requirements',
    requireAuth,
    requireCsrfToken,
    asyncHandler(controller.patchRequirements)
  );

  router.post(
    '/:id/confirm',
    requireAuth,
    requireCsrfToken,
    idempotency,
    asyncHandler(controller.confirmRequirements)
  );

  return router;
}
