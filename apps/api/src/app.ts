import { clerkMiddleware, createClerkClient } from '@clerk/express';
import {draftsRouter} from './modules/drafts';
import {notesRouter} from './modules/notes';
import fs from 'node:fs';
import path from 'node:path';
import {
  AnalysisRunService,
  AppError,
  AssessmentService,
  AuthService,
  BillingService,
  BriefService,
  CampaignService,
  createStorageAdapter,
  EvidenceService,
  JobService,
  RequirementService,
  UserModel,
  VideoService,
  type RazorpayOrderGateway,
  type StorageAdapter,
} from '@retake/domain';
import Razorpay from 'razorpay';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express, type RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import type { AppConfig } from './config/env';
import { createLogger } from './config/logger';
import { createErrorHandler } from './middleware/error-handler';
import { requestIdMiddleware } from './middleware/request-id';
import { createAuthRouter } from './modules/auth/auth.router';
import { createBillingRouter } from './modules/billing/billing.router';
import { createBriefsRouter } from './modules/briefs/briefs.router';
import { createCampaignsRouter } from './modules/campaigns/campaigns.router';
import { createFindingsRouter } from './modules/findings/findings.router';
import { createHealthRouter } from './modules/health/health.router';
import { createJobsRouter } from './modules/jobs/jobs.router';
import { createLocalStorageRouter } from './modules/storage/storage.router';
import { createRunsRouter, createVideosRouter } from './modules/videos/videos.router';
import { createWebhooksRouter } from './modules/webhooks/webhooks.router';
import {
  BullMqExtractionDispatcher,
  type ExtractionDispatcher,
} from './queues/extraction-dispatcher';

export interface CreateAppOptions {
  config: AppConfig;
  storage?: StorageAdapter;
  extractionDispatcher?: ExtractionDispatcher;
  razorpayGateway?: RazorpayOrderGateway;
  clerkAuthMiddleware?: RequestHandler;
  serveWebDistDir?: string;
}

export function createApp(options: CreateAppOptions): Express {
  const { config } = options;
  const logger = createLogger(config.nodeEnv);
  const storage =
    options.storage ??
    createStorageAdapter({
      driver: config.storageDriver,
      localStorageDir: config.localStorageDir,
      ...(config.storageSigningSecret ? { signingSecret: config.storageSigningSecret } : {}),
      ...(config.s3Endpoint ? { s3Endpoint: config.s3Endpoint } : {}),
      s3Region: config.s3Region,
      ...(config.s3Bucket ? { s3Bucket: config.s3Bucket } : {}),
      ...(config.s3AccessKey ? { s3AccessKey: config.s3AccessKey } : {}),
      ...(config.s3SecretKey ? { s3SecretKey: config.s3SecretKey } : {}),
      s3ForcePathStyle: config.s3ForcePathStyle,
    });

  const extractionDispatcher: ExtractionDispatcher =
    options.extractionDispatcher ??
    (config.extractionQueueMode === 'bullmq'
      ? new BullMqExtractionDispatcher(config.redisUrl, config.bullmqPrefix)
      : {
          async enqueueExtractRequirements() {
            throw AppError.unprocessable(
              'PROVIDER_NOT_CONFIGURED',
              'Background extraction queue is disabled (EXTRACTION_QUEUE_MODE=inline).'
            );
          },
          async enqueueValidateVideo() {
            throw AppError.unprocessable(
              'PROVIDER_NOT_CONFIGURED',
              'Background validation queue is disabled (EXTRACTION_QUEUE_MODE=inline).'
            );
          },
          async enqueueAnalyzeVideo() {
            throw AppError.unprocessable(
              'PROVIDER_NOT_CONFIGURED',
              'Background video analysis queue is disabled (EXTRACTION_QUEUE_MODE=inline).'
            );
          },
          async enqueueTranscribeAudio() {
            throw AppError.unprocessable(
              'PROVIDER_NOT_CONFIGURED',
              'Background audio transcription queue is disabled (EXTRACTION_QUEUE_MODE=inline).'
            );
          },
          async enqueueAssessRequirements() {
            throw AppError.unprocessable(
              'PROVIDER_NOT_CONFIGURED',
              'Background requirement assessment queue is disabled (EXTRACTION_QUEUE_MODE=inline).'
            );
          },
          async close() {},
        });

  const authService = new AuthService();
  const resolvedRazorpayGateway: RazorpayOrderGateway | undefined =
    options.razorpayGateway ??
    (config.razorpayKeyId && config.razorpayKeySecret
      ? {
          async createOrder(input) {
            const client = new Razorpay({
              key_id: config.razorpayKeyId!,
              key_secret: config.razorpayKeySecret!,
            });
            const order = await client.orders.create({
              amount: input.amount,
              currency: input.currency,
              receipt: input.receipt,
              notes: input.notes,
            });
            return {
              id: order.id,
              amount: Number(order.amount),
              currency: String(order.currency).toUpperCase(),
              receipt: String(order.receipt ?? input.receipt),
            };
          },
        }
      : undefined);

  const billingService = new BillingService(
    {
      razorpayKeyId: config.razorpayKeyId,
      razorpayKeySecret: config.razorpayKeySecret,
      razorpayWebhookSecret: config.razorpayWebhookSecret,
      proCurrency: config.razorpayProCurrency,
      proAmountSubunits: config.razorpayProAmountSubunits,
      freeAnalysisLimit: config.freeAnalysisLimit,
      proAnalysisLimit: config.proAnalysisLimit,
      ...(config.authMode === 'clerk' && config.clerkSecretKey
        ? {
            onTierUpgraded: async ({ userId, workspaceId, planTier, analysisLimit }: {
              userId: string;
              workspaceId: string;
              planTier: 'free' | 'pro';
              analysisLimit: number;
            }) => {
              const user = await UserModel.findById(userId).lean();
              if (!user || user.isDevUser || !user.identitySubject.startsWith('user_')) return;
              const clerk = createClerkClient({
                secretKey: config.clerkSecretKey!,
                ...(config.clerkPublishableKey ? { publishableKey: config.clerkPublishableKey } : {}),
              });
              await clerk.users.updateUserMetadata(user.identitySubject, {
                publicMetadata: {
                  planTier,
                  analysisLimit,
                  workspaceId,
                },
              });
            },
          }
        : {}),
    },
    resolvedRazorpayGateway
  );
  const campaignService = new CampaignService();
  const briefService = new BriefService(storage);
  const requirementService = new RequirementService();
  const videoService = new VideoService(storage);
  const analysisRunService = new AnalysisRunService();
  const evidenceService = new EvidenceService();
  const assessmentService = new AssessmentService();
  const jobService = new JobService();

  const app = express();
  app.disable('x-powered-by');
  app.use(requestIdMiddleware);
  app.use(
    helmet(config.nodeEnv === 'production' ? undefined : { contentSecurityPolicy: false })
  );

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) {
          callback(null, true);
          return;
        }
        if (config.corsOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(AppError.forbidden('CORS origin denied.'));
      },
      credentials: true,
    })
  );

  if (config.nodeEnv !== 'test') {
    app.use(
      '/api',
      rateLimit({
        windowMs: 60 * 1000,
        limit: config.rateLimitMax,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        handler: (req, res) => {
          res.status(429).json({
            error: {
              code: 'RATE_LIMITED',
              message: 'Too many requests. Please wait a moment and try again.',
              requestId: req.requestId || 'req_rate_limit',
              retryable: true,
            },
          });
        },
      })
    );
  }

  // Mount raw-body webhooks BEFORE express.json() so HMAC / Svix signatures verify untouched bytes.
  app.use('/api/v1/webhooks', createWebhooksRouter({ authService, billingService, config }));

  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));

  if (options.clerkAuthMiddleware) {
    app.use(options.clerkAuthMiddleware);
  } else if (config.authMode === 'clerk') {
    app.use(
      clerkMiddleware({
        ...(config.clerkPublishableKey ? { publishableKey: config.clerkPublishableKey } : {}),
        ...(config.clerkSecretKey ? { secretKey: config.clerkSecretKey } : {}),
      })
    );
  }

  const v1 = express.Router();
  v1.use(notesRouter(authService,config));
  v1.use(draftsRouter(authService,config));
  v1.use('/health', createHealthRouter());
  v1.use('/auth', createAuthRouter(authService, config));
  v1.use('/billing', createBillingRouter({ authService, billingService, storage, config }));
  v1.use('/storage', createLocalStorageRouter({ storage, config }));
  v1.use(
    '/campaigns',
    createCampaignsRouter({
      storage,
      authService,
      campaignService,
      briefService,
      requirementService,
      videoService,
      analysisRunService,
      extractionDispatcher,
      config,
    })
  );
  v1.use(
    '/briefs',
    createBriefsRouter({
      authService,
      briefService,
      requirementService,
      extractionDispatcher,
      config,
    })
  );
  v1.use(
    '/videos',
    createVideosRouter({
      authService,
      videoService,
      analysisRunService,
      dispatcher: extractionDispatcher,
      config,
    })
  );
  v1.use(
    '/runs',
    createRunsRouter({
      authService,
      analysisRunService,
      evidenceService,
      assessmentService,
      dispatcher: extractionDispatcher,
      config,
    })
  );
  v1.use(
    '/findings',
    createFindingsRouter({
      authService,
      assessmentService,
      config,
    })
  );
  v1.use(
    '/jobs',
    createJobsRouter({
      authService,
      jobService,
      config,
    })
  );

  app.use('/api/v1', v1);

  app.use('/api', (_req, _res, next) => {
    next(AppError.notFound('API endpoint not found.'));
  });

  if (options.serveWebDistDir && fs.existsSync(options.serveWebDistDir)) {
    const indexHtml = path.join(options.serveWebDistDir, 'index.html');
    app.use(express.static(options.serveWebDistDir));
    app.get('*', (_req, res, next) => {
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
        return;
      }
      next();
    });
  }

  app.use(createErrorHandler(logger));

  return app;
}
