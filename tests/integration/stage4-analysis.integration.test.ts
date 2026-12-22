import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  AnalysisRunResponse,
  CampaignResponse,
  InitVideoUploadResponse,
} from '@retake/contracts';
import {
  AnalysisRunModel,
  AuthService,
  BriefRevisionModel,
  CampaignModel,
  connectMongo,
  disconnectMongo,
  EvidenceRepository,
  FindingModel,
  JobRecordModel,
  LocalPrivateStorageAdapter,
  ObservationModel,
  RequirementModel,
  runAllMigrations,
  SpeechConflictModel,
  TranscriptSegmentModel,
  VideoVersionModel,
  WorkspaceModel,
  type JobRecordDoc,
} from '@retake/domain';
import type { Express } from 'express';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { loadConfig } from '../../apps/api/src/config/env';
import type { ExtractionDispatcher } from '../../apps/api/src/queues/extraction-dispatcher';
import { processAnalyzeVideoJob } from '../../apps/worker/src/jobs/analyze-video.processor';
import { processTranscribeAudioJob } from '../../apps/worker/src/jobs/transcribe-audio.processor';
import { processValidateVideoJob } from '../../apps/worker/src/jobs/validate-video.processor';
import type { VideoAnalyzerProvider } from '../../apps/worker/src/providers/gemini-video-analyzer';
import type { AudioTranscriberProvider } from '../../apps/worker/src/providers/groq-whisper-transcriber';
import { ProviderCallError } from '../../apps/worker/src/providers/provider-errors';
import {
  generateDelayedAudioMp4Buffer,
  generateDigitalSilenceAudioMp4Buffer,
  generateMp4Buffer,
} from '../fixtures/media/build-media-fixtures';

jest.setTimeout(90_000);

describe('Stage 4 independent video & speech analysis integration', () => {
  let replSet: MongoMemoryReplSet;
  let storageDir: string;
  let storage: LocalPrivateStorageAdapter;
  let config: ReturnType<typeof loadConfig>;
  let app: Express;
  let validationJobs: JobRecordDoc[] = [];
  let analyzeVideoJobs: JobRecordDoc[] = [];
  let transcribeAudioJobs: JobRecordDoc[] = [];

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
    async close() {},
  };

  async function initDevAgent(devSubject = 'stage4_reviewer_a', workspaceName = 'Stage 4 Workspace A') {
    const localConfig = { ...config, devUserSubject: devSubject, devWorkspaceName: workspaceName };
    const localApp = createApp({
      config: localConfig,
      storage,
      extractionDispatcher: testDispatcher,
    });
    const agent = request.agent(localApp);
    const sessionRes = await agent.post('/api/v1/auth/dev-session').send({}).expect(201);
    return {
      agent,
      localApp,
      csrfToken: sessionRes.body.csrfToken as string,
      workspaceId: sessionRes.body.workspace.id as string,
    };
  }

  async function createReadyVideoAndConfirmedBrief(
    agent: ReturnType<typeof request.agent>,
    csrfToken: string,
    mp4Buf: Buffer
  ) {
    const campaignRes = await agent
      .post('/api/v1/campaigns')
      .set('X-CSRF-Token', csrfToken)
      .send({ title: 'Minto Stage 4', brandName: 'Minto' })
      .expect(201);
    const campaignId = (campaignRes.body as CampaignResponse).campaign.id;

    const briefRes = await agent
      .post(`/api/v1/campaigns/${campaignId}/briefs`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        sourceType: 'paste',
        text: 'Show the Minto bottle in the first 3 seconds. Say SAVE20 aloud.',
      })
      .expect(201);
    const briefId = briefRes.body.brief.id as string;

    await agent
      .patch(`/api/v1/briefs/${briefId}/requirements`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        expectedRevision: 0,
        requirements: [
          {
            label: 'Say SAVE20',
            rule: 'Say SAVE20 aloud',
            sourceQuote: 'Say SAVE20 aloud.',
            sourceLocator: 'p_1',
            category: 'spoken_claim',
            modality: 'audio',
            priority: 'mandatory',
            verificationMode: 'semantic',
            expectedValue: 'SAVE20',
            expectedUnit: 'text',
            operator: 'contains',
          },
        ],
      })
      .expect(200);

    await agent
      .post(`/api/v1/briefs/${briefId}/confirm`)
      .set('X-CSRF-Token', csrfToken)
      .send({ expectedRevision: 1 })
      .expect(200);

    const initRes = await agent
      .post(`/api/v1/campaigns/${campaignId}/videos/init`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        filename: 'minto-stage4.mp4',
        contentType: 'video/mp4',
        declaredSizeBytes: mp4Buf.length,
      })
      .expect(201);
    const initBody = initRes.body as InitVideoUploadResponse;

    await agent
      .put(initBody.upload.url)
      .set('Content-Type', 'video/mp4')
      .send(mp4Buf)
      .expect(200);

    await agent
      .post(`/api/v1/videos/${initBody.video.id}/complete`)
      .set('X-CSRF-Token', csrfToken)
      .send({})
      .expect(202);

    while (validationJobs.length > 0) {
      const job = validationJobs.shift()!;
      await processValidateVideoJob({ payload: { jobId: job._id, workspaceId: job.workspaceId, videoId: job.resourceId }, attempt: 1, storage });
    }

    return { campaignId, briefId, videoId: initBody.video.id };
  }

  function createSuccessVideoAnalyzer(): VideoAnalyzerProvider & { calls: number } {
    return {
      modelId: 'mock/gemini-helium',
      promptVersion: 'video_obs_v1',
      calls: 0,
      async analyzeVideo(input) {
        this.calls += 1;
        await input.onRemoteUploadRegistered?.('files/mock_123');
        try {
          return {
            modelId: 'mock/gemini-helium',
            promptVersion: 'video_obs_v1',
            analysis: {
              summary: 'Creator holds Minto bottle and displays SAVE20 overlay.',
              observations: [
                {
                  source: 'gemini_visual',
                  modality: 'visual',
                  startMs: 1200,
                  endMs: 3000,
                  rawStartSec: 1.2,
                  rawEndSec: 3.0,
                  content: 'Minto bottle visible',
                  verbatimText: null,
                  uncertainty: null,
                },
              ],
              coverageLimitations: [],
              undetectedCues: [],
            },
          };
        } finally {
          await input.onRemoteUploadCleared?.('files/mock_123');
        }
      },
    };
  }

  function createSuccessAudioTranscriber(): AudioTranscriberProvider & { calls: number } {
    return {
      modelId: 'mock/whisper-large-v3',
      promptVersion: 'whisper_v1',
      calls: 0,
      async transcribeChunk() {
        this.calls += 1;
        return {
          modelId: 'mock/whisper-large-v3',
          promptVersion: 'whisper_v1',
          language: 'English',
          segments: [
            {
              start: 0.4,
              end: 1.8,
              text: 'Use SAVE10 today',
              no_speech_prob: 0.01,
              avg_logprob: -0.1,
            },
          ],
          words: [{ word: 'SAVE10', start: 0.8, end: 1.3 }],
        };
      },
    };
  }

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'retake-stage4-storage-'));
    storage = new LocalPrivateStorageAdapter(storageDir, 'stage4_test_signing_secret_123456');
    config = loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      EXTRACTION_QUEUE_MODE: 'inline',
      STORAGE_DRIVER: 'local',
      MONGODB_URI: replSet.getUri(),
      LOCAL_STORAGE_DIR: storageDir,
      STORAGE_SIGNING_SECRET: 'stage4_test_signing_secret_123456',
      CORS_ORIGIN: 'http://localhost:5173',
      GEMINI_MODEL_ID: 'gemini-helium',
      WHISPER_MODEL_ID: 'whisper-large-v3',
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
    validationJobs = [];
    analyzeVideoJobs = [];
    transcribeAudioJobs = [];
    await Promise.all([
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
      WorkspaceModel.updateMany({}, { $set: { analysesCompleted: 0, analysesReserved: 0, freeSampleUsed: 0 } }),
    ]);
  });

  it('runs video & real FFmpeg delayed-audio transcription in parallel, guards restarts against duplicates, and scopes runs per workspace', async () => {
    const { agent, csrfToken, workspaceId } = await initDevAgent('s4_user_a', 'Workspace A');
    const delayedMp4 = await generateDelayedAudioMp4Buffer({
      width: 360,
      height: 640,
      videoDurationSec: 5,
      audioDelaySec: 1.5,
      audioDurationSec: 2,
    });
    const { briefId, videoId } = await createReadyVideoAndConfirmedBrief(agent, csrfToken, delayedMp4);

    const runRes = await agent
      .post(`/api/v1/videos/${videoId}/runs`)
      .set('X-CSRF-Token', csrfToken)
      .send({ briefId })
      .expect(201);

    const created = runRes.body as AnalysisRunResponse;
    expect(created.run.state).toBe('queued');
    expect(created.jobs).toHaveLength(2);
    expect(analyzeVideoJobs).toHaveLength(1);
    expect(transcribeAudioJobs).toHaveLength(1);

    const analyzer = createSuccessVideoAnalyzer();
    const transcriber = createSuccessAudioTranscriber();
    const vJob = analyzeVideoJobs.shift()!;
    const aJob = transcribeAudioJobs.shift()!;

    // Run both independent branches concurrently
    const [vResult, aResult] = await Promise.all([
      processAnalyzeVideoJob({
        payload: { jobId: vJob._id, workspaceId: vJob.workspaceId, runId: vJob.resourceId },
        attempt: 1,
        storage,
        analyzer,
      }),
      processTranscribeAudioJob({
        payload: { jobId: aJob._id, workspaceId: aJob.workspaceId, runId: aJob.resourceId },
        attempt: 1,
        storage,
        transcriber,
      }),
    ]);

    expect(vResult.observationCount).toBe(1);
    expect(aResult.segmentCount).toBe(1);

    const statusRes = await agent.get(`/api/v1/runs/${created.run.id}`).expect(200);
    const statusBody = statusRes.body as AnalysisRunResponse;
    expect(statusBody.run.state).toBe('ready');
    expect(statusBody.run.stepStates.videoUnderstanding).toBe('succeeded');
    expect(statusBody.run.stepStates.audioTranscription).toBe('succeeded');
    expect(statusBody.run.audioOutcome).toBe('transcribed');
    expect(statusBody.run.audioLanguage).toBe('English');
    expect(statusBody.evidenceCounts).toEqual({
      observations: 1,
      transcriptSegments: 1,
      conflicts: 0,
      unresolvedConflicts: 0,
    });

    // Verify delayed audio offset applied onto player timeline (~1.5s + 0.4s = ~1.9s)
    const evidenceRepo = new EvidenceRepository();
    const segments = await evidenceRepo.listTranscriptSegmentsByRun(workspaceId, created.run.id);
    expect(segments[0]?.startMs).toBeGreaterThanOrEqual(1700);
    expect(segments[0]?.content).toBe('Use SAVE10 today');

    // Simulate duplicate delivery / worker restart: re-running completed jobs creates 0 duplicates
    await processAnalyzeVideoJob({
      payload: { jobId: vJob._id, workspaceId: vJob.workspaceId, runId: vJob.resourceId },
      attempt: 2,
      storage,
      analyzer,
    });
    await processTranscribeAudioJob({
      payload: { jobId: aJob._id, workspaceId: aJob.workspaceId, runId: aJob.resourceId },
      attempt: 2,
      storage,
      transcriber,
    });
    expect(analyzer.calls).toBe(1);
    expect(transcriber.calls).toBe(1);
    expect(await evidenceRepo.countByRunInWorkspace(workspaceId, created.run.id)).toEqual({
      observations: 1,
      transcriptSegments: 1,
      conflicts: 0,
      unresolvedConflicts: 0,
      findings: 0,
    });

    // Cross-workspace isolation check
    const wsBCreated = await new AuthService().createWorkspaceUserSession({
      identitySubject: `s4_user_b_${Date.now()}`,
      displayName: 'Reviewer B',
      workspaceName: 'Workspace B',
      role: 'owner',
      isDevUser: true,
    });
    const wsBCookie = `${config.sessionCookieName}=${wsBCreated.rawSessionToken}`;
    await request(app).get(`/api/v1/runs/${created.run.id}`).set('Cookie', wsBCookie).expect(404);
    await request(app)
      .post(`/api/v1/runs/${created.run.id}/cancel`)
      .set('Cookie', wsBCookie)
      .set('X-CSRF-Token', wsBCreated.session.csrfToken)
      .send({})
      .expect(404);
    await request(app)
      .post(`/api/v1/runs/${created.run.id}/retry`)
      .set('Cookie', wsBCookie)
      .set('X-CSRF-Token', wsBCreated.session.csrfToken)
      .send({})
      .expect(404);
    await request(app)
      .post(`/api/v1/runs/${created.run.id}/proceed`)
      .set('Cookie', wsBCookie)
      .set('X-CSRF-Token', wsBCreated.session.csrfToken)
      .send({})
      .expect(404);
  });

  it('handles video with no audio stream (no_audio) and digital silence clip (silent_audio)', async () => {
    const { agent, csrfToken } = await initDevAgent('s4_audio_states', 'Audio States WS');

    // 1. Video with no audio stream
    const noAudioMp4 = await generateMp4Buffer({
      width: 360,
      height: 640,
      durationSec: 2,
      includeAudio: false,
    });
    const noAudioSetup = await createReadyVideoAndConfirmedBrief(agent, csrfToken, noAudioMp4);
    const run1Res = await agent
      .post(`/api/v1/videos/${noAudioSetup.videoId}/runs`)
      .set('X-CSRF-Token', csrfToken)
      .send({ briefId: noAudioSetup.briefId })
      .expect(201);

    const analyzer1 = createSuccessVideoAnalyzer();
    const transcriber1 = createSuccessAudioTranscriber();
    const vJob1 = analyzeVideoJobs.shift()!;
    const aJob1 = transcribeAudioJobs.shift()!;

    await Promise.all([
      processAnalyzeVideoJob({
        payload: { jobId: vJob1._id, workspaceId: vJob1.workspaceId, runId: vJob1.resourceId },
        attempt: 1,
        storage,
        analyzer: analyzer1,
      }),
      processTranscribeAudioJob({
        payload: { jobId: aJob1._id, workspaceId: aJob1.workspaceId, runId: aJob1.resourceId },
        attempt: 1,
        storage,
        transcriber: transcriber1,
      }),
    ]);

    expect(transcriber1.calls).toBe(0);
    const s1 = (await agent.get(`/api/v1/runs/${run1Res.body.run.id}`).expect(200))
      .body as AnalysisRunResponse;
    expect(s1.run.state).toBe('ready');
    expect(s1.run.stepStates.audioTranscription).toBe('skipped');
    expect(s1.run.audioOutcome).toBe('no_audio');

    // 2. Video with silent audio stream (anullsrc)
    const silentMp4 = await generateDigitalSilenceAudioMp4Buffer({
      width: 360,
      height: 640,
      durationSec: 2,
    });
    const silentSetup = await createReadyVideoAndConfirmedBrief(agent, csrfToken, silentMp4);
    const run2Res = await agent
      .post(`/api/v1/videos/${silentSetup.videoId}/runs`)
      .set('X-CSRF-Token', csrfToken)
      .send({ briefId: silentSetup.briefId })
      .expect(201);

    const vJob2 = analyzeVideoJobs.shift()!;
    const aJob2 = transcribeAudioJobs.shift()!;
    await Promise.all([
      processAnalyzeVideoJob({
        payload: { jobId: vJob2._id, workspaceId: vJob2.workspaceId, runId: vJob2.resourceId },
        attempt: 1,
        storage,
        analyzer: analyzer1,
      }),
      processTranscribeAudioJob({
        payload: { jobId: aJob2._id, workspaceId: aJob2.workspaceId, runId: aJob2.resourceId },
        attempt: 1,
        storage,
        transcriber: transcriber1,
      }),
    ]);

    expect(transcriber1.calls).toBe(0);
    const s2 = (await agent.get(`/api/v1/runs/${run2Res.body.run.id}`).expect(200))
      .body as AnalysisRunResponse;
    expect(s2.run.state).toBe('ready');
    expect(s2.run.stepStates.audioTranscription).toBe('succeeded');
    expect(s2.run.audioOutcome).toBe('silent_audio');
  });

  it('handles throttling, malformed JSON, polling timeout partial failure, partial retry, and proceed with uncertain checks', async () => {
    const { agent, csrfToken } = await initDevAgent('s4_partial', 'Partial Failure WS');
    const mp4 = await generateMp4Buffer({
      width: 360,
      height: 640,
      durationSec: 3,
      includeAudio: true,
    });
    const { briefId, videoId } = await createReadyVideoAndConfirmedBrief(agent, csrfToken, mp4);

    const runRes = await agent
      .post(`/api/v1/videos/${videoId}/runs`)
      .set('X-CSRF-Token', csrfToken)
      .send({ briefId })
      .expect(201);
    const runId = (runRes.body as AnalysisRunResponse).run.id;

    const vJob = analyzeVideoJobs.shift()!;
    const aJob = transcribeAudioJobs.shift()!;

    // Audio hits transient 429 rate-limit on attempt 1, succeeds on attempt 2
    let audioAttemptCalls = 0;
    const throttledTranscriber: AudioTranscriberProvider = {
      modelId: 'mock/whisper',
      promptVersion: 'whisper_v1',
      async transcribeChunk() {
        audioAttemptCalls += 1;
        if (audioAttemptCalls === 1) {
          throw new ProviderCallError({
            code: 'PROVIDER_RATE_LIMITED',
            statusCode: 429,
            message: 'Groq rate limit reached.',
            retryable: true,
            retryAfterMs: 3000,
          });
        }
        return {
          modelId: 'mock/whisper',
          promptVersion: 'whisper_v1',
          language: 'English',
          segments: [{ start: 0.5, end: 1.5, text: 'Say SAVE20', no_speech_prob: 0.01, avg_logprob: -0.1 }],
          words: [],
        };
      },
    };

    await expect(
      processTranscribeAudioJob({
        payload: { jobId: aJob._id, workspaceId: aJob.workspaceId, runId },
        attempt: 1,
        storage,
        transcriber: throttledTranscriber,
      })
    ).rejects.toMatchObject({ code: 'PROVIDER_RATE_LIMITED' });

    await processTranscribeAudioJob({
      payload: { jobId: aJob._id, workspaceId: aJob.workspaceId, runId },
      attempt: 2,
      storage,
      transcriber: throttledTranscriber,
    });

    // Video fails attempt 1 (malformed JSON) & exhausts attempt 3 (polling timeout) -> partial run
    let videoCalls = 0;
    const failingVideoAnalyzer: VideoAnalyzerProvider = {
      modelId: 'mock/gemini',
      promptVersion: 'video_obs_v1',
      async analyzeVideo(input) {
        videoCalls += 1;
        await input.onRemoteUploadRegistered?.(`files/fail_${videoCalls}`);
        try {
          if (videoCalls === 1) {
            throw new ProviderCallError({
              code: 'PROVIDER_INVALID_OUTPUT',
              statusCode: 422,
              message: 'Gemini returned malformed JSON for video observations.',
              retryable: true,
            });
          }
          throw new ProviderCallError({
            code: 'PROVIDER_TIMEOUT',
            statusCode: 504,
            message: 'Timed out waiting for Gemini to process the uploaded video file.',
            retryable: true,
          });
        } finally {
          await input.onRemoteUploadCleared?.(`files/fail_${videoCalls}`);
        }
      },
    };

    await expect(
      processAnalyzeVideoJob({
        payload: { jobId: vJob._id, workspaceId: vJob.workspaceId, runId },
        attempt: 1,
        storage,
        analyzer: failingVideoAnalyzer,
      })
    ).rejects.toMatchObject({ code: 'PROVIDER_INVALID_OUTPUT' });

    await expect(
      processAnalyzeVideoJob({
        payload: { jobId: vJob._id, workspaceId: vJob.workspaceId, runId },
        attempt: 3, // maxAttempts reached -> branch transitions to failed
        storage,
        analyzer: failingVideoAnalyzer,
      })
    ).rejects.toMatchObject({ code: 'PROVIDER_TIMEOUT' });

    const partialStatus = (await agent.get(`/api/v1/runs/${runId}`).expect(200))
      .body as AnalysisRunResponse;
    expect(partialStatus.run.state).toBe('partial');
    expect(partialStatus.run.stepStates.videoUnderstanding).toBe('failed');
    expect(partialStatus.run.stepStates.audioTranscription).toBe('succeeded');
    expect(partialStatus.evidenceCounts?.transcriptSegments).toBe(1);

    // Retry ONLY failed step (video); confirm audio queue is NOT touched
    const retryRes = await agent
      .post(`/api/v1/runs/${runId}/retry`)
      .set('X-CSRF-Token', csrfToken)
      .send({})
      .expect(202);
    expect((retryRes.body as AnalysisRunResponse).run.attempts).toBe(1);
    expect(analyzeVideoJobs).toHaveLength(1);
    expect(transcribeAudioJobs).toHaveLength(0);

    const retryVJob = analyzeVideoJobs.shift()!;
    const recoveredAnalyzer = createSuccessVideoAnalyzer();
    await processAnalyzeVideoJob({
      payload: { jobId: retryVJob._id, workspaceId: retryVJob.workspaceId, runId },
      attempt: 1,
      storage,
      analyzer: recoveredAnalyzer,
    });

    const readyStatus = (await agent.get(`/api/v1/runs/${runId}`).expect(200))
      .body as AnalysisRunResponse;
    expect(readyStatus.run.state).toBe('ready');
    expect(readyStatus.evidenceCounts).toEqual({
      observations: 1,
      transcriptSegments: 1,
      conflicts: 0,
      unresolvedConflicts: 0,
    });

    // Also test explicit "Proceed with partial evidence" flow
    const run2 = (
      await agent
        .post(`/api/v1/videos/${videoId}/runs`)
        .set('X-CSRF-Token', csrfToken)
        .send({ briefId })
        .expect(201)
    ).body as AnalysisRunResponse;
    const vJob2 = analyzeVideoJobs.shift()!;
    const aJob2 = transcribeAudioJobs.shift()!;
    await processTranscribeAudioJob({
      payload: { jobId: aJob2._id, workspaceId: aJob2.workspaceId, runId: run2.run.id },
      attempt: 1,
      storage,
      transcriber: createSuccessAudioTranscriber(),
    });
    await expect(
      processAnalyzeVideoJob({
        payload: { jobId: vJob2._id, workspaceId: vJob2.workspaceId, runId: run2.run.id },
        attempt: 3,
        storage,
        analyzer: failingVideoAnalyzer,
      })
    ).rejects.toThrow();

    const proceedRes = await agent
      .post(`/api/v1/runs/${run2.run.id}/proceed`)
      .set('X-CSRF-Token', csrfToken)
      .send({ acknowledgeUncertainChecks: true })
      .expect(200);
    const proceeded = (proceedRes.body as AnalysisRunResponse).run;
    expect(proceeded.state).toBe('ready');
    expect(proceeded.proceedWithPartialEvidence).toBe(true);
    expect(proceeded.uncertainChecksFlagged).toBe(true);
  });

  it('aborts in-flight analysis on user cancellation and preserves clean cancelled state', async () => {
    const { agent, csrfToken, workspaceId } = await initDevAgent('s4_cancel', 'Cancel WS');
    const mp4 = await generateMp4Buffer({
      width: 360,
      height: 640,
      durationSec: 2,
      includeAudio: true,
    });
    const { briefId, videoId } = await createReadyVideoAndConfirmedBrief(agent, csrfToken, mp4);

    const runRes = await agent
      .post(`/api/v1/videos/${videoId}/runs`)
      .set('X-CSRF-Token', csrfToken)
      .send({ briefId })
      .expect(201);
    const runId = (runRes.body as AnalysisRunResponse).run.id;
    const vJob = analyzeVideoJobs.shift()!;
    const aJob = transcribeAudioJobs.shift()!;

    // Cancel while Gemini finishes slow call -> worker must discard outputs and not save observations
    const slowAnalyzer: VideoAnalyzerProvider = {
      modelId: 'mock/gemini',
      promptVersion: 'video_obs_v1',
      async analyzeVideo() {
        await agent
          .post(`/api/v1/runs/${runId}/cancel`)
          .set('X-CSRF-Token', csrfToken)
          .send({})
          .expect(200);

        return {
          modelId: 'mock/gemini',
          promptVersion: 'video_obs_v1',
          analysis: {
            summary: 'Late response after cancel',
            observations: [
              {
                source: 'gemini_visual',
                modality: 'visual',
                startMs: 500,
                endMs: 1000,
                rawStartSec: 0.5,
                rawEndSec: 1.0,
                content: 'Should not be persisted',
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

    const res = await processAnalyzeVideoJob({
      payload: { jobId: vJob._id, workspaceId: vJob.workspaceId, runId },
      attempt: 1,
      storage,
      analyzer: slowAnalyzer,
    });
    expect(res.completed).toBe(false);

    // Subsequent audio job sees cancelled state and exits cleanly without transcribing
    const audRes = await processTranscribeAudioJob({
      payload: { jobId: aJob._id, workspaceId: aJob.workspaceId, runId },
      attempt: 1,
      storage,
      transcriber: createSuccessAudioTranscriber(),
    });
    expect(audRes.completed).toBe(false);

    const status = (await agent.get(`/api/v1/runs/${runId}`).expect(200))
      .body as AnalysisRunResponse;
    expect(status.run.state).toBe('cancelled');
    expect(await new EvidenceRepository().countByRunInWorkspace(workspaceId, runId)).toEqual({
      observations: 0,
      transcriptSegments: 0,
      conflicts: 0,
      unresolvedConflicts: 0,
      findings: 0,
    });
  });
});
