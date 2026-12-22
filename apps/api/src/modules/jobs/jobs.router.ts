import type { AuthService, JobService } from '@retake/domain';
import { Router } from 'express';
import type { AppConfig } from '../../config/env';
import { asyncHandler } from '../../lib/async-handler';
import { createRequireAuthMiddleware } from '../../middleware/auth';

export function createJobsRouter(deps: {
  authService: AuthService;
  jobService: JobService;
  config: AppConfig;
}): Router {
  const router = Router();
  const requireAuth = createRequireAuthMiddleware(deps.authService, deps.config);

  router.get(
    '/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      const jobId = req.params['id'] ?? '';
      const job = await deps.jobService.getJob({
        workspaceId: auth.workspaceId,
        jobId,
      });
      res.status(200).json({ job });
    })
  );

  return router;
}
