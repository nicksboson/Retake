import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  AnalysisRunResponse,
  BriefResponse,
  CampaignResponse,
  CompleteVideoUploadResponse,
  InitVideoUploadResponse,
  JobResponse,
  VideoPlaybackResponse,
  VideoResponse,
} from '@retake/contracts';
import {
  AnalysisRunModel,
  AuthService,
  BriefRevisionModel,
  CampaignModel,
  connectMongo,
  disconnectMongo,
  JobRecordModel,
  LocalPrivateStorageAdapter,
  RequirementModel,
  runAllMigrations,
  VideoVersionModel,
  type JobRecordDoc,
} from '@retake/domain';
import { processValidateVideoJob } from '@retake/worker/jobs/validate-video.processor';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { loadConfig } from '../../apps/api/src/config/env';
import type { ExtractionDispatcher } from '../../apps/api/src/queues/extraction-dispatcher';
import {
  createCorruptMp4Buffer,
  generateMp4Buffer,
} from '../fixtures/media/build-media-fixtures';

describe('Stage 3 Video Upload, FFprobe Verification, Byte-Range Playback & Run Creation Integration', () => {
  jest.setTimeout(120_000);

  let replSet: MongoMemoryReplSet;
  let storageDir: string;
  let storage: LocalPrivateStorageAdapter;
  let config: ReturnType<typeof loadConfig>;
  let app: ReturnType<typeof createApp>;
  let pendingTasks: Array<Promise<unknown>> = [];

  const testDispatcher: ExtractionDispatcher = {
    async enqueueExtractRequirements() {},
    async enqueueValidateVideo(job: JobRecordDoc) {
      const task = (async () => {
        for (let attempt = 1; attempt <= job.maxAttempts; attempt += 1) {
          try {
            await processValidateVideoJob({
              payload: {
                jobId: job._id,
                workspaceId: job.workspaceId,
                videoId: job.resourceId,
              },
              attempt,
              storage,
              maxFileBytes: config.videoMaxFileBytes,
              maxDurationMs: config.videoMaxDurationMs,
            });
            return;
          } catch {
            if (attempt >= job.maxAttempts) return;
          }
        }
      })();
      pendingTasks.push(task);
    },
    async close() {
      await Promise.allSettled(pendingTasks);
    },
  };

  async function flushWorkerQueue() {
    await Promise.allSettled(pendingTasks);
    pendingTasks = [];
  }

  async function initDevAgent() {
    const agent = request.agent(app);
    const res = await agent.post('/api/v1/auth/dev-session').expect(201);
    return {
      agent,
      csrfToken: res.body.csrfToken as string,
      workspaceId: res.body.workspace.id as string,
    };
  }

  async function initWorkspaceAgent(label: string) {
    const authService = new AuthService();
    const created = await authService.createWorkspaceUserSession({
      identitySubject: `stage3_user_${label}_${Date.now()}`,
      displayName: `Reviewer ${label}`,
      workspaceName: `Workspace ${label}`,
      role: 'owner',
      isDevUser: true,
    });
    return {
      cookie: `${config.sessionCookieName}=${created.rawSessionToken}`,
      csrfToken: created.session.csrfToken,
    };
  }

  async function setupCampaignWithBrief(
    agent: ReturnType<typeof request.agent>,
    csrfToken: string,
    confirm: boolean
  ) {
    const campRes = await agent
      .post('/api/v1/campaigns')
      .set('X-CSRF-Token', csrfToken)
      .send({ title: 'Minto Video Cut', brandName: 'Minto' })
      .expect(201);
    const campaignId = (campRes.body as CampaignResponse).campaign.id;

    const briefRes = await agent
      .post(`/api/v1/campaigns/${campaignId}/briefs`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        sourceType: 'paste',
        text: 'Show Minto bottle in first 3 seconds. Keep the ad under 45 seconds.',
      })
      .expect(201);
    const briefId = (briefRes.body as BriefResponse).brief.id;

    await agent
      .patch(`/api/v1/briefs/${briefId}/requirements`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        expectedRevision: 0,
        requirements: [
          {
            label: 'Ad under 45s',
            rule: 'Keep the ad under 45 seconds.',
            sourceQuote: 'Keep the ad under 45 seconds.',
            sourceLocator: 'p_1',
            category: 'duration',
            modality: 'metadata',
            priority: 'mandatory',
            verificationMode: 'deterministic',
            expectedValue: 45000,
            expectedUnit: 'ms',
            operator: 'lt',
          },
        ],
      })
      .expect(200);

    if (confirm) {
      await agent
        .post(`/api/v1/briefs/${briefId}/confirm`)
        .set('X-CSRF-Token', csrfToken)
        .send({ expectedRevision: 1 })
        .expect(200);
    }

    return { campaignId, briefId };
  }

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'retake-stage3-storage-'));
    storage = new LocalPrivateStorageAdapter(storageDir, 'stage3_test_signing_secret_123456');
    config = loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      EXTRACTION_QUEUE_MODE: 'inline',
      STORAGE_DRIVER: 'local',
      MONGODB_URI: replSet.getUri(),
      LOCAL_STORAGE_DIR: storageDir,
      STORAGE_SIGNING_SECRET: 'stage3_test_signing_secret_123456',
      CORS_ORIGIN: 'http://localhost:5173',
      VIDEO_MAX_FILE_BYTES: String(20 * 1024 * 1024),
      VIDEO_MAX_DURATION_MS: '180000',
    });

    await connectMongo(config.mongodbUri);
    await runAllMigrations();
    app = createApp({
      config,
      storage,
      extractionDispatcher: testDispatcher,
    });
  }, 300_000);

  afterAll(async () => {
    await testDispatcher.close();
    await disconnectMongo();
    await replSet.stop();
    await fs.rm(storageDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    pendingTasks = [];
    await Promise.all([
      CampaignModel.deleteMany({}),
      BriefRevisionModel.deleteMany({}),
      RequirementModel.deleteMany({}),
      VideoVersionModel.deleteMany({}),
      AnalysisRunModel.deleteMany({}),
      JobRecordModel.deleteMany({}),
    ]);
  });

  it('uploads a portrait MP4, verifies via FFprobe, guards immutability on double completion, serves byte-range playback, and creates a run', async () => {
    const { agent, csrfToken } = await initDevAgent();
    const { campaignId, briefId } = await setupCampaignWithBrief(agent, csrfToken, true);
    const portraitMp4 = await generateMp4Buffer({
      width: 360,
      height: 640,
      durationSec: 2,
      includeAudio: true,
    });

    const initRes = await agent
      .post(`/api/v1/campaigns/${campaignId}/videos/init`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        filename: 'portrait-cut.mp4',
        contentType: 'video/mp4',
        declaredSizeBytes: portraitMp4.length,
      })
      .expect(201);

    const initBody = initRes.body as InitVideoUploadResponse;
    expect(initBody.video.version).toBe(1);
    expect(initBody.video.processingState).toBe('pending_upload');
    expect('storageKey' in initBody.video).toBe(false);

    // Upload MP4 bytes directly to signed upload target
    await request(app)
      .put(initBody.upload.url)
      .set('Content-Type', 'video/mp4')
      .send(portraitMp4)
      .expect(200);

    // Complete upload -> queues FFprobe validation job
    const completeRes = await agent
      .post(`/api/v1/videos/${initBody.video.id}/complete`)
      .set('X-CSRF-Token', csrfToken)
      .send({})
      .expect(202);
    const completeBody = completeRes.body as CompleteVideoUploadResponse;
    expect(completeBody.job?.kind).toBe('validate_video');

    await flushWorkerQueue();

    const jobRes = await agent
      .get(`/api/v1/jobs/${completeBody.job!.id}`)
      .expect(200);
    expect((jobRes.body as JobResponse).job.state).toBe('succeeded');

    const videoRes = await agent
      .get(`/api/v1/videos/${initBody.video.id}`)
      .expect(200);
    const readyVideo = (videoRes.body as VideoResponse).video;
    expect(readyVideo.processingState).toBe('ready');
    expect(readyVideo.metadata?.orientation).toBe('portrait');
    expect(readyVideo.metadata?.displayWidth).toBe(360);
    expect(readyVideo.metadata?.displayHeight).toBe(640);
    expect(readyVideo.metadata?.hasAudio).toBe(true);
    expect(readyVideo.sha256).toMatch(/^[a-f0-9]{64}$/);

    // Double completion creates a single version cleanly without overwriting
    const doubleComplete = await agent
      .post(`/api/v1/videos/${readyVideo.id}/complete`)
      .set('X-CSRF-Token', csrfToken)
      .send({})
      .expect(200);
    expect((doubleComplete.body as CompleteVideoUploadResponse).video.id).toBe(readyVideo.id);
    expect(await VideoVersionModel.countDocuments({ campaignId })).toBe(1);

    // Attempt to overwrite validated bytes via upload URL is rejected
    const overwriteAttempt = await request(app)
      .put(initBody.upload.url)
      .set('Content-Type', 'video/mp4')
      .send(portraitMp4)
      .expect(409);
    expect(overwriteAttempt.body.error.code).toBe('VIDEO_ALREADY_VALIDATED');

    // Signed byte-range playback
    const playbackRes = await agent
      .get(`/api/v1/videos/${readyVideo.id}/playback`)
      .expect(200);
    const playbackBody = playbackRes.body as VideoPlaybackResponse;

    const rangeRes = await request(app)
      .get(playbackBody.playbackUrl)
      .set('Range', 'bytes=0-1023')
      .expect(206);
    expect(rangeRes.headers['accept-ranges']).toBe('bytes');
    expect(rangeRes.headers['content-range']).toBe(`bytes 0-1023/${portraitMp4.length}`);
    expect(rangeRes.headers['content-type']).toBe('video/mp4');

    // Start analysis run bound to confirmed brief
    const runRes = await agent
      .post(`/api/v1/videos/${readyVideo.id}/runs`)
      .set('X-CSRF-Token', csrfToken)
      .send({ briefId })
      .expect(201);
    const run = (runRes.body as AnalysisRunResponse).run;
    expect(run.briefId).toBe(briefId);
    expect(run.videoId).toBe(readyVideo.id);
    expect(run.state).toBe('queued');
    expect(run.stepStates.mediaValidation).toBe('succeeded');
    expect(run.confirmedRequirementCount).toBe(1);
  });

  it('accepts silent H.264 MP4 and rejects runs when the brief is not confirmed', async () => {
    const { agent, csrfToken } = await initDevAgent();
    const { campaignId, briefId } = await setupCampaignWithBrief(agent, csrfToken, false);
    const silentMp4 = await generateMp4Buffer({
      width: 640,
      height: 360,
      durationSec: 2,
      includeAudio: false,
    });

    const initRes = await agent
      .post(`/api/v1/campaigns/${campaignId}/videos/init`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        filename: 'silent-cut.mp4',
        contentType: 'video/mp4',
        declaredSizeBytes: silentMp4.length,
      })
      .expect(201);
    const initBody = initRes.body as InitVideoUploadResponse;

    await request(app)
      .put(initBody.upload.url)
      .set('Content-Type', 'video/mp4')
      .send(silentMp4)
      .expect(200);

    await agent
      .post(`/api/v1/videos/${initBody.video.id}/complete`)
      .set('X-CSRF-Token', csrfToken)
      .send({})
      .expect(202);
    await flushWorkerQueue();

    const videoRes = await agent.get(`/api/v1/videos/${initBody.video.id}`).expect(200);
    const video = (videoRes.body as VideoResponse).video;
    expect(video.processingState).toBe('ready');
    expect(video.metadata?.hasAudio).toBe(false);
    expect(video.metadata?.audioCodec).toBeNull();
    expect(video.metadata?.orientation).toBe('landscape');

    // Missing brief confirmation must be rejected
    const unconfirmedRun = await agent
      .post(`/api/v1/videos/${video.id}/runs`)
      .set('X-CSRF-Token', csrfToken)
      .send({ briefId })
      .expect(409);
    expect(unconfirmedRun.body.error.code).toBe('BRIEF_NOT_CONFIRMED');
  });

  it('rejects forged file size, corrupt MP4, unsupported codec, and expired upload', async () => {
    const { agent, csrfToken } = await initDevAgent();
    const { campaignId } = await setupCampaignWithBrief(agent, csrfToken, true);
    const validMp4 = await generateMp4Buffer({
      width: 360,
      height: 640,
      durationSec: 2,
      includeAudio: false,
    });

    // 1. Forged file size (declared 999999, uploaded smaller)
    const forgedInit = await agent
      .post(`/api/v1/campaigns/${campaignId}/videos/init`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        filename: 'forged.mp4',
        contentType: 'video/mp4',
        declaredSizeBytes: validMp4.length + 50_000,
      })
      .expect(201);
    const forgedBody = forgedInit.body as InitVideoUploadResponse;
    await request(app)
      .put(forgedBody.upload.url)
      .set('Content-Type', 'video/mp4')
      .send(validMp4)
      .expect(200);
    await agent
      .post(`/api/v1/videos/${forgedBody.video.id}/complete`)
      .set('X-CSRF-Token', csrfToken)
      .send({})
      .expect(202);
    await flushWorkerQueue();
    const forgedVideo = await agent.get(`/api/v1/videos/${forgedBody.video.id}`).expect(200);
    expect((forgedVideo.body as VideoResponse).video.processingState).toBe('failed');
    expect((forgedVideo.body as VideoResponse).video.failureCode).toBe('VIDEO_SIZE_MISMATCH');

    // 2. Corrupt MP4
    const corruptBuf = createCorruptMp4Buffer();
    const corruptInit = await agent
      .post(`/api/v1/campaigns/${campaignId}/videos/init`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        filename: 'corrupt.mp4',
        contentType: 'video/mp4',
        declaredSizeBytes: corruptBuf.length,
      })
      .expect(201);
    const corruptBody = corruptInit.body as InitVideoUploadResponse;
    await request(app)
      .put(corruptBody.upload.url)
      .set('Content-Type', 'video/mp4')
      .send(corruptBuf)
      .expect(200);
    await agent
      .post(`/api/v1/videos/${corruptBody.video.id}/complete`)
      .set('X-CSRF-Token', csrfToken)
      .send({})
      .expect(202);
    await flushWorkerQueue();
    const corruptVideo = await agent.get(`/api/v1/videos/${corruptBody.video.id}`).expect(200);
    expect((corruptVideo.body as VideoResponse).video.processingState).toBe('failed');
    expect((corruptVideo.body as VideoResponse).video.failureCode).toBe('VIDEO_CORRUPT');

    // 3. Unsupported video codec (mpeg4 instead of h264)
    const mpeg4Buf = await generateMp4Buffer({
      width: 320,
      height: 240,
      durationSec: 1,
      videoCodec: 'mpeg4',
    });
    const badCodecInit = await agent
      .post(`/api/v1/campaigns/${campaignId}/videos/init`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        filename: 'mpeg4.mp4',
        contentType: 'video/mp4',
        declaredSizeBytes: mpeg4Buf.length,
      })
      .expect(201);
    const badCodecBody = badCodecInit.body as InitVideoUploadResponse;
    await request(app)
      .put(badCodecBody.upload.url)
      .set('Content-Type', 'video/mp4')
      .send(mpeg4Buf)
      .expect(200);
    await agent
      .post(`/api/v1/videos/${badCodecBody.video.id}/complete`)
      .set('X-CSRF-Token', csrfToken)
      .send({})
      .expect(202);
    await flushWorkerQueue();
    const badCodecVideo = await agent.get(`/api/v1/videos/${badCodecBody.video.id}`).expect(200);
    expect((badCodecVideo.body as VideoResponse).video.processingState).toBe('failed');
    expect((badCodecVideo.body as VideoResponse).video.failureCode).toBe('VIDEO_UNSUPPORTED_CODEC');

    // 4. Expired upload
    const expInit = await agent
      .post(`/api/v1/campaigns/${campaignId}/videos/init`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        filename: 'expired.mp4',
        contentType: 'video/mp4',
        declaredSizeBytes: validMp4.length,
      })
      .expect(201);
    const expVideoId = (expInit.body as InitVideoUploadResponse).video.id;
    await VideoVersionModel.updateOne(
      { _id: expVideoId },
      { $set: { uploadExpiresAt: new Date(Date.now() - 60_000) } }
    );
    const expComplete = await agent
      .post(`/api/v1/videos/${expVideoId}/complete`)
      .set('X-CSRF-Token', csrfToken)
      .send({})
      .expect(422);
    expect(expComplete.body.error.code).toBe('VIDEO_UPLOAD_EXPIRED');
  });

  it('enforces workspace isolation across video init, complete, playback, and run creation', async () => {
    const wsA = await initDevAgent();
    const wsB = await initWorkspaceAgent('B');
    const { campaignId, briefId } = await setupCampaignWithBrief(
      wsA.agent,
      wsA.csrfToken,
      true
    );

    const validMp4 = await generateMp4Buffer({ width: 360, height: 640, durationSec: 1 });
    const initRes = await wsA.agent
      .post(`/api/v1/campaigns/${campaignId}/videos/init`)
      .set('X-CSRF-Token', wsA.csrfToken)
      .send({
        filename: 'ws-a.mp4',
        contentType: 'video/mp4',
        declaredSizeBytes: validMp4.length,
      })
      .expect(201);
    const videoId = (initRes.body as InitVideoUploadResponse).video.id;

    await request(app)
      .post(`/api/v1/campaigns/${campaignId}/videos/init`)
      .set('Cookie', wsB.cookie)
      .set('X-CSRF-Token', wsB.csrfToken)
      .send({
        filename: 'hijack.mp4',
        contentType: 'video/mp4',
        declaredSizeBytes: 1000,
      })
      .expect(404);

    await request(app)
      .get(`/api/v1/videos/${videoId}`)
      .set('Cookie', wsB.cookie)
      .expect(404);

    await request(app)
      .post(`/api/v1/videos/${videoId}/complete`)
      .set('Cookie', wsB.cookie)
      .set('X-CSRF-Token', wsB.csrfToken)
      .send({})
      .expect(404);

    await request(app)
      .get(`/api/v1/videos/${videoId}/playback`)
      .set('Cookie', wsB.cookie)
      .expect(404);

    await request(app)
      .post(`/api/v1/videos/${videoId}/runs`)
      .set('Cookie', wsB.cookie)
      .set('X-CSRF-Token', wsB.csrfToken)
      .send({ briefId })
      .expect(404);
  });

  it('accepts VP9 + Opus MP4 uploads end-to-end', async () => {
    const { agent, csrfToken } = await initDevAgent();
    const { campaignId } = await setupCampaignWithBrief(agent, csrfToken, true);
    const vp9Mp4 = await generateMp4Buffer({
      width: 360,
      height: 640,
      durationSec: 1,
      includeAudio: true,
      videoCodec: 'libvpx-vp9',
      audioCodec: 'libopus',
    });

    const initRes = await agent
      .post(`/api/v1/campaigns/${campaignId}/videos/init`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        filename: 'creator-vp9.mp4',
        contentType: 'video/mp4',
        declaredSizeBytes: vp9Mp4.length,
      })
      .expect(201);
    const initBody = initRes.body as InitVideoUploadResponse;

    await request(app)
      .put(initBody.upload.url)
      .set('Content-Type', 'video/mp4')
      .send(vp9Mp4)
      .expect(200);

    await agent
      .post(`/api/v1/videos/${initBody.video.id}/complete`)
      .set('X-CSRF-Token', csrfToken)
      .send({})
      .expect(202);
    await flushWorkerQueue();

    const videoRes = await agent.get(`/api/v1/videos/${initBody.video.id}`).expect(200);
    const video = (videoRes.body as VideoResponse).video;
    expect(video.processingState).toBe('ready');
    expect(video.metadata?.videoCodec).toBe('vp9');
    expect(video.metadata?.audioCodec).toBe('opus');
    expect(video.metadata?.orientation).toBe('portrait');
  });
});
