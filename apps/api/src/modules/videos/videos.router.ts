import { ProceedPartialRunInputSchema } from '@retake/contracts';
import {
  AppError,
  type AnalysisRunService,
  type AssessmentService,
  type AuthService,
  type EvidenceService,
  type VideoService,
} from '@retake/domain';
import { Router } from 'express';
import type { AppConfig } from '../../config/env';
import { asyncHandler } from '../../lib/async-handler';
import { createRequireAuthMiddleware } from '../../middleware/auth';
import { requireCsrfToken } from '../../middleware/csrf';
import { createIdempotencyMiddleware } from '../../middleware/idempotency';
import type { ExtractionDispatcher } from '../../queues/extraction-dispatcher';
import { VideosController } from './videos.controller';

export function createVideosRouter(deps: {
  authService: AuthService;
  videoService: VideoService;
  analysisRunService: AnalysisRunService;
  dispatcher: ExtractionDispatcher;
  config: AppConfig;
}): Router {
  const router = Router();
  const requireAuth = createRequireAuthMiddleware(deps.authService, deps.config);
  const idempotency = createIdempotencyMiddleware();
  const controller = new VideosController(
    deps.videoService,
    deps.analysisRunService,
    deps.dispatcher,
    deps.config
  );

  router.get('/:id', requireAuth, asyncHandler(controller.getById));
  router.post(
    '/:id/complete',
    requireAuth,
    requireCsrfToken,
    asyncHandler(controller.completeUpload)
  );
  router.get('/:id/playback', requireAuth, asyncHandler(controller.getPlaybackUrl));
  router.post(
    '/:id/runs',
    requireAuth,
    requireCsrfToken,
    idempotency,
    asyncHandler(controller.createRun)
  );

  return router;
}

export function createRunsRouter(deps: {
  authService: AuthService;
  analysisRunService: AnalysisRunService;
  evidenceService: EvidenceService;
  assessmentService: AssessmentService;
  dispatcher: ExtractionDispatcher;
  config: AppConfig;
}): Router {
  const router = Router();
  const requireAuth = createRequireAuthMiddleware(deps.authService, deps.config);
  const idempotency = createIdempotencyMiddleware();

  router.get(
    '/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      const runId = req.params['id'] ?? '';
      const status = await deps.analysisRunService.getRunStatus({
        workspaceId: auth.workspaceId,
        runId,
      });
      res.status(200).json(status);
    })
  );

  router.post(
    '/:id/retry',
    requireAuth,
    requireCsrfToken,
    idempotency,
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      const runId = req.params['id'] ?? '';
      if (!deps.dispatcher.enqueueAnalyzeVideo || !deps.dispatcher.enqueueTranscribeAudio) {
        throw AppError.unprocessable(
          'PROVIDER_NOT_CONFIGURED',
          'Background analysis queues are disabled.'
        );
      }

      const status = await deps.analysisRunService.retryFailedSteps({
        workspaceId: auth.workspaceId,
        actorId: auth.userId,
        runId,
        stage4Dispatch: {
          enqueueAnalyzeVideo: (job) => deps.dispatcher.enqueueAnalyzeVideo!(job),
          enqueueTranscribeAudio: (job) => deps.dispatcher.enqueueTranscribeAudio!(job),
          geminiModelId: deps.config.geminiModelId,
          whisperModelId: deps.config.whisperModelId,
        },
      });
      res.status(202).json(status);
    })
  );

  router.post(
    '/:id/cancel',
    requireAuth,
    requireCsrfToken,
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      const runId = req.params['id'] ?? '';
      const status = await deps.analysisRunService.cancelRun({
        workspaceId: auth.workspaceId,
        actorId: auth.userId,
        runId,
      });
      res.status(200).json(status);
    })
  );

  router.post(
    '/:id/proceed',
    requireAuth,
    requireCsrfToken,
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      const runId = req.params['id'] ?? '';
      ProceedPartialRunInputSchema.parse(req.body ?? {});
      const status = await deps.analysisRunService.proceedWithPartialEvidence({
        workspaceId: auth.workspaceId,
        actorId: auth.userId,
        runId,
      });
      if (deps.dispatcher.enqueueAssessRequirements && status.run.state === 'ready') {
        const queued = await deps.assessmentService
          .dispatchAssessmentIfReady({
            workspaceId: auth.workspaceId,
            actorId: auth.userId,
            runId,
            enqueueAssessRequirements: deps.dispatcher.enqueueAssessRequirements,
            groqModelId: deps.config.groqModelId,
          })
          .catch(() => null);
        if (queued) {
          res.status(200).json(queued);
          return;
        }
      }
      res.status(200).json(status);
    })
  );

  router.get(
    '/:id/findings',
    requireAuth,
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      const runId = req.params['id'] ?? '';
      const findings = await deps.assessmentService.getRunFindings({
        workspaceId: auth.workspaceId,
        runId,
      });
      res.status(200).json(findings);
    })
  );

  router.get(
    '/:id/review',
    requireAuth,
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      const runId = req.params['id'] ?? '';
      const review = await deps.assessmentService.getRunReview({
        workspaceId: auth.workspaceId,
        runId,
      });
      res.status(200).json(review);
    })
  );

  router.post(
    '/:id/assess',
    requireAuth,
    requireCsrfToken,
    idempotency,
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      const runId = req.params['id'] ?? '';
      if (!deps.dispatcher.enqueueAssessRequirements) {
        throw AppError.unprocessable(
          'PROVIDER_NOT_CONFIGURED',
          'Background requirement assessment queue is disabled (EXTRACTION_QUEUE_MODE=inline).'
        );
      }
      const result = await deps.assessmentService.dispatchAssessmentIfReady({
        workspaceId: auth.workspaceId,
        actorId: auth.userId,
        runId,
        enqueueAssessRequirements: (job) => deps.dispatcher.enqueueAssessRequirements!(job),
        groqModelId: deps.config.groqModelId,
        forceRetry: true,
      });
      const fallbackStatus =
        result ??
        (await deps.analysisRunService.getRunStatus({
          workspaceId: auth.workspaceId,
          runId,
        }));
      res.status(202).json(fallbackStatus);
    })
  );

  router.get(
    '/:id/evidence',
    requireAuth,
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      const runId = req.params['id'] ?? '';
      const evidence = await deps.evidenceService.getRunEvidence({
        workspaceId: auth.workspaceId,
        runId,
        rawQuery: req.query,
        toleranceMs: deps.config.speechAlignmentToleranceMs,
      });
      res.status(200).json(evidence);
    })
  );

  router.post(
    '/:id/conflicts/:conflictId/resolve',
    requireAuth,
    requireCsrfToken,
    idempotency,
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      const runId = req.params['id'] ?? '';
      const conflictId = req.params['conflictId'] ?? '';
      const result = await deps.evidenceService.resolveSpeechConflict({
        workspaceId: auth.workspaceId,
        actorId: auth.userId,
        runId,
        conflictId,
        body: req.body,
      });
      res.status(200).json(result);
    })
  );

  return router;
}
