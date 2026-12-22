import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  AnalysisRunResponse,
  BillingStatusResponse,
  CampaignResponse,
  CreateRazorpayOrderResponse,
  InitVideoUploadResponse,
  SampleDemoResponse,
  VerifyRazorpayPaymentResponse,
} from '@retake/contracts';
import {
  AnalysisRunModel,
  BillingService,
  BriefRevisionModel,
  CampaignModel,
  computeRazorpayPaymentSignature,
  computeRazorpayWebhookSignature,
  connectMongo,
  disconnectMongo,
  FindingModel,
  JobRecordModel,
  LocalPrivateStorageAdapter,
  ObservationModel,
  PaymentOrderModel,
  RequirementModel,
  runAllMigrations,
  SpeechConflictModel,
  TranscriptSegmentModel,
  UserModel,
  VideoVersionModel,
  WebhookEventLogModel,
  WorkspaceModel,
  type JobRecordDoc,
  type RazorpayOrderGateway,
} from '@retake/domain';
import type { Express, RequestHandler } from 'express';
import type Groq from 'groq-sdk';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { loadConfig, type AppConfig } from '../../apps/api/src/config/env';
import type { ExtractionDispatcher } from '../../apps/api/src/queues/extraction-dispatcher';
import { processAnalyzeVideoJob } from '../../apps/worker/src/jobs/analyze-video.processor';
import { processAssessRequirementsJob } from '../../apps/worker/src/jobs/assess-requirements.processor';
import { processTranscribeAudioJob } from '../../apps/worker/src/jobs/transcribe-audio.processor';
import { processValidateVideoJob } from '../../apps/worker/src/jobs/validate-video.processor';
import type { VideoAnalyzerProvider } from '../../apps/worker/src/providers/gemini-video-analyzer';
import { GroqRequirementsAssessor } from '../../apps/worker/src/providers/groq-requirements-assessor';
import type { AudioTranscriberProvider } from '../../apps/worker/src/providers/groq-whisper-transcriber';
import { ProviderCallError } from '../../apps/worker/src/providers/provider-errors';
import { generateDelayedAudioMp4Buffer } from '../fixtures/media/build-media-fixtures';

jest.setTimeout(90_000);

const CLERK_USERS: Record<
  string,
  { userId: string; sessionId: string; email: string; name: string }
> = {
  token_alice: {
    userId: 'user_clerk_alice_01',
    sessionId: 'sess_clerk_alice_01',
    email: 'alice@agency.com',
    name: 'Alice Creative',
  },
  token_bob: {
    userId: 'user_clerk_bob_01',
    sessionId: 'sess_clerk_bob_01',
    email: 'bob@brand.com',
    name: 'Bob Reviewer',
  },
};

function createFakeClerkMiddleware(): RequestHandler {
  const brandSymbol = Symbol.for('@clerk/express.auth');
  return (req, _res, next) => {
    const authHeader = req.header('authorization') ?? '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const identity = CLERK_USERS[token] ?? null;

    const authFn = Object.assign(
      () => ({
        isAuthenticated: Boolean(identity),
        userId: identity?.userId ?? null,
        sessionId: identity?.sessionId ?? null,
        sessionClaims: identity ? { email: identity.email, name: identity.name } : null,
        tokenType: 'session_token',
        has: () => false,
        getToken: async () => null,
        debug: () => ({}),
      }),
      { [brandSymbol]: true }
    );

    Object.assign(req, { auth: authFn });
    next();
  };
}

describe('Clerk provisioning, workspace Free/Pro quota lifecycle & Razorpay USD billing integration', () => {
  let replSet: MongoMemoryReplSet;
  let storageDir: string;
  let storage: LocalPrivateStorageAdapter;
  let config: AppConfig;
  let app: Express;
  let orderCounter = 0;

  let validationJobs: JobRecordDoc[] = [];
  let analyzeVideoJobs: JobRecordDoc[] = [];
  let transcribeAudioJobs: JobRecordDoc[] = [];
  let assessmentJobs: JobRecordDoc[] = [];

  const razorpayKeyId = 'rzp_test_retake_key';
  const razorpayKeySecret = 'rzp_test_retake_secret_987654321';
  const razorpayWebhookSecret = 'whsec_test_retake_webhook_123456';

  const testDispatcher: ExtractionDispatcher = {
    async enqueueExtractRequirements() {},
    async enqueueValidateVideo(job) {
      validationJobs.push(job);
    },
    async enqueueAnalyzeVideo(job) {
      analyzeVideoJobs.push(job);
    },
    async enqueueTranscribeAudio(job) {
      transcribeAudioJobs.push(job);
    },
    async enqueueAssessRequirements(job) {
      assessmentJobs.push(job);
    },
    async close() {},
  };

  const mockRazorpayGateway: RazorpayOrderGateway = {
    async createOrder(input) {
      orderCounter += 1;
      return {
        id: `order_rzp_test_${orderCounter}`,
        amount: input.amount,
        currency: input.currency,
        receipt: input.receipt,
      };
    },
  };

  function createSuccessAnalyzer(): VideoAnalyzerProvider {
    return {
      modelId: 'mock/gemini-helium',
      promptVersion: 'video_obs_v1',
      async analyzeVideo() {
        return {
          modelId: 'mock/gemini-helium',
          promptVersion: 'video_obs_v1',
          analysis: {
            summary: 'Creator presents Minto bottle.',
            observations: [
              {
                source: 'gemini_visual',
                modality: 'visual',
                startMs: 500,
                endMs: 1800,
                rawStartSec: 0.5,
                rawEndSec: 1.8,
                content: 'Minto bottle displayed cleanly',
                verbatimText: null,
                uncertainty: null,
              },
            ],
            coverageLimitations: [],
            undetectedCues: [],
          },
        };
      },
    };
  }

  function createFailingAnalyzer(): VideoAnalyzerProvider {
    return {
      modelId: 'mock/gemini-helium',
      promptVersion: 'video_obs_v1',
      async analyzeVideo() {
        throw new ProviderCallError({
          code: 'INTERNAL_ERROR',
          statusCode: 500,
          message: 'Simulated Gemini input rejection.',
          retryable: false,
        });
      },
    };
  }

  function createFailingTranscriber(): AudioTranscriberProvider {
    return {
      modelId: 'mock/whisper-large-v3',
      promptVersion: 'whisper_v1',
      async transcribeChunk() {
        throw new ProviderCallError({
          code: 'INTERNAL_ERROR',
          statusCode: 500,
          message: 'Simulated Whisper rejection.',
          retryable: false,
        });
      },
    };
  }

  function createSuccessTranscriber(): AudioTranscriberProvider {
    return {
      modelId: 'mock/whisper-large-v3',
      promptVersion: 'whisper_v1',
      async transcribeChunk() {
        return {
          modelId: 'mock/whisper-large-v3',
          promptVersion: 'whisper_v1',
          language: 'English',
          segments: [
            {
              start: 0.3,
              end: 1.5,
              text: 'Refresh with Minto today.',
              no_speech_prob: 0.01,
              avg_logprob: -0.1,
            },
          ],
          words: [],
        };
      },
    };
  }

  function createDeterministicAssessor(): GroqRequirementsAssessor {
    const emptyMock = {
      chat: { completions: { create: jest.fn() } },
    } as unknown as Groq;
    return new GroqRequirementsAssessor({
      apiKey: 'test_groq_key',
      clientFactory: () => emptyMock,
    });
  }

  async function setupReadyCampaignForUser(bearerToken: string) {
    const mp4Buf = await generateDelayedAudioMp4Buffer({
      width: 360,
      height: 640,
      videoDurationSec: 4,
      audioDelaySec: 0.1,
      audioDurationSec: 1.5,
    });

    const cmpRes = await request(app)
      .post('/api/v1/campaigns')
      .set('Authorization', `Bearer ${bearerToken}`)
      .send({ title: 'Clerk Quota Campaign', brandName: 'Minto' })
      .expect(201);
    const campaignId = (cmpRes.body as CampaignResponse).campaign.id;

    const briefRes = await request(app)
      .post(`/api/v1/campaigns/${campaignId}/briefs`)
      .set('Authorization', `Bearer ${bearerToken}`)
      .send({ sourceType: 'paste', text: 'Duration must be under 10000 ms.' })
      .expect(201);
    const briefId = briefRes.body.brief.id as string;

    await request(app)
      .patch(`/api/v1/briefs/${briefId}/requirements`)
      .set('Authorization', `Bearer ${bearerToken}`)
      .send({
        expectedRevision: 0,
        requirements: [
          {
            label: 'Duration under 10s',
            rule: 'Duration must be strictly under 10000 ms.',
            sourceQuote: 'Duration must be under 10000 ms.',
            sourceLocator: 'p_1',
            category: 'duration',
            modality: 'metadata',
            priority: 'mandatory',
            verificationMode: 'deterministic',
            expectedValue: 10_000,
            expectedUnit: 'ms',
            operator: 'lt',
          },
        ],
      })
      .expect(200);

    await request(app)
      .post(`/api/v1/briefs/${briefId}/confirm`)
      .set('Authorization', `Bearer ${bearerToken}`)
      .send({ expectedRevision: 1 })
      .expect(200);

    const initRes = await request(app)
      .post(`/api/v1/campaigns/${campaignId}/videos/init`)
      .set('Authorization', `Bearer ${bearerToken}`)
      .send({
        filename: 'quota-test.mp4',
        contentType: 'video/mp4',
        declaredSizeBytes: mp4Buf.length,
      })
      .expect(201);
    const initBody = initRes.body as InitVideoUploadResponse;

    await request(app)
      .put(initBody.upload.url)
      .set('Content-Type', 'video/mp4')
      .send(mp4Buf)
      .expect(200);

    await request(app)
      .post(`/api/v1/videos/${initBody.video.id}/complete`)
      .set('Authorization', `Bearer ${bearerToken}`)
      .send({})
      .expect(202);

    while (validationJobs.length > 0) {
      const job = validationJobs.shift()!;
      await processValidateVideoJob({
        payload: { jobId: job._id, workspaceId: job.workspaceId, videoId: job.resourceId },
        attempt: 1,
        storage,
      });
    }

    return { campaignId, briefId, videoId: initBody.video.id };
  }

  async function drainLatestRunToReady(runId: string) {
    const vJob = analyzeVideoJobs.shift()!;
    const aJob = transcribeAudioJobs.shift()!;
    await Promise.all([
      processAnalyzeVideoJob({
        payload: { jobId: vJob._id, workspaceId: vJob.workspaceId, runId },
        attempt: 1,
        storage,
        analyzer: createSuccessAnalyzer(),
        enqueueAssessRequirements: (job) => testDispatcher.enqueueAssessRequirements!(job),
      }),
      processTranscribeAudioJob({
        payload: { jobId: aJob._id, workspaceId: aJob.workspaceId, runId },
        attempt: 1,
        storage,
        transcriber: createSuccessTranscriber(),
        enqueueAssessRequirements: (job) => testDispatcher.enqueueAssessRequirements!(job),
      }),
    ]);

    const assessJob = assessmentJobs.shift()!;
    await processAssessRequirementsJob({
      payload: { jobId: assessJob._id, workspaceId: assessJob.workspaceId, runId },
      attempt: 1,
      assessor: createDeterministicAssessor(),
    });
  }

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'retake-billing-clerk-'));
    storage = new LocalPrivateStorageAdapter(storageDir, 'billing_clerk_signing_secret_123456');
    config = loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'clerk',
      EXTRACTION_QUEUE_MODE: 'inline',
      STORAGE_DRIVER: 'local',
      MONGODB_URI: replSet.getUri(),
      LOCAL_STORAGE_DIR: storageDir,
      STORAGE_SIGNING_SECRET: 'billing_clerk_signing_secret_123456',
      CORS_ORIGIN: 'http://localhost:5173',
      FREE_ANALYSIS_LIMIT: '3',
      PRO_ANALYSIS_LIMIT: '50',
      RAZORPAY_KEY_ID: razorpayKeyId,
      RAZORPAY_KEY_SECRET: razorpayKeySecret,
      RAZORPAY_WEBHOOK_SECRET: razorpayWebhookSecret,
      RAZORPAY_PRO_CURRENCY: 'USD',
      RAZORPAY_PRO_AMOUNT_SUBUNITS: '4900',
    });

    await connectMongo(config.mongodbUri);
    await runAllMigrations();

    app = createApp({
      config,
      storage,
      extractionDispatcher: testDispatcher,
      razorpayGateway: mockRazorpayGateway,
      clerkAuthMiddleware: createFakeClerkMiddleware(),
    });
  });

  afterAll(async () => {
    await disconnectMongo();
    await replSet.stop();
    await fs.rm(storageDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    orderCounter = 0;
    validationJobs = [];
    analyzeVideoJobs = [];
    transcribeAudioJobs = [];
    assessmentJobs = [];
    await Promise.all([
      WorkspaceModel.deleteMany({ _id: { $ne: 'dev-default-workspace' } }),
      UserModel.deleteMany({ _id: { $ne: 'dev-default-user' } }),
      CampaignModel.deleteMany({}),
      BriefRevisionModel.deleteMany({}),
      RequirementModel.deleteMany({}),
      VideoVersionModel.deleteMany({}),
      AnalysisRunModel.deleteMany({}),
      JobRecordModel.deleteMany({}),
      ObservationModel.deleteMany({}),
      SpeechConflictModel.deleteMany({}),
      TranscriptSegmentModel.deleteMany({}),
      FindingModel.deleteMany({}),
      PaymentOrderModel.deleteMany({}),
      WebhookEventLogModel.deleteMany({}),
    ]);
  });

  it('provisions isolated fresh free workspaces for Clerk users, runs 1 free sample outside quota, enforces atomic reserve/release/settle & 402 limit, and unlocks Pro $49 USD via Razorpay checkout & webhook', async () => {
    // 1. Unauthenticated Clerk requests are rejected cleanly with 401
    await request(app).get('/api/v1/auth/session').expect(401);
    await request(app).get('/api/v1/billing/status').expect(401);

    // 2. Two distinct Clerk users receive isolated fresh Free workspaces
    const aliceSession = await request(app)
      .get('/api/v1/auth/session')
      .set('Authorization', 'Bearer token_alice')
      .expect(200);
    expect(aliceSession.body.authMode).toBe('clerk');
    expect(aliceSession.body.user.email).toBe('alice@agency.com');
    expect(aliceSession.body.workspace.planTier).toBe('free');
    const aliceWsId = aliceSession.body.workspace.id as string;
    expect(aliceWsId).not.toBe('dev-default-workspace');

    const bobSession = await request(app)
      .get('/api/v1/auth/session')
      .set('Authorization', 'Bearer token_bob')
      .expect(200);
    const bobWsId = bobSession.body.workspace.id as string;
    expect(bobWsId).not.toBe(aliceWsId);
    expect(bobSession.body.workspace.planTier).toBe('free');

    const aliceBilling0 = (
      await request(app)
        .get('/api/v1/billing/status')
        .set('Authorization', 'Bearer token_alice')
        .expect(200)
    ).body as BillingStatusResponse;
    expect(aliceBilling0).toMatchObject({
      workspaceId: aliceWsId,
      planTier: 'free',
      analysisLimit: 3,
      analysesCompleted: 0,
      analysesReserved: 0,
      remainingAnalyses: 3,
      freeSampleLimit: 1,
      freeSampleUsed: 0,
      proPriceDisplay: '$49/mo',
      proCurrency: 'USD',
      proAmountSubunits: 4900,
    });

    // 3. Free sample launches outside the 3-run paid quota and is idempotent on repeat
    const sample1 = (
      await request(app)
        .post('/api/v1/billing/sample')
        .set('Authorization', 'Bearer token_alice')
        .send({})
        .expect(201)
    ).body as SampleDemoResponse;
    expect(sample1.alreadyCreated).toBe(false);
    expect(sample1.billing.freeSampleUsed).toBe(1);
    expect(sample1.billing.analysesCompleted).toBe(0);
    expect(sample1.billing.remainingAnalyses).toBe(3);

    const sampleRepeat = (
      await request(app)
        .post('/api/v1/billing/sample')
        .set('Authorization', 'Bearer token_alice')
        .send({})
        .expect(200)
    ).body as SampleDemoResponse;
    expect(sampleRepeat.alreadyCreated).toBe(true);
    expect(sampleRepeat.runId).toBe(sample1.runId);
    expect(sampleRepeat.billing.remainingAnalyses).toBe(3);

    // Sample findings are immediately readable and Bob cannot access Alice's sample
    const sampleFindings = await request(app)
      .get(`/api/v1/runs/${sample1.runId}/findings`)
      .set('Authorization', 'Bearer token_alice')
      .expect(200);
    expect(sampleFindings.body.findings.length).toBeGreaterThan(0);

    const sampleNotes = await request(app)
      .get(`/api/v1/videos/${sample1.videoId}/notes`)
      .query({ runId: sample1.runId })
      .set('Authorization', 'Bearer token_alice')
      .expect(200);
    expect(Array.isArray(sampleNotes.body)).toBe(true);
    expect((sampleNotes.body as unknown[]).length).toBeGreaterThan(0);

    await request(app)
      .get(`/api/v1/runs/${sample1.runId}/findings`)
      .set('Authorization', 'Bearer token_bob')
      .expect(404);

    // 4. Atomic quota reserve -> cancel releases -> worker completion settles -> failure releases -> 402 at 3/3
    const { briefId, videoId } = await setupReadyCampaignForUser('token_alice');

    // Run 1 created -> reserves 1 slot (2 remaining), then cancelled -> releases back to 3 remaining
    const run1Res = await request(app)
      .post(`/api/v1/videos/${videoId}/runs`)
      .set('Authorization', 'Bearer token_alice')
      .send({ briefId })
      .expect(201);
    const run1Id = (run1Res.body as AnalysisRunResponse).run.id;
    expect((run1Res.body as AnalysisRunResponse).run.quotaState).toBe('reserved');

    const statusAfterRun1 = (
      await request(app)
        .get('/api/v1/billing/status')
        .set('Authorization', 'Bearer token_alice')
        .expect(200)
    ).body as BillingStatusResponse;
    expect(statusAfterRun1.analysesReserved).toBe(1);
    expect(statusAfterRun1.remainingAnalyses).toBe(2);

    analyzeVideoJobs.length = 0;
    transcribeAudioJobs.length = 0;
    await request(app)
      .post(`/api/v1/runs/${run1Id}/cancel`)
      .set('Authorization', 'Bearer token_alice')
      .send({})
      .expect(200);

    const statusAfterCancel = (
      await request(app)
        .get('/api/v1/billing/status')
        .set('Authorization', 'Bearer token_alice')
        .expect(200)
    ).body as BillingStatusResponse;
    expect(statusAfterCancel.analysesReserved).toBe(0);
    expect(statusAfterCancel.analysesCompleted).toBe(0);
    expect(statusAfterCancel.remainingAnalyses).toBe(3);

    // Run 2 created & completed -> settles permanently (completed=1, reserved=0, remaining=2)
    const run2Res = await request(app)
      .post(`/api/v1/videos/${videoId}/runs`)
      .set('Authorization', 'Bearer token_alice')
      .send({ briefId, forceNew: true })
      .expect(201);
    const run2Id = (run2Res.body as AnalysisRunResponse).run.id;
    await drainLatestRunToReady(run2Id);

    const statusAfterRun2 = (
      await request(app)
        .get('/api/v1/billing/status')
        .set('Authorization', 'Bearer token_alice')
        .expect(200)
    ).body as BillingStatusResponse;
    expect(statusAfterRun2.analysesCompleted).toBe(1);
    expect(statusAfterRun2.analysesReserved).toBe(0);
    expect(statusAfterRun2.remainingAnalyses).toBe(2);

    // Run 3 fails completely across video + audio -> reconciles to failed and releases reservation
    const run3Res = await request(app)
      .post(`/api/v1/videos/${videoId}/runs`)
      .set('Authorization', 'Bearer token_alice')
      .send({ briefId, forceNew: true })
      .expect(201);
    const run3Id = (run3Res.body as AnalysisRunResponse).run.id;
    const vJob3 = analyzeVideoJobs.shift()!;
    const aJob3 = transcribeAudioJobs.shift()!;

    await expect(
      processAnalyzeVideoJob({
        payload: { jobId: vJob3._id, workspaceId: vJob3.workspaceId, runId: run3Id },
        attempt: 1,
        storage,
        analyzer: createFailingAnalyzer(),
        enqueueAssessRequirements: (job) => testDispatcher.enqueueAssessRequirements!(job),
      })
    ).rejects.toThrow(/Simulated Gemini input rejection/i);

    await expect(
      processTranscribeAudioJob({
        payload: { jobId: aJob3._id, workspaceId: aJob3.workspaceId, runId: run3Id },
        attempt: 1,
        storage,
        transcriber: createFailingTranscriber(),
        enqueueAssessRequirements: (job) => testDispatcher.enqueueAssessRequirements!(job),
      })
    ).rejects.toThrow(/Simulated Whisper rejection/i);

    const run3Doc = await AnalysisRunModel.findById(run3Id).lean();
    expect(run3Doc?.state).toBe('failed');
    expect(run3Doc?.quotaState).toBe('released');

    const statusAfterFail = (
      await request(app)
        .get('/api/v1/billing/status')
        .set('Authorization', 'Bearer token_alice')
        .expect(200)
    ).body as BillingStatusResponse;
    expect(statusAfterFail.analysesCompleted).toBe(1);
    expect(statusAfterFail.analysesReserved).toBe(0);
    expect(statusAfterFail.remainingAnalyses).toBe(2);

    // Consume remaining 2 free slots (1 completed + 1 active reserved = 3 total consumed)
    const run4Res = await request(app)
      .post(`/api/v1/videos/${videoId}/runs`)
      .set('Authorization', 'Bearer token_alice')
      .send({ briefId, forceNew: true })
      .expect(201);
    await drainLatestRunToReady((run4Res.body as AnalysisRunResponse).run.id);

    await request(app)
      .post(`/api/v1/videos/${videoId}/runs`)
      .set('Authorization', 'Bearer token_alice')
      .send({ briefId, forceNew: true })
      .expect(201);

    const statusExhausted = (
      await request(app)
        .get('/api/v1/billing/status')
        .set('Authorization', 'Bearer token_alice')
        .expect(200)
    ).body as BillingStatusResponse;
    expect(statusExhausted.analysesCompleted).toBe(2);
    expect(statusExhausted.analysesReserved).toBe(1);
    expect(statusExhausted.remainingAnalyses).toBe(0);

    // Attempt 4th active run on Free plan -> 402 QUOTA_EXCEEDED
    const blockedRes = await request(app)
      .post(`/api/v1/videos/${videoId}/runs`)
      .set('Authorization', 'Bearer token_alice')
      .send({ briefId, forceNew: true })
      .expect(402);
    expect(blockedRes.body.error.code).toBe('QUOTA_EXCEEDED');

    // Existing findings & review notes remain accessible even when quota is exhausted
    await request(app)
      .get(`/api/v1/runs/${run2Id}/findings`)
      .set('Authorization', 'Bearer token_alice')
      .expect(200);
    await request(app)
      .post(`/api/v1/videos/${videoId}/notes`)
      .set('Authorization', 'Bearer token_alice')
      .send({
        clientId: crypto.randomUUID(),
        runId: run2Id,
        body: 'Tighten logo intro before retake',
        startMs: 1500,
        endMs: null,
        findingId: null,
      })
      .expect(201);

    // 5. Razorpay $49 USD Test Mode order + HMAC signature verification unlocks Pro (50 runs)
    const orderRes = (
      await request(app)
        .post('/api/v1/billing/razorpay/order')
        .set('Authorization', 'Bearer token_alice')
        .send({})
        .expect(201)
    ).body as CreateRazorpayOrderResponse;
    expect(orderRes).toMatchObject({
      orderId: 'order_rzp_test_1',
      amount: 4900,
      currency: 'USD',
      keyId: razorpayKeyId,
      planTier: 'pro',
    });

    // Reject tampered signature cleanly
    const badVerify = await request(app)
      .post('/api/v1/billing/razorpay/verify')
      .set('Authorization', 'Bearer token_alice')
      .send({
        razorpay_order_id: orderRes.orderId,
        razorpay_payment_id: 'pay_rzp_alice_01',
        razorpay_signature: 'invalid_tampered_hex',
      })
      .expect(400);
    expect(badVerify.body.error.code).toBe('PAYMENT_VERIFICATION_FAILED');

    // Valid HMAC-SHA256 verification upgrades Alice to Pro (50 runs)
    const validSig = computeRazorpayPaymentSignature({
      orderId: orderRes.orderId,
      paymentId: 'pay_rzp_alice_01',
      keySecret: razorpayKeySecret,
    });
    const verified = (
      await request(app)
        .post('/api/v1/billing/razorpay/verify')
        .set('Authorization', 'Bearer token_alice')
        .send({
          razorpay_order_id: orderRes.orderId,
          razorpay_payment_id: 'pay_rzp_alice_01',
          razorpay_signature: validSig,
        })
        .expect(200)
    ).body as VerifyRazorpayPaymentResponse;

    expect(verified.verified).toBe(true);
    expect(verified.billing.planTier).toBe('pro');
    expect(verified.billing.analysisLimit).toBe(50);
    expect(verified.billing.remainingAnalyses).toBe(47);

    // Previously quota-blocked analysis run now succeeds immediately
    await request(app)
      .post(`/api/v1/videos/${videoId}/runs`)
      .set('Authorization', 'Bearer token_alice')
      .send({ briefId, forceNew: true })
      .expect(201);

    // Bob's workspace remained Free throughout Alice's upgrade
    const bobBillingBefore = (
      await request(app)
        .get('/api/v1/billing/status')
        .set('Authorization', 'Bearer token_bob')
        .expect(200)
    ).body as BillingStatusResponse;
    expect(bobBillingBefore.planTier).toBe('free');
    expect(bobBillingBefore.analysisLimit).toBe(3);

    // 6. Razorpay webhook signature validation + replay protection for Bob's upgrade
    const bobOrder = (
      await request(app)
        .post('/api/v1/billing/razorpay/order')
        .set('Authorization', 'Bearer token_bob')
        .send({})
        .expect(201)
    ).body as CreateRazorpayOrderResponse;

    const webhookBody = JSON.stringify({
      event: 'order.paid',
      payload: {
        order: {
          entity: {
            id: bobOrder.orderId,
            amount: 4900,
            currency: 'USD',
            notes: { workspaceId: bobWsId, planTier: 'pro' },
          },
        },
        payment: {
          entity: {
            id: 'pay_rzp_bob_webhook_01',
            order_id: bobOrder.orderId,
          },
        },
      },
    });

    const badWebhook = await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', 'bad_webhook_sig')
      .set('x-razorpay-event-id', 'evt_bob_01')
      .send(webhookBody)
      .expect(403);
    expect(badWebhook.body.error.code).toBe('WEBHOOK_INVALID_SIGNATURE');

    const validWebhookSig = computeRazorpayWebhookSignature({
      rawBody: webhookBody,
      webhookSecret: razorpayWebhookSecret,
    });

    const webhookOk = await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', validWebhookSig)
      .set('x-razorpay-event-id', 'evt_bob_01')
      .send(webhookBody)
      .expect(200);
    expect(webhookOk.body).toEqual({
      processed: true,
      duplicate: false,
      eventType: 'order.paid',
    });

    // Replay of identical Razorpay event ID is ignored cleanly without double-applying
    const webhookDup = await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', validWebhookSig)
      .set('x-razorpay-event-id', 'evt_bob_01')
      .send(webhookBody)
      .expect(200);
    expect(webhookDup.body).toEqual({
      processed: false,
      duplicate: true,
      eventType: 'order.paid',
    });

    const bobBillingAfter = (
      await request(app)
        .get('/api/v1/billing/status')
        .set('Authorization', 'Bearer token_bob')
        .expect(200)
    ).body as BillingStatusResponse;
    expect(bobBillingAfter.planTier).toBe('pro');
    expect(bobBillingAfter.analysisLimit).toBe(50);

    // 7. BillingService invokes Clerk metadata tier-sync callback cleanly on upgrade
    const tierEvents: Array<{ userId: string; workspaceId: string; planTier: string; analysisLimit: number }> = [];
    await WorkspaceModel.updateOne(
      { _id: bobWsId },
      { $set: { planTier: 'free', analysisLimit: 3 } }
    );
    await PaymentOrderModel.create({
      _id: 'ord_callback_test',
      workspaceId: bobWsId,
      userId: bobSession.body.user.id,
      provider: 'razorpay',
      providerOrderId: 'order_rzp_cb_1',
      targetTier: 'pro',
      amount: 4900,
      currency: 'USD',
      receipt: 'rcpt_cb_1',
      status: 'created',
    });
    const svc = new BillingService(
      {
        razorpayKeyId,
        razorpayKeySecret,
        razorpayWebhookSecret,
        proCurrency: 'USD',
        proAmountSubunits: 4900,
        freeAnalysisLimit: 3,
        proAnalysisLimit: 50,
        onTierUpgraded: async (evt) => {
          tierEvents.push(evt);
        },
      },
      mockRazorpayGateway
    );
    await svc.verifyPaymentAndUpgrade({
      workspaceId: bobWsId,
      actorId: bobSession.body.user.id,
      body: {
        razorpay_order_id: 'order_rzp_cb_1',
        razorpay_payment_id: 'pay_rzp_cb_1',
        razorpay_signature: computeRazorpayPaymentSignature({
          orderId: 'order_rzp_cb_1',
          paymentId: 'pay_rzp_cb_1',
          keySecret: razorpayKeySecret,
        }),
      },
    });
    expect(tierEvents).toEqual([
      {
        userId: bobSession.body.user.id,
        workspaceId: bobWsId,
        planTier: 'pro',
        analysisLimit: 50,
      },
    ]);
  });
});
