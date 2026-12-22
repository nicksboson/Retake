import type { AuthService, BillingService, StorageAdapter } from '@retake/domain';
import { Router } from 'express';
import type { AppConfig } from '../../config/env';
import { asyncHandler } from '../../lib/async-handler';
import { createRequireAuthMiddleware } from '../../middleware/auth';
import { requireCsrfToken } from '../../middleware/csrf';
import { createIdempotencyMiddleware } from '../../middleware/idempotency';
import { ensureSampleClipInStorage } from './sample-media';

export function createBillingRouter(deps: {
  authService: AuthService;
  billingService: BillingService;
  storage: StorageAdapter;
  config: AppConfig;
}): Router {
  const router = Router();
  const requireAuth = createRequireAuthMiddleware(deps.authService, deps.config);
  const idempotency = createIdempotencyMiddleware();

  router.get(
    '/status',
    requireAuth,
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      const status = await deps.billingService.getWorkspaceBillingStatus(auth.workspaceId);
      res.status(200).json(status);
    })
  );

  router.post(
    '/sample',
    requireAuth,
    requireCsrfToken,
    idempotency,
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      const sample = await deps.billingService.launchFreeSampleDemo({
        workspaceId: auth.workspaceId,
        actorId: auth.userId,
      });
      await ensureSampleClipInStorage(deps.storage, sample.videoId, auth.workspaceId);
      res.status(sample.alreadyCreated ? 200 : 201).json(sample);
    })
  );

  router.post(
    '/razorpay/order',
    requireAuth,
    requireCsrfToken,
    idempotency,
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      const order = await deps.billingService.createProCheckoutOrder({
        workspaceId: auth.workspaceId,
        userId: auth.userId,
        displayName: auth.displayName,
        email: auth.email ?? null,
      });
      res.status(201).json(order);
    })
  );

  router.post(
    '/razorpay/verify',
    requireAuth,
    requireCsrfToken,
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      const verified = await deps.billingService.verifyPaymentAndUpgrade({
        workspaceId: auth.workspaceId,
        actorId: auth.userId,
        body: req.body,
      });
      res.status(200).json(verified);
    })
  );

  return router;
}
