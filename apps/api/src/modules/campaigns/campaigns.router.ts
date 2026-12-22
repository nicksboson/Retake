import {deleteCampaign,type StorageAdapter} from '@retake/domain';
import type {
  AnalysisRunService,
  AuthService,
  BriefService,
  CampaignService,
  RequirementService,
  VideoService,
} from '@retake/domain';
import { Router } from 'express';
import type { AppConfig } from '../../config/env';
import { asyncHandler } from '../../lib/async-handler';
import { createRequireAuthMiddleware } from '../../middleware/auth';
import { requireCsrfToken } from '../../middleware/csrf';
import { createIdempotencyMiddleware } from '../../middleware/idempotency';
import { createBriefUploadMiddleware } from '../../middleware/upload';
import type { ExtractionDispatcher } from '../../queues/extraction-dispatcher';
import { BriefsController } from '../briefs/briefs.controller';
import { VideosController } from '../videos/videos.controller';
import { CampaignsController } from './campaigns.controller';

export function createCampaignsRouter(deps: {
  storage: StorageAdapter;
  authService: AuthService;
  campaignService: CampaignService;
  briefService: BriefService;
  requirementService: RequirementService;
  videoService: VideoService;
  analysisRunService: AnalysisRunService;
  extractionDispatcher: ExtractionDispatcher;
  config: AppConfig;
}): Router {
  const router = Router();
  const requireAuth = createRequireAuthMiddleware(deps.authService, deps.config);
  const idempotency = createIdempotencyMiddleware();
  const uploadBrief = createBriefUploadMiddleware(deps.config);
  const campaignsController = new CampaignsController(deps.campaignService);
  const briefsController = new BriefsController(
    deps.briefService,
    deps.requirementService,
    deps.extractionDispatcher,
    deps.config
  );
  const videosController = new VideosController(
    deps.videoService,
    deps.analysisRunService,
    deps.extractionDispatcher,
    deps.config
  );

  router.post(
    '/',
    requireAuth,
    requireCsrfToken,
    idempotency,
    asyncHandler(campaignsController.create)
  );

  router.delete('/:id', requireAuth, requireCsrfToken, asyncHandler(async (req,res) => {
    const {workspaceId,userId}=req.auth!;
    await deleteCampaign(deps.storage,workspaceId,userId,req.params.id!);
    res.sendStatus(204);
  }));

  router.get('/', requireAuth, asyncHandler(campaignsController.list));
  router.get('/:id', requireAuth, asyncHandler(campaignsController.getById));

  router.post(
    '/:id/briefs',
    requireAuth,
    requireCsrfToken,
    uploadBrief,
    idempotency,
    asyncHandler(briefsController.saveForCampaign)
  );

  router.post(
    '/:id/videos/init',
    requireAuth,
    requireCsrfToken,
    idempotency,
    asyncHandler(videosController.initUpload)
  );
  router.get('/:id/videos', requireAuth, asyncHandler(videosController.listForCampaign));
  router.get('/:id/runs', requireAuth, asyncHandler(videosController.listRunsForCampaign));

  return router;
}
