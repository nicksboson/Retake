import { verifyWebhook } from '@clerk/express/webhooks';
import {
  UserModel,
  WebhookEventLogModel,
  type AuthService,
  type BillingService,
} from '@retake/domain';
import express, { Router } from 'express';
import type { AppConfig } from '../../config/env';
import { asyncHandler } from '../../lib/async-handler';

export function createWebhooksRouter(deps: {
  authService: AuthService;
  billingService: BillingService;
  config: AppConfig;
}): Router {
  const router = Router();

  router.post(
    '/clerk',
    express.raw({ type: 'application/json' }),
    async (req, res) => {
      if (!deps.config.clerkWebhookSigningSecret) {
        res.status(422).json({ error: { code: 'PROVIDER_NOT_CONFIGURED', message: 'Clerk webhook signing secret missing.' } });
        return;
      }

      let evt;
      try {
        evt = await verifyWebhook(req, {
          signingSecret: deps.config.clerkWebhookSigningSecret,
        });
      } catch {
        res.status(400).json({ error: { code: 'WEBHOOK_INVALID_SIGNATURE', message: 'Webhook verification failed.' } });
        return;
      }

      const svixId = req.header('svix-id')?.trim();
      if (svixId) {
        try {
          await WebhookEventLogModel.create({
            _id: `clerk_${svixId}`,
            provider: 'clerk',
            eventType: evt.type,
            workspaceId: null,
            processedAt: new Date(),
          });
        } catch (err) {
          if ((err as { code?: number })?.code === 11000) {
            res.status(200).json({ received: true, duplicate: true });
            return;
          }
          throw err;
        }
      }

      if (evt.type === 'user.created' || evt.type === 'user.updated') {
        const data = evt.data;
        const primaryEmail = data.email_addresses?.[0]?.email_address ?? null;
        const fullName = [data.first_name, data.last_name]
          .filter((s): s is string => Boolean(s && s.trim()))
          .join(' ')
          .trim();
        await deps.authService.authenticateClerkIdentity({
          identitySubject: data.id,
          displayName: fullName || data.username || primaryEmail || 'Workspace Reviewer',
          email: primaryEmail,
          sessionId: `webhook_${data.id}`,
          freeAnalysisLimit: deps.config.freeAnalysisLimit,
        });
      } else if (evt.type === 'user.deleted' && evt.data.id) {
        await UserModel.updateOne(
          { identitySubject: evt.data.id },
          { $set: { displayName: 'Deleted user', email: null } }
        );
      }

      res.status(200).json({ received: true });
    }
  );

  router.post(
    '/razorpay',
    express.raw({ type: 'application/json' }),
    asyncHandler(async (req, res) => {
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body.toString('utf8')
        : typeof req.body === 'string'
          ? req.body
          : JSON.stringify(req.body ?? {});

      const result = await deps.billingService.handleRazorpayWebhook({
        rawBody,
        signature: req.header('x-razorpay-signature') ?? undefined,
        eventIdHeader: req.header('x-razorpay-event-id') ?? undefined,
      });

      res.status(200).json(result);
    })
  );

  return router;
}
