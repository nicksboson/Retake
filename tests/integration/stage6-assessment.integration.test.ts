import {mailPart} from '../mail-part';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {processExtractRequirementsJob} from '../../apps/worker/src/jobs/extract-requirements.processor';
import {FixtureRequirementsExtractor} from '../../apps/worker/src/providers/fixture-requirements-extractor';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  AnalysisRunResponse,
  CampaignResponse,
  GetRunFindingsResponse,
  InitVideoUploadResponse,
  OverrideFindingResponse,
} from '@retake/contracts';
import {
  SinkModel,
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
  type JobRecordDoc,
} from '@retake/domain';
import type { Express } from 'express';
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
import { generateDelayedAudioMp4Buffer } from '../fixtures/media/build-media-fixtures';

jest.setTimeout(90_000);

describe('Stage 6 integration: deterministic + GPT OSS multi-chunk assessment, omitted-subset retry, overrides & re-analysis immutability', () => {
  let replSet: MongoMemoryReplSet;
  let storageDir: string;
  let storage: LocalPrivateStorageAdapter;
  let config: AppConfig;
  let app: Express;

  let validationJobs: JobRecordDoc[] = [];
  let analyzeVideoJobs: JobRecordDoc[] = [];
  let transcribeAudioJobs: JobRecordDoc[] = [];
  let assessmentJobs: JobRecordDoc[] = [];

  const testDispatcher: ExtractionDispatcher = {
    async enqueueExtractRequirements(job) {
      setTimeout(()=>void processExtractRequirementsJob({
        payload:{jobId:job._id,workspaceId:job.workspaceId,briefId:job.resourceId},
        attempt:1,extractor:new FixtureRequirementsExtractor()
      }),400)
    },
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

  async function initDevAgent(devSubject = 'stage6_reviewer_a', workspaceName = 'Stage 6 WS A') {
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

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'retake-stage6-int-'));
    storage = new LocalPrivateStorageAdapter(storageDir);
    config = loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      EXTRACTION_QUEUE_MODE: 'inline',
      STORAGE_DRIVER: 'local',
      MONGODB_URI: replSet.getUri(),
      LOCAL_STORAGE_DIR: storageDir,
      STORAGE_SIGNING_SECRET: 'stage6_test_signing_secret_123456',
      CORS_ORIGIN: 'http://localhost:5173',
      GEMINI_MODEL_ID: 'gemini-helium',
      WHISPER_MODEL_ID: 'whisper-large-v3',
      GROQ_MODEL_ID: 'openai/gpt-oss-120b',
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
    assessmentJobs = [];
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
    ]);
  });

  it('executes multi-chunk collection across long evidence, retries omitted subset once, preserves original verdict across overrides, enforces workspace isolation, and isolates re-analysis runs after contradictory brief edits', async () => {
    const userA = await initDevAgent();
    const wsB = await new AuthService().createWorkspaceUserSession({
      identitySubject: `stage6_b_${Date.now()}`,
      displayName: 'Reviewer B',
      workspaceName: 'Workspace B',
      role: 'owner',
      isDevUser: true,
    });
    const wsBCookie = `${config.sessionCookieName}=${wsB.rawSessionToken}`;

    // Create 5-second portrait MP4 (>= 4s threshold test)
    const mp4Buf = await generateDelayedAudioMp4Buffer({
      width: 360,
      height: 640,
      videoDurationSec: 5,
      audioDelaySec: 0.2,
      audioDurationSec: 2,
    });

    const cmpRes = await userA.agent
      .post('/api/v1/campaigns')
      .set('X-CSRF-Token', userA.csrfToken)
      .send({ title: 'Minto Stage 6', brandName: 'Minto' })
      .expect(201);
    const campaignId = (cmpRes.body as CampaignResponse).campaign.id;

    // Brief Rev 1: deterministic < 5s (fails at ~5000ms!), visual bottle, spoken SAVE20
    const brief1Res = await userA.agent
      .post(`/api/v1/campaigns/${campaignId}/briefs`)
      .set('X-CSRF-Token', userA.csrfToken)
      .send({
        sourceType: 'paste',
        text: 'Video under 5000 ms. Show Minto bottle twice. Speak SAVE20 aloud.',
      })
      .expect(201);
    const brief1Id = brief1Res.body.brief.id as string;

    const patched1 = await userA.agent
      .patch(`/api/v1/briefs/${brief1Id}/requirements`)
      .set('X-CSRF-Token', userA.csrfToken)
      .send({
        expectedRevision: 0,
        requirements: [
          {
            label: 'Under 5000 ms duration',
            rule: 'Video duration must be strictly less than 5000 ms',
            sourceQuote: 'Video under 5000 ms.',
            sourceLocator: 'p_1',
            category: 'duration',
            modality: 'metadata',
            priority: 'mandatory',
            verificationMode: 'deterministic',
            expectedValue: 5000,
            expectedUnit: 'ms',
            operator: 'lt',
          },
          {
            label: 'Show Minto bottle',
            rule: 'Show the Minto bottle clearly in frame',
            sourceQuote: 'Show Minto bottle twice.',
            sourceLocator: 'p_1',
            category: 'visual',
            modality: 'visual',
            priority: 'mandatory',
            verificationMode: 'semantic',
            expectedValue: null,
            expectedUnit: null,
            operator: 'present',
          },
          {
            label: 'Speak SAVE20 aloud',
            rule: 'Creator speaks SAVE20 aloud',
            sourceQuote: 'Speak SAVE20 aloud.',
            sourceLocator: 'p_1',
            category: 'spoken_claim',
            modality: 'audio',
            priority: 'recommended',
            verificationMode: 'semantic',
            expectedValue: 'SAVE20',
            expectedUnit: 'text',
            operator: 'contains',
          },
        ],
      })
      .expect(200);
    const reqsRev1 = patched1.body.requirements as Array<{ id: string; label: string }>;
    const reqBottleId = reqsRev1[1]!.id;
    const reqSpeakId = reqsRev1[2]!.id;

    await userA.agent
      .post(`/api/v1/briefs/${brief1Id}/confirm`)
      .set('X-CSRF-Token', userA.csrfToken)
      .send({ expectedRevision: 1 })
      .expect(200);

    const initRes = await userA.agent
      .post(`/api/v1/campaigns/${campaignId}/videos/init`)
      .set('X-CSRF-Token', userA.csrfToken)
      .send({
        filename: 'minto-stage6.mp4',
        contentType: 'video/mp4',
        declaredSizeBytes: mp4Buf.length,
      })
      .expect(201);
    const initBody = initRes.body as InitVideoUploadResponse;
    await userA.agent
      .put(initBody.upload.url)
      .set('Content-Type', 'video/mp4')
      .send(mp4Buf)
      .expect(200);
    await userA.agent
      .post(`/api/v1/videos/${initBody.video.id}/complete`)
      .set('X-CSRF-Token', userA.csrfToken)
      .send({})
      .expect(202);
    const valJob = validationJobs.shift()!;
    await processValidateVideoJob({
      payload: { jobId: valJob._id, workspaceId: valJob.workspaceId, videoId: valJob.resourceId },
      attempt: 1,
      storage,
    });

    // Start Run 1
    const run1Res = await userA.agent
      .post(`/api/v1/videos/${initBody.video.id}/runs`)
      .set('X-CSRF-Token', userA.csrfToken)
      .send({ briefId: brief1Id })
      .expect(201);
    const run1Id = (run1Res.body as AnalysisRunResponse).run.id;
    const vJob = analyzeVideoJobs.shift()!;
    const aJob = transcribeAudioJobs.shift()!;

    // Seed multi-chunk long evidence (> maxContextChars threshold in our test assessor):
    // early frames have filler, later chunk has second Minto bottle occurrence + SAVE20 audio
    const analyzer: VideoAnalyzerProvider = {
      modelId: 'mock/gemini-helium',
      promptVersion: 'video_obs_v1',
      async analyzeVideo() {
        return {
          modelId: 'mock/gemini-helium',
          promptVersion: 'video_obs_v1',
          analysis: {
            summary: 'Intro clip under 5 seconds with Minto bottle shown twice.',
            observations: [
              {
                source: 'gemini_visual',
                modality: 'visual',
                startMs: 100,
                endMs: 900,
                rawStartSec: 0.1,
                rawEndSec: 0.9,
                content: 'Opening shot holds Minto bottle upright ' + 'A'.repeat(1400),
                verbatimText: null,
                uncertainty: null,
              },
              {
                source: 'gemini_visual',
                modality: 'visual',
                startMs: 1500,
                endMs: 2500,
                rawStartSec: 1.5,
                rawEndSec: 2.5,
                content: 'Creator pans across table background ' + 'B'.repeat(1400),
                verbatimText: null,
                uncertainty: null,
              },
              {
                source: 'gemini_visual',
                modality: 'visual',
                startMs: 3200,
                endMs: 4200,
                rawStartSec: 3.2,
                rawEndSec: 4.2,
                content: 'Closing frame displays Minto bottle closeup',
                verbatimText: null,
                uncertainty: null,
              },
            ],
            coverageLimitations: [],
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
              text: 'Use code SAVE20 right now',
              no_speech_prob: 0.01,
              avg_logprob: -0.1,
            },
          ],
          words: [],
        };
      },
    };

    // Execute Stage 4 branches with auto-enqueue callback for Stage 6
    await Promise.all([
      processAnalyzeVideoJob({
        payload: { jobId: vJob._id, workspaceId: vJob.workspaceId, runId: run1Id },
        attempt: 1,
        storage,
        analyzer,
        enqueueAssessRequirements: (job) => testDispatcher.enqueueAssessRequirements!(job),
      }),
      processTranscribeAudioJob({
        payload: { jobId: aJob._id, workspaceId: aJob.workspaceId, runId: run1Id },
        attempt: 1,
        storage,
        transcriber,
        enqueueAssessRequirements: (job) => testDispatcher.enqueueAssessRequirements!(job),
      }),
    ]);

    // Exactly ONE assessment job auto-dispatched even though both branches finished concurrently!
    expect(assessmentJobs).toHaveLength(1);
    const assessJob1 = assessmentJobs.shift()!;

    // Capture exact stored evidence IDs so mock Groq cites valid server IDs across chunks
    const evidenceRepo = new EvidenceRepository();
    const storedObs = await evidenceRepo.listObservationsByRun(userA.workspaceId, run1Id);
    const storedSegs = await evidenceRepo.listTranscriptSegmentsByRun(userA.workspaceId, run1Id);
    const bottleEv1 = storedObs.find((o) => o.startMs === 100)!.evidenceId;
    const bottleEv2 = storedObs.find((o) => o.startMs === 3200)!.evidenceId;
    const whisperEv = storedSegs[0]!.evidenceId;

    // Mock Groq client exercising:
    // - Pass 1..N: chunk collection (maxContextChars = 400 forces >1 chunk!)
    // - Synthesis pass 1: omits `reqSpeakId` intentionally -> triggers single subset retry!
    // - Synthesis subset retry: returns `reqSpeakId` cleanly!
    const callKinds: string[] = [];
    const mockGroq = {
      chat: {
        completions: {
          create: async (body: {
            response_format: { json_schema: { name: string } };
            messages: Array<{ role: string; content: string }>;
          }) => {
            const schemaName = body.response_format.json_schema.name;
            const userPrompt = body.messages[1]?.content ?? '';
            callKinds.push(schemaName);

            if (schemaName === 'assessment_chunk_collection_v1') {
              const matchedBottleIds: string[] = [];
              const matchedSpeakIds: string[] = [];
              if (userPrompt.includes(bottleEv1)) matchedBottleIds.push(bottleEv1);
              if (userPrompt.includes(bottleEv2)) matchedBottleIds.push(bottleEv2);
              if (userPrompt.includes(whisperEv)) matchedSpeakIds.push(whisperEv);
              return {
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        candidates: [
                          {
                            requirementId: reqBottleId,
                            matchedEvidenceIds: matchedBottleIds,
                            chunkNotes: matchedBottleIds.length > 0 ? 'Bottle spotted' : '',
                          },
                          {
                            requirementId: reqSpeakId,
                            matchedEvidenceIds: matchedSpeakIds,
                            chunkNotes: matchedSpeakIds.length > 0 ? 'SAVE20 spoken' : '',
                          },
                        ],
                      }),
                    },
                  },
                ],
              };
            }

            if (userPrompt.includes('CORRECTION REQUIRED:')) {
              return {
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        assessments: [
                          {
                            requirementId: reqSpeakId,
                            verdict: 'satisfied',
                            confidence: 'high',
                            rationale: 'Whisper transcript confirmed SAVE20 spoken.',
                            evidenceIds: [whisperEv],
                            suggestedFix: null,
                            notDetectedOnly: false,
                          },
                        ],
                      }),
                    },
                  },
                ],
              };
            }

            // First synthesis omits reqSpeakId intentionally
            return {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      assessments: [
                        {
                          requirementId: reqBottleId,
                          verdict: 'satisfied',
                          confidence: 'high',
                          rationale: 'Minto bottle appeared in opening and closing shots.',
                          evidenceIds: [bottleEv1, bottleEv2],
                          suggestedFix: null,
                          notDetectedOnly: false,
                        },
                      ],
                    }),
                  },
                },
              ],
            };
          },
        },
      },
    } as unknown as Groq;

    const assessor1 = new GroqRequirementsAssessor({
      apiKey: 'test_groq_key_stage6',
      maxContextChars: 400, // Forces multi-chunk collection pass!
      clientFactory: () => mockGroq,
    });

    await processAssessRequirementsJob({
      payload: { jobId: assessJob1._id, workspaceId: assessJob1.workspaceId, runId: run1Id },
      attempt: 1,
      assessor: assessor1,
    });

    // Multi-chunk calls happened before synthesis + 1 omitted-subset retry
    expect(
      callKinds.filter((k) => k === 'assessment_chunk_collection_v1').length,
    ).toBeGreaterThanOrEqual(2);
    expect(callKinds.filter((k) => k === 'requirements_assessment_v1')).toHaveLength(2);

    const fRes1 = (await userA.agent.get(`/api/v1/runs/${run1Id}/findings`).expect(200))
      .body as GetRunFindingsResponse;
    expect(fRes1.run.stepStates.assessment).toBe('succeeded');
    expect(fRes1.findings).toHaveLength(3);

    const durFinding = fRes1.findings[0]!;
    expect(durFinding.evaluationMode).toBe('deterministic');
    expect(durFinding.verdict).toBe('failed'); // 5000ms fails strictly < 5000ms!
    expect(durFinding.conflictNotice).toMatch(/5,000 ms|under 5s|under 5 sec/i);

    const bottleFinding = fRes1.findings[1]!;
    expect(bottleFinding.verdict).toBe('satisfied');
    expect(bottleFinding.occurrenceCount).toBe(2);
    expect(bottleFinding.evidenceRefs.map((r) => r.startMs)).toEqual([100, 3200]);

    const speakFinding = fRes1.findings[2]!;
    expect(speakFinding.verdict).toBe('satisfied');

    expect(fRes1.summary.mandatoryUnresolvedCount).toBe(1);
    expect(fRes1.summary.scorePercentage).toBe(67);

    if (process.env.REVIEW_E2E) {
      await userA.agent.post('/api/v1/campaigns').set('X-CSRF-Token',userA.csrfToken).send({title:'Disposable campaign'}).expect(201);
      const port = 43117;
      const origin = 'http://127.0.0.1:' + port;
      const server = createApp({
        config: { ...config, devUserSubject: 'stage6_reviewer_a', corsOrigins: [origin], publicOrigin: origin },
        storage,
        extractionDispatcher: testDispatcher,
        serveWebDistDir: path.resolve('apps/web/dist'),
      }).listen(port, '127.0.0.1');
      try {
        await promisify(execFile)(
          process.execPath,
          [
            'tests/review-browser.cjs',
            origin + '/campaigns/' + campaignId + '/runs/' + run1Id + '/review',
          ],
          { timeout: 65000 },
        );
      } finally {
        server.close();
      }
    }
    const notesUrl = '/api/v1/videos/' + initBody.video.id + '/notes';
    const noteInput = {
      clientId: '0c998da5-6a33-4ebf-899b-8bb5abf90510',
      body: 'Private finance',
      startMs: 0,
      endMs: null,
      runId: run1Id,
    };
    const postNote = (input: unknown) =>
      userA.agent
        .post(notesUrl)
        .set('X-CSRF-Token', userA.csrfToken)
        .send(input as object);
    const created = (await postNote(noteInput).expect(201)).body;
    expect((await postNote(noteInput).expect(201)).body).toEqual(created);
    await postNote({ ...noteInput, endMs: 90000 }).expect(422);
    await postNote({ ...noteInput, body: 'Changed' }).expect(409);
    await request(app)
      .get(notesUrl + '?runId=' + run1Id)
      .set('Cookie', wsBCookie)
      .expect(404);
    const patchNote = (input: object) =>
      userA.agent
        .patch('/api/v1/notes/' + created.id)
        .set('X-CSRF-Token', userA.csrfToken)
        .send(input);
    await patchNote({
      expectedRevision: 1,
      visibility: 'creator_facing',
      selectedForDraft: true,
    }).expect(200);
    await patchNote({ expectedRevision: 1, body: 'Stale' }).expect(409);
    await patchNote({ expectedRevision: 2, visibility: 'internal' }).expect(200);
    const getNotes = async () => (await postNote({ seed: true, runId: run1Id }).expect(200)).body;
    expect(await getNotes()).toEqual(await getNotes());
    expect(await getNotes()).toContainEqual(
      expect.objectContaining({
        id: created.id,
        startMs: 0,
        selectedForDraft: false,
        visibility: 'internal',
      }),
    );
    const drafts = '/api/v1/runs/' + run1Id + '/drafts';
    const draftPost = (url: string, body: object) =>
      userA.agent.post(url).set('X-CSRF-Token', userA.csrfToken).send(body);
    await request(app).get(drafts).set('Cookie', wsBCookie).expect(404);
    await userA.agent.get('/api/v1/integrations/gmail/callback?state=bad').expect(403);
    // No request to Google. Validate the authorization URL and deny the local callback.
    const baseMail = { ...config.mail };
    Object.assign(config.mail, {
      configured: true,
      clientId: 'test-client',
      secret: 'test-secret',
      redirect: 'http://localhost:5173/api/v1/integrations/gmail/callback',
      key: Buffer.alloc(32, 7).toString('base64'),
    });
    try {
      const authUrl = new URL(
        (await userA.agent.get('/api/v1/integrations/gmail/start?runId=' + run1Id).expect(302))
          .headers.location!,
      );
      expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
      expect(authUrl.searchParams.get('scope')?.split(' ').sort()).toEqual([
        'email',
        'https://www.googleapis.com/auth/gmail.send',
        'openid',
      ]);
      const denial =
        '/api/v1/integrations/gmail/callback?error=access_denied&state=' +
        authUrl.searchParams.get('state');
      await request(app).get(denial).set('Cookie', wsBCookie).expect(403);
      await userA.agent.get(denial).expect(302);
      await userA.agent.get(denial).expect(403);
    } finally {
      Object.assign(config.mail, baseMail);
    }
    const current = (await userA.agent.get(drafts).expect(200)).body.draft;
    const input = {
      tone: 'friendly',
      selected: [{ id: created.id, revision: 3 }],
      approval: false,
      excludeDisputes: true,
      writer: 'template',
      expectedRevision: current?.revision ?? 0,
    };
    await draftPost(drafts, input).expect(409);
    const shared = (
      await postNote({
        ...noteInput,
        clientId: '1c998da5-6a33-4ebf-899b-8bb5abf90510',
        body: 'Please show SAVE20',
      })
    ).body;
    const url = '/api/v1/notes/' + shared.id;
    const share = (revision: number) =>
      userA.agent
        .patch(url)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({ expectedRevision: revision, visibility: 'creator_facing', selectedForDraft: true });
    await share(1).expect(200);
    input.selected = [{ id: shared.id, revision: 2 }];
    config.mail.groq = 'test-only';
    const groq = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => {
      const payload = JSON.parse(String(options?.body));
      const data = JSON.parse(payload.messages[1].content);
      const result = {
        subject: 'Minto changes',
        greeting: 'Hello',
        groups: data.groups,
        signOff: 'Thanks',
      };
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }] }),
        { headers: { 'Content-Type': 'application/json' } },
      );
    });
    try {
      await draftPost(drafts, { ...input, writer: 'groq' }).expect(201);
      const payload = String(groq.mock.calls[0]?.[1]?.body);
      expect(payload).toContain('Please show SAVE20');
      expect(payload).not.toContain('Private finance');
      expect(payload).not.toContain('recipient');
      expect(payload).not.toContain('startMs');
    } finally {
      groq.mockRestore();
      config.mail.groq = '';
    }

    const view = (await userA.agent.get(drafts)).body;
    expect(view.draft.body).toContain('00:00.000');
    expect(JSON.stringify(view)).not.toContain('Private finance');
    const durl = '/api/v1/drafts/' + view.draft.id;
    const edits = {
      expectedRevision: view.draft.revision,
      recipient: 'test@example.test',
      subject: 'My edits',
      body: 'Final wording SAVE20',
    };
    await userA.agent
      .patch(durl)
      .set('X-CSRF-Token', userA.csrfToken)
      .send({ ...edits, recipient: 'a@a.com\r\nBcc: b@b.com' })
      .expect(400);
    await userA.agent.patch(durl).set('X-CSRF-Token', userA.csrfToken).send(edits).expect(200);
    const approval = {
      expectedRevision: view.draft.revision + 1,
      confirmed: true,
      recipient: edits.recipient,
      sender: view.sender,
    };
    await Promise.all([1, 2].map(() => draftPost(durl + '/send', approval).expect(200)));

    const messages = await SinkModel.find({ _id: view.draft.id + '_' + approval.expectedRevision });
    expect(messages).toHaveLength(1);
    const mime = Buffer.from(messages[0]!.raw!, 'base64url').toString();
    expect(mime).toContain('Subject: My edits');
    expect(mime).toContain('To: test@example.test');
    expect(mime).not.toContain('Private finance');
    expect(mailPart(mime,'plain')).toBe(edits.body);
    expect(mailPart(mime,'html')).toBeTruthy();
    await draftPost(drafts, { ...input, expectedRevision: approval.expectedRevision }).expect(201);
    await userA.agent
      .patch(url)
      .set('X-CSRF-Token', userA.csrfToken)
      .send({ expectedRevision: 2, resolved: true })
      .expect(200);
    await draftPost(durl + '/send', {
      ...approval,
      expectedRevision: approval.expectedRevision + 1,
    }).expect(409);
    await userA.agent
      .delete('/api/v1/integrations/gmail')
      .set('X-CSRF-Token', userA.csrfToken)
      .expect(204);
    // Workspace B blocked from findings, assess, and override
    await request(app).get(`/api/v1/runs/${run1Id}/findings`).set('Cookie', wsBCookie).expect(404);
    await request(app)
      .patch(`/api/v1/findings/${durFinding.id}/override`)
      .set('Cookie', wsBCookie)
      .set('X-CSRF-Token', wsB.session.csrfToken)
      .send({ verdict: 'satisfied', reason: 'Nope' })
      .expect(404);

    // Override deterministic duration finding on Run 1 -> preserves original 'failed'
    const ovRes = (
      await userA.agent
        .patch(`/api/v1/findings/${durFinding.id}/override`)
        .set('X-CSRF-Token', userA.csrfToken)
        .set('Idempotency-Key', 'override_s6_1')
        .send({ verdict: 'satisfied', reason: 'Agency waived 0.1s overrun for cut v1' })
        .expect(200)
    ).body as OverrideFindingResponse;

    expect(ovRes.finding.verdict).toBe('failed');
    expect(ovRes.finding.effectiveVerdict).toBe('satisfied');
    expect(ovRes.finding.override?.reason).toMatch(/Agency waived/i);
    expect(ovRes.summary.mandatoryUnresolvedCount).toBe(0);
    expect(ovRes.summary.scorePercentage).toBe(100);
    expect(ovRes.summary.overriddenCount).toBe(1);

    // Contradictory draft edits -> unconfirmed Brief Rev 2 cannot start a run
    const draft2Res = await userA.agent
      .post(`/api/v1/campaigns/${campaignId}/briefs`)
      .set('X-CSRF-Token', userA.csrfToken)
      .send({ sourceType: 'paste', text: 'Speak SAVE30 aloud instead of SAVE20.' })
      .expect(201);
    const brief2Id = draft2Res.body.brief.id as string;

    await userA.agent
      .patch(`/api/v1/briefs/${brief2Id}/requirements`)
      .set('X-CSRF-Token', userA.csrfToken)
      .send({
        expectedRevision: 0,
        requirements: [
          {
            label: 'Speak SAVE30 aloud',
            rule: 'Creator must speak SAVE30 aloud instead of SAVE20',
            sourceQuote: 'Speak SAVE30 aloud instead of SAVE20.',
            sourceLocator: 'p_1',
            category: 'spoken_claim',
            modality: 'audio',
            priority: 'mandatory',
            verificationMode: 'semantic',
            expectedValue: 'SAVE30',
            expectedUnit: 'text',
            operator: 'contains',
          },
        ],
      })
      .expect(200);

    // Unconfirmed brief rev 2 rejected cleanly
    await userA.agent
      .post(`/api/v1/videos/${initBody.video.id}/runs`)
      .set('X-CSRF-Token', userA.csrfToken)
      .send({ briefId: brief2Id })
      .expect(409);

    // Confirm Brief Rev 2 & launch Run 2
    await userA.agent
      .post(`/api/v1/briefs/${brief2Id}/confirm`)
      .set('X-CSRF-Token', userA.csrfToken)
      .send({ expectedRevision: 1 })
      .expect(200);

    const run2Res = await userA.agent
      .post(`/api/v1/videos/${initBody.video.id}/runs`)
      .set('X-CSRF-Token', userA.csrfToken)
      .send({ briefId: brief2Id })
      .expect(201);
    const run2Id = (run2Res.body as AnalysisRunResponse).run.id;
    const vJob2 = analyzeVideoJobs.shift()!;
    const aJob2 = transcribeAudioJobs.shift()!;

    await Promise.all([
      processAnalyzeVideoJob({
        payload: { jobId: vJob2._id, workspaceId: vJob2.workspaceId, runId: run2Id },
        attempt: 1,
        storage,
        analyzer,
        enqueueAssessRequirements: (job) => testDispatcher.enqueueAssessRequirements!(job),
      }),
      processTranscribeAudioJob({
        payload: { jobId: aJob2._id, workspaceId: aJob2.workspaceId, runId: run2Id },
        attempt: 1,
        storage,
        transcriber,
        enqueueAssessRequirements: (job) => testDispatcher.enqueueAssessRequirements!(job),
      }),
    ]);

    const assessJob2 = assessmentJobs.shift()!;
    const r2Segs = await evidenceRepo.listTranscriptSegmentsByRun(userA.workspaceId, run2Id);
    const r2Req = (await RequirementModel.find({ briefId: brief2Id }).lean())[0]!;
    const mockGroqRun2 = {
      chat: {
        completions: {
          create: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    assessments: [
                      {
                        requirementId: r2Req._id,
                        verdict: 'failed',
                        confidence: 'high',
                        rationale: 'Audio said SAVE20 instead of required SAVE30.',
                        evidenceIds: [r2Segs[0]!.evidenceId],
                        suggestedFix: 'Re-record voiceover with SAVE30.',
                        notDetectedOnly: false,
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        },
      },
    } as unknown as Groq;

    await processAssessRequirementsJob({
      payload: { jobId: assessJob2._id, workspaceId: assessJob2.workspaceId, runId: run2Id },
      attempt: 1,
      assessor: new GroqRequirementsAssessor({
        apiKey: 'test_groq_key_stage6',
        clientFactory: () => mockGroqRun2,
      }),
    });

    // Run 2 fails SAVE30 while Run 1 preserves ALL earlier verdicts & reviewer overrides!
    const fRes2 = (await userA.agent.get(`/api/v1/runs/${run2Id}/findings`).expect(200))
      .body as GetRunFindingsResponse;
    expect(fRes2.findings).toHaveLength(1);
    expect(fRes2.findings[0]?.verdict).toBe('failed');

    const fRes1After = (await userA.agent.get(`/api/v1/runs/${run1Id}/findings`).expect(200))
      .body as GetRunFindingsResponse;
    expect(fRes1After.findings).toHaveLength(3);
    expect(fRes1After.findings[0]?.verdict).toBe('failed');
    expect(fRes1After.findings[0]?.effectiveVerdict).toBe('satisfied');
    expect(fRes1After.findings[0]?.override?.reason).toMatch(/Agency waived/i);
    const endpoint='/api/v1/campaigns/'+campaignId;
    await request(app).delete(endpoint).set('Cookie',wsBCookie).set('X-CSRF-Token',wsB.session.csrfToken).expect(404);
    await userA.agent.delete(endpoint).expect(403);
    const media=await VideoVersionModel.findById(initBody.video.id);
    expect(await storage.exists(media!.storageKey)).toBe(true);
    await userA.agent.delete(endpoint).set('X-CSRF-Token',userA.csrfToken).expect(204);
    expect(await storage.exists(media!.storageKey)).toBe(false);
    await userA.agent.get(endpoint).expect(404);
    await userA.agent.get('/api/v1/briefs/'+brief1Id).expect(404);
    await userA.agent.get('/api/v1/videos/'+initBody.video.id).expect(404);
    await userA.agent.get(drafts).expect(404);
    expect(await FindingModel.countDocuments({campaignId})).toBe(0);
    expect(await AnalysisRunModel.countDocuments({campaignId})).toBe(0);
    expect(await SinkModel.countDocuments()).toBe(0);
    await userA.agent.delete(endpoint).set('X-CSRF-Token',userA.csrfToken).expect(404);
  });
});
