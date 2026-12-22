import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { GoogleGenAI } from '@google/genai';
import type {
  AnalysisRunResponse,
  CampaignResponse,
  InitVideoUploadResponse,
  ResolveSpeechConflictResponse,
  RunEvidenceResponse,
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
  ObservationModel,
  RequirementModel,
  runAllMigrations,
  SpeechConflictModel,
  TranscriptSegmentModel,
  VideoVersionModel,
  type JobRecordDoc,
} from '@retake/domain';
import type { Express } from 'express';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { loadConfig, type AppConfig } from '../../apps/api/src/config/env';
import type { ExtractionDispatcher } from '../../apps/api/src/queues/extraction-dispatcher';
import { processAnalyzeVideoJob } from '../../apps/worker/src/jobs/analyze-video.processor';
import { processTranscribeAudioJob } from '../../apps/worker/src/jobs/transcribe-audio.processor';
import { processValidateVideoJob } from '../../apps/worker/src/jobs/validate-video.processor';
import {
  GeminiVideoAnalyzer,
  type VideoAnalyzerProvider,
} from '../../apps/worker/src/providers/gemini-video-analyzer';
import type { AudioTranscriberProvider } from '../../apps/worker/src/providers/groq-whisper-transcriber';
import { generateDelayedAudioMp4Buffer } from '../fixtures/media/build-media-fixtures';

describe('Stage 5 integration: evidence API, reconciliation, conflict resolution & single timing re-request', () => {
  let replSet: MongoMemoryReplSet;
  let storageDir: string;
  let storage: LocalPrivateStorageAdapter;
  let config: AppConfig;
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

  async function initDevAgent(
    devSubject = 'stage5_reviewer_a',
    workspaceName = 'Stage 5 Workspace A'
  ) {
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

  async function setupReadyRun(agent: ReturnType<typeof request.agent>, csrfToken: string) {
    const mp4Buf = await generateDelayedAudioMp4Buffer({
      width: 360,
      height: 640,
      videoDurationSec: 4,
      audioDelaySec: 0.4,
      audioDurationSec: 2,
    });

    const campaignRes = await agent
      .post('/api/v1/campaigns')
      .set('X-CSRF-Token', csrfToken)
      .send({ title: 'Minto Stage 5', brandName: 'Minto' })
      .expect(201);
    const campaignId = (campaignRes.body as CampaignResponse).campaign.id;

    const briefRes = await agent
      .post(`/api/v1/campaigns/${campaignId}/briefs`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        sourceType: 'paste',
        text: 'Show Minto bottle in first 3 seconds and say SAVE20 aloud.',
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
            rule: 'Spoken promo code SAVE20 clearly',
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
        filename: 'minto-stage5.mp4',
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

    const valJob = validationJobs.shift()!;
    await processValidateVideoJob({
      payload: { jobId: valJob._id, workspaceId: valJob.workspaceId, videoId: valJob.resourceId },
      attempt: 1,
      storage,
    });

    const runRes = await agent
      .post(`/api/v1/videos/${initBody.video.id}/runs`)
      .set('X-CSRF-Token', csrfToken)
      .send({ briefId })
      .expect(201);
    const created = runRes.body as AnalysisRunResponse;

    return {
      campaignId,
      briefId,
      videoId: initBody.video.id,
      runId: created.run.id,
      vJob: analyzeVideoJobs.shift()!,
      aJob: transcribeAudioJobs.shift()!,
    };
  }

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'retake-stage5-int-'));
    storage = new LocalPrivateStorageAdapter(storageDir);
    config = loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      EXTRACTION_QUEUE_MODE: 'inline',
      STORAGE_DRIVER: 'local',
      MONGODB_URI: replSet.getUri(),
      LOCAL_STORAGE_DIR: storageDir,
      STORAGE_SIGNING_SECRET: 'stage5_test_signing_secret_123456',
      CORS_ORIGIN: 'http://localhost:5173',
      GEMINI_MODEL_ID: 'gemini-helium',
      WHISPER_MODEL_ID: 'whisper-large-v3',
      SPEECH_ALIGNMENT_TOLERANCE_MS: '2500',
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
    ]);
  });

  it('serves filtered/paginated Stage 5 evidence without private leaks, reconciles like-modality conflicts, enforces workspace isolation, and persists conflict resolution', async () => {
    const userA = await initDevAgent('stage5_a', 'Workspace A');
    const wsBCreated = await new AuthService().createWorkspaceUserSession({
      identitySubject: `stage5_b_${Date.now()}`,
      displayName: 'Reviewer B',
      workspaceName: 'Workspace B',
      role: 'owner',
      isDevUser: true,
    });
    const wsBCookie = `${config.sessionCookieName}=${wsBCreated.rawSessionToken}`;
    const { runId, vJob, aJob } = await setupReadyRun(userA.agent, userA.csrfToken);

    const analyzer: VideoAnalyzerProvider = {
      modelId: 'mock/gemini-helium',
      promptVersion: 'video_obs_v1',
      async analyzeVideo() {
        return {
          modelId: 'mock/gemini-helium',
          promptVersion: 'video_obs_v1',
          analysis: {
            summary: 'Bottle shown early, OCR reads SAVE99, audio says SAVE10.',
            observations: [
              {
                source: 'gemini_visual',
                modality: 'visual',
                startMs: 0,
                endMs: 1200,
                rawStartSec: 0,
                rawEndSec: 1.2,
                content: 'Bottle held up clearly',
                verbatimText: null,
                uncertainty: null,
              },
              {
                source: 'gemini_ocr',
                modality: 'ocr',
                startMs: 1000,
                endMs: 2800,
                rawStartSec: 1.0,
                rawEndSec: 2.8,
                content: 'Overlay text SAVE99',
                verbatimText: 'SAVE99',
                uncertainty: null,
              },
              {
                source: 'gemini_audio',
                modality: 'audio',
                startMs: 800,
                endMs: 2200,
                rawStartSec: 0.8,
                rawEndSec: 2.2,
                content: 'Creator says promo code SAVE10',
                verbatimText: 'Use promo SAVE10',
                uncertainty: null,
              },
            ],
            coverageLimitations: ['Tiny corner caption briefly cropped'],
            undetectedCues: [],
          },
          incompleteWarnings: [],
        };
      },
    };

    const transcriber: AudioTranscriberProvider = {
      modelId: 'mock/whisper-large-v3',
      promptVersion: 'whisper_v1',
      async transcribeChunk() {
        return {
          modelId: 'mock/whisper-large-v3',
          promptVersion: 'whisper_v1',
          language: 'English',
          segments: [
            {
              start: 0.4,
              end: 1.9,
              text: 'Use promo SAVE20 today',
              no_speech_prob: 0.01,
              avg_logprob: -0.1,
            },
          ],
          words: [],
        };
      },
    };

    await Promise.all([
      processAnalyzeVideoJob({
        payload: { jobId: vJob._id, workspaceId: vJob.workspaceId, runId },
        attempt: 1,
        storage,
        analyzer,
        speechToleranceMs: config.speechAlignmentToleranceMs,
      }),
      processTranscribeAudioJob({
        payload: { jobId: aJob._id, workspaceId: aJob.workspaceId, runId },
        attempt: 1,
        storage,
        transcriber,
        speechToleranceMs: config.speechAlignmentToleranceMs,
      }),
    ]);

    // Check run summary + counts
    const runStatusRes = await userA.agent.get(`/api/v1/runs/${runId}`).expect(200);
    expect((runStatusRes.body as AnalysisRunResponse).evidenceCounts).toEqual({
      observations: 3,
      transcriptSegments: 1,
      conflicts: 1,
      unresolvedConflicts: 1,
    });

    // Overview evidence includes FFprobe observation materialized safely without leaking storageKey/sha256
    const overviewRes = await userA.agent.get(`/api/v1/runs/${runId}/evidence?tab=overview`).expect(200);
    const overview = overviewRes.body as RunEvidenceResponse;
    expect(overview.observations.some((o) => o.source === 'ffprobe')).toBe(true);
    expect(overview.observations).toHaveLength(4);
    expect(overview.transcriptSegments).toHaveLength(1);
    expect(overview.conflicts).toHaveLength(1);

    const rawBodyText = JSON.stringify(overview);
    expect(rawBodyText).not.toContain('storageKey');
    expect(rawBodyText).not.toContain('videoSha256');

    // Visuals tab excludes speech & ffprobe; search query q narrows cleanly
    const visualsRes = await userA.agent
      .get(`/api/v1/runs/${runId}/evidence?tab=visuals&q=SAVE99`)
      .expect(200);
    const visuals = visualsRes.body as RunEvidenceResponse;
    expect(visuals.observations).toHaveLength(1);
    expect(visuals.observations[0]?.source).toBe('gemini_ocr');
    expect(visuals.transcriptSegments).toHaveLength(0);

    // Pagination on visuals (limit=1 -> nextCursor -> page 2)
    const page1 = (
      await userA.agent.get(`/api/v1/runs/${runId}/evidence?tab=visuals&limit=1`).expect(200)
    ).body as RunEvidenceResponse;
    expect(page1.observations).toHaveLength(1);
    expect(page1.nextCursor).toBe('1');
    const page2 = (
      await userA.agent
        .get(`/api/v1/runs/${runId}/evidence?tab=visuals&limit=1&cursor=${page1.nextCursor}`)
        .expect(200)
    ).body as RunEvidenceResponse;
    expect(page2.observations).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();

    // Conflict was created ONLY from spoken gemini_audio vs whisper, not OCR
    const conflict = overview.conflicts[0]!;
    expect(conflict.kind).toBe('code_or_number_mismatch');
    expect(conflict.geminiText).toBe('Use promo SAVE10');
    expect(conflict.whisperText).toBe('Use promo SAVE20 today');
    expect(conflict.status).toBe('unresolved');

    // Workspace B cannot view evidence or resolve conflicts
    await request(app).get(`/api/v1/runs/${runId}/evidence`).set('Cookie', wsBCookie).expect(404);
    await request(app)
      .post(`/api/v1/runs/${runId}/conflicts/${conflict.id}/resolve`)
      .set('Cookie', wsBCookie)
      .set('X-CSRF-Token', wsBCreated.session.csrfToken)
      .send({ choice: 'keep_whisper' })
      .expect(404);

    // Custom without resolvedText -> 422
    await userA.agent
      .post(`/api/v1/runs/${runId}/conflicts/${conflict.id}/resolve`)
      .set('X-CSRF-Token', userA.csrfToken)
      .send({ choice: 'custom' })
      .expect(422);

    // Persist Keep Whisper resolution
    const resolvedRes = await userA.agent
      .post(`/api/v1/runs/${runId}/conflicts/${conflict.id}/resolve`)
      .set('X-CSRF-Token', userA.csrfToken)
      .set('Idempotency-Key', 'resolve_s5_test_1')
      .send({ choice: 'keep_whisper', note: 'Verified audio waveform by ear' })
      .expect(200);
    const resolvedBody = resolvedRes.body as ResolveSpeechConflictResponse;
    expect(resolvedBody.conflict.status).toBe('resolved');
    expect(resolvedBody.conflict.resolutionChoice).toBe('keep_whisper');
    expect(resolvedBody.conflict.resolvedText).toBe('Use promo SAVE20 today');

    const afterStatus = (await userA.agent.get(`/api/v1/runs/${runId}`).expect(200))
      .body as AnalysisRunResponse;
    expect(afterStatus.evidenceCounts?.unresolvedConflicts).toBe(0);
  });

  it('re-requests Gemini once when timings are invalid, then salvages valid items with incompleteEvidenceWarnings', async () => {
    const userA = await initDevAgent('stage5_salvage', 'Stage 5 Salvage');
    const { runId, vJob, aJob } = await setupReadyRun(userA.agent, userA.csrfToken);

    let interactionCalls = 0;
    let deletedRemoteName: string | null = null;
    const mockClient = {
      files: {
        upload: async () => ({
          name: 'files/mock_salvage',
          state: 'ACTIVE',
          uri: 'https://generativelanguage.googleapis.com/files/mock_salvage',
          mimeType: 'video/mp4',
        }),
        get: async () => ({
          name: 'files/mock_salvage',
          state: 'ACTIVE',
          uri: 'https://generativelanguage.googleapis.com/files/mock_salvage',
          mimeType: 'video/mp4',
        }),
        delete: async ({ name }: { name: string }) => {
          deletedRemoteName = name;
          return {};
        },
      },
      interactions: {
        create: async () => {
          interactionCalls += 1;
          if (interactionCalls === 1) {
            return {
              status: 'completed',
              output_text: JSON.stringify({
                summary: 'First attempt with bad timing',
                observations: [
                  {
                    modality: 'visual',
                    startSec: 25,
                    endSec: 29,
                    content: 'Impossible timestamp on 4s video',
                    verbatimText: null,
                    uncertainty: null,
                  },
                ],
                coverageLimitations: [],
                undetectedCues: [],
              }),
            };
          }
          return {
            status: 'completed',
            output_text: JSON.stringify({
              summary: 'Second attempt salvaged partial observations.',
              observations: [
                {
                  modality: 'visual',
                  startSec: 0.5,
                  endSec: 2.0,
                  content: 'Bottle shown cleanly',
                  verbatimText: null,
                  uncertainty: null,
                },
                {
                  modality: 'ocr',
                  startSec: 18.0,
                  endSec: 20.0,
                  content: 'Still out of bounds item',
                  verbatimText: 'SAVE90',
                  uncertainty: null,
                },
              ],
              coverageLimitations: [],
              undetectedCues: [],
            }),
          };
        },
      },
    } as unknown as GoogleGenAI;

    const analyzer = new GeminiVideoAnalyzer({
      apiKey: 'unit_test_gemini_key_value',
      modelId: 'gemini-helium',
      clientFactory: () => mockClient,
    });

    await processAnalyzeVideoJob({
      payload: { jobId: vJob._id, workspaceId: vJob.workspaceId, runId },
      attempt: 1,
      storage,
      analyzer,
    });

    // Simulate failed audio branch + proceed so partial-outage state is also checked
    await JobRecordModel.updateOne(
      { _id: aJob._id },
      { $set: { state: 'failed', failureCode: 'PROVIDER_TIMEOUT', failureMessage: 'Timed out' } }
    );
    await AnalysisRunModel.updateOne(
      { _id: runId },
      { $set: { 'stepStates.audioTranscription': 'failed', state: 'partial' } }
    );
    await userA.agent
      .post(`/api/v1/runs/${runId}/proceed`)
      .set('X-CSRF-Token', userA.csrfToken)
      .send({ acknowledgeUncertainChecks: true })
      .expect(200);

    expect(interactionCalls).toBe(2);
    expect(deletedRemoteName).toBe('files/mock_salvage');

    const ev = (await userA.agent.get(`/api/v1/runs/${runId}/evidence`).expect(200))
      .body as RunEvidenceResponse;
    expect(ev.summary.incompleteEvidenceWarnings).toHaveLength(1);
    expect(ev.summary.incompleteEvidenceWarnings[0]).toMatch(/Dropped 1 model observation/i);
    expect(ev.observations.filter((o) => o.source !== 'ffprobe')).toHaveLength(1);
    expect(ev.observations.find((o) => o.source === 'gemini_visual')?.startMs).toBe(500);
    expect(ev.run.uncertainChecksFlagged).toBe(true);
  });
});
