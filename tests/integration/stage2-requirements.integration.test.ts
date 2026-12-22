import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  BriefRequirementsResponse,
  BriefResponse,
  CampaignResponse,
  EnqueueExtractionResponse,
  JobResponse,
} from '@retake/contracts';
import {
  AuthService,
  BriefRevisionModel,
  CampaignModel,
  connectMongo,
  disconnectMongo,
  JobRecordModel,
  LocalPrivateStorageAdapter,
  RequirementModel,
  runAllMigrations,
  type JobRecordDoc,
} from '@retake/domain';
import { processExtractRequirementsJob } from '@retake/worker/jobs/extract-requirements.processor';
import {
  FixtureRequirementsExtractor,
  type FixtureScenario,
} from '@retake/worker/providers/fixture-requirements-extractor';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { loadConfig } from '../../apps/api/src/config/env';
import type { ExtractionDispatcher } from '../../apps/api/src/queues/extraction-dispatcher';
import { MINTO_BRIEF_TEXT } from '../fixtures/briefs/build-fixtures';

describe('Stage 2 Requirements Extraction & Confirmation API integration', () => {
  jest.setTimeout(120_000);

  let replSet: MongoMemoryReplSet;
  let storageDir: string;
  let config: ReturnType<typeof loadConfig>;
  let currentScenario: FixtureScenario = 'default';
  let runQueuedJobsInline = true;
  let pendingTasks: Array<Promise<unknown>> = [];
  let app: ReturnType<typeof createApp>;

  const testDispatcher: ExtractionDispatcher = {
    async enqueueExtractRequirements(job: JobRecordDoc) {
      if (!runQueuedJobsInline) {
        return;
      }
      const task = (async () => {
        const extractor = new FixtureRequirementsExtractor(currentScenario);
        for (let attempt = 1; attempt <= job.maxAttempts; attempt += 1) {
          try {
            await processExtractRequirementsJob({
              payload: {
                jobId: job._id,
                workspaceId: job.workspaceId,
                briefId: job.resourceId,
              },
              attempt,
              extractor,
            });
            return;
          } catch {
            if (attempt >= job.maxAttempts) {
              return;
            }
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

  async function createCampaignAndBrief(
    agent: ReturnType<typeof request.agent>,
    csrfToken: string,
    text: string,
    cookie?: string
  ) {
    const campReq = agent
      .post('/api/v1/campaigns')
      .set('X-CSRF-Token', csrfToken)
      .send({ title: 'Minto Stage 2', brandName: 'Minto' });
    if (cookie) campReq.set('Cookie', cookie);
    const campRes = await campReq.expect(201);
    const campaignId = (campRes.body as CampaignResponse).campaign.id;

    const briefReq = agent
      .post(`/api/v1/campaigns/${campaignId}/briefs`)
      .set('X-CSRF-Token', csrfToken)
      .send({ sourceType: 'paste', text });
    if (cookie) briefReq.set('Cookie', cookie);
    const briefRes = await briefReq.expect(201);

    return {
      campaignId,
      brief: (briefRes.body as BriefResponse).brief,
    };
  }

  async function initDevAgent() {
    const agent = request.agent(app);
    const sessionRes = await agent.post('/api/v1/auth/dev-session').expect(201);
    return {
      agent,
      csrfToken: sessionRes.body.csrfToken as string,
      workspaceId: sessionRes.body.workspace.id as string,
    };
  }

  async function initWorkspaceAgent(label: string) {
    const authService = new AuthService();
    const created = await authService.createWorkspaceUserSession({
      identitySubject: `stage2_user_${label}_${Date.now()}`,
      displayName: `Reviewer ${label}`,
      workspaceName: `Workspace ${label}`,
      role: 'owner',
      isDevUser: true,
    });
    return {
      cookie: `${config.sessionCookieName}=${created.rawSessionToken}`,
      csrfToken: created.session.csrfToken,
      workspaceId: created.session.workspace.id,
    };
  }

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'retake-stage2-storage-'));
    config = loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      EXTRACTION_QUEUE_MODE: 'inline',
      MONGODB_URI: replSet.getUri(),
      LOCAL_STORAGE_DIR: storageDir,
      CORS_ORIGIN: 'http://localhost:5173',
      GROQ_MAX_RETRIES: '1',
    });

    await connectMongo(config.mongodbUri);
    await runAllMigrations();
    app = createApp({
      config,
      storage: new LocalPrivateStorageAdapter(storageDir),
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
    currentScenario = 'default';
    runQueuedJobsInline = true;
    pendingTasks = [];
    await Promise.all([
      CampaignModel.deleteMany({}),
      BriefRevisionModel.deleteMany({}),
      RequirementModel.deleteMany({}),
      JobRecordModel.deleteMany({}),
    ]);
  });

  it('queues extraction, polls job to succeeded, splits rules, enforces strict lt, edits with revision checks, and locks confirmed revision', async () => {
    const { agent, csrfToken } = await initDevAgent();
    const { brief } = await createCampaignAndBrief(agent, csrfToken, MINTO_BRIEF_TEXT);

    const enqueueRes = await agent
      .post(`/api/v1/briefs/${brief.id}/extractions`)
      .set('X-CSRF-Token', csrfToken)
      .expect(202);

    const enqueued = enqueueRes.body as EnqueueExtractionResponse;
    expect(enqueued.statusUrl).toBe(`/api/v1/jobs/${enqueued.job.id}`);

    await flushWorkerQueue();

    const jobRes = await agent.get(`/api/v1/jobs/${enqueued.job.id}`).expect(200);
    expect((jobRes.body as JobResponse).job.state).toBe('succeeded');

    const reqsRes = await agent
      .get(`/api/v1/briefs/${brief.id}/requirements`)
      .expect(200);
    const loaded = reqsRes.body as BriefRequirementsResponse;

    expect(loaded.requirements).toHaveLength(5);
    expect(loaded.requirements.every((r) => r.provenance === 'ai')).toBe(true);
    expect(loaded.requirements.every((r) => r.quoteVerified)).toBe(true);

    const durationRule = loaded.requirements.find((r) => r.category === 'duration');
    expect(durationRule).toBeDefined();
    expect(durationRule?.operator).toBe('lt');
    expect(durationRule?.expectedValue).toBe(45000);
    expect(durationRule?.expectedUnit).toBe('ms');

    // Edit an AI row, reorder, and add a human row (even if spoofing provenance: 'ai')
    const reordered = [
      {
        ...loaded.requirements[1]!,
        rule: 'Say the discount code SAVE20 clearly aloud.',
      },
      loaded.requirements[0]!,
      ...loaded.requirements.slice(2),
      {
        label: 'Caption hashtag',
        rule: 'Include #MintoPartner in post caption.',
        sourceQuote: null,
        sourceLocator: null,
        category: 'posting_metadata' as const,
        modality: 'off_video' as const,
        priority: 'mandatory' as const,
        verificationMode: 'manual_off_video' as const,
        expectedValue: '#MintoPartner',
        expectedUnit: 'text' as const,
        operator: 'contains' as const,
        provenance: 'ai' as const,
      },
    ];

    const patchRes = await agent
      .patch(`/api/v1/briefs/${brief.id}/requirements`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        expectedRevision: loaded.brief.requirementsRevision,
        requirements: reordered,
      })
      .expect(200);

    const patched = patchRes.body as BriefRequirementsResponse;
    expect(patched.brief.requirementsRevision).toBe(loaded.brief.requirementsRevision + 1);
    expect(patched.requirements[0]?.provenance).toBe('ai_edited');
    expect(patched.requirements[1]?.provenance).toBe('ai');
    expect(patched.requirements[5]?.provenance).toBe('human');

    // Stale expectedRevision returns 409 REVISION_CONFLICT
    const stalePatch = await agent
      .patch(`/api/v1/briefs/${brief.id}/requirements`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        expectedRevision: loaded.brief.requirementsRevision,
        requirements: reordered,
      })
      .expect(409);
    expect(stalePatch.body.error.code).toBe('REVISION_CONFLICT');

    // Confirm snapshot
    const confirmRes = await agent
      .post(`/api/v1/briefs/${brief.id}/confirm`)
      .set('X-CSRF-Token', csrfToken)
      .send({ expectedRevision: patched.brief.requirementsRevision })
      .expect(200);

    const confirmed = confirmRes.body as BriefRequirementsResponse;
    expect(confirmed.brief.status).toBe('confirmed');
    expect(confirmed.brief.confirmedAt).toBeTruthy();

    // Confirmed revision stays immutable
    const editAfterConfirm = await agent
      .patch(`/api/v1/briefs/${brief.id}/requirements`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        expectedRevision: confirmed.brief.requirementsRevision,
        requirements: reordered,
      })
      .expect(409);
    expect(editAfterConfirm.body.error.code).toBe('BRIEF_ALREADY_CONFIRMED');

    const extractAfterConfirm = await agent
      .post(`/api/v1/briefs/${brief.id}/extractions`)
      .set('X-CSRF-Token', csrfToken)
      .expect(409);
    expect(extractAfterConfirm.body.error.code).toBe('BRIEF_ALREADY_CONFIRMED');
  });

  it('rejects confirmation when 0 requirements exist', async () => {
    const { agent, csrfToken } = await initDevAgent();
    const { brief } = await createCampaignAndBrief(agent, csrfToken, MINTO_BRIEF_TEXT);

    const emptyConfirm = await agent
      .post(`/api/v1/briefs/${brief.id}/confirm`)
      .set('X-CSRF-Token', csrfToken)
      .send({})
      .expect(422);
    expect(emptyConfirm.body.error.code).toBe('REQUIREMENTS_EMPTY');
  });

  it('surfaces conflicting discount codes, blocks confirm until resolved, and flags missing quotes', async () => {
    const { agent, csrfToken } = await initDevAgent();
    const conflictingBrief =
      'Say SAVE20 aloud.\n\nDisplay SAVE15 on screen.\n\nKeep the ad under 45 seconds.';
    const { brief } = await createCampaignAndBrief(agent, csrfToken, conflictingBrief);

    currentScenario = 'missing_quote';
    await agent
      .post(`/api/v1/briefs/${brief.id}/extractions`)
      .set('X-CSRF-Token', csrfToken)
      .expect(202);
    await flushWorkerQueue();

    const reqsRes = await agent
      .get(`/api/v1/briefs/${brief.id}/requirements`)
      .expect(200);
    const loaded = reqsRes.body as BriefRequirementsResponse;

    expect(loaded.requirements[0]?.quoteVerified).toBe(false);
    expect(loaded.requirements[0]?.verificationWarning).toBe('QUOTE_NOT_FOUND');
    expect(loaded.conflicts).toHaveLength(1);
    expect(loaded.conflicts[0]?.status).toBe('unresolved');

    const blockedConfirm = await agent
      .post(`/api/v1/briefs/${brief.id}/confirm`)
      .set('X-CSRF-Token', csrfToken)
      .send({})
      .expect(422);
    expect(blockedConfirm.body.error.code).toBe('CONFLICTS_UNRESOLVED');

    // Resolve conflict and confirm
    const patchRes = await agent
      .patch(`/api/v1/briefs/${brief.id}/requirements`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        expectedRevision: loaded.brief.requirementsRevision,
        requirements: loaded.requirements,
        conflicts: [
          {
            id: loaded.conflicts[0]!.id,
            status: 'resolved',
            resolutionNote: 'Confirmed with client: SAVE20 is the active code.',
          },
        ],
      })
      .expect(200);

    const confirmRes = await agent
      .post(`/api/v1/briefs/${brief.id}/confirm`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        expectedRevision: (patchRes.body as BriefRequirementsResponse).brief.requirementsRevision,
      })
      .expect(200);
    expect((confirmRes.body as BriefRequirementsResponse).brief.status).toBe('confirmed');
  });

  it('handles provider timeouts gracefully and allows manual requirement entry to confirm', async () => {
    const { agent, csrfToken } = await initDevAgent();
    const { brief } = await createCampaignAndBrief(agent, csrfToken, MINTO_BRIEF_TEXT);

    currentScenario = 'timeout';
    const enqueueRes = await agent
      .post(`/api/v1/briefs/${brief.id}/extractions`)
      .set('X-CSRF-Token', csrfToken)
      .expect(202);
    await flushWorkerQueue();

    const jobId = (enqueueRes.body as EnqueueExtractionResponse).job.id;
    const jobRes = await agent.get(`/api/v1/jobs/${jobId}`).expect(200);
    const job = (jobRes.body as JobResponse).job;
    expect(job.state).toBe('failed');
    expect(job.failureCode).toBe('PROVIDER_TIMEOUT');
    expect(job.retryable).toBe(true);

    // Reviewer continues manually
    const manualPatch = await agent
      .patch(`/api/v1/briefs/${brief.id}/requirements`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        expectedRevision: 0,
        requirements: [
          {
            label: 'Manual duration limit',
            rule: 'Keep ad under 45 seconds.',
            sourceQuote: 'Keep the ad under 45 seconds.',
            sourceLocator: null,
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

    const confirmRes = await agent
      .post(`/api/v1/briefs/${brief.id}/confirm`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        expectedRevision: (manualPatch.body as BriefRequirementsResponse).brief.requirementsRevision,
      })
      .expect(200);
    expect((confirmRes.body as BriefRequirementsResponse).brief.status).toBe('confirmed');
  });

  it('deduplicates active extraction jobs and enforces workspace isolation on jobs and requirements', async () => {
    const wsA = await initWorkspaceAgent('A');
    const wsB = await initWorkspaceAgent('B');

    runQueuedJobsInline = false;
    const agent = request.agent(app);
    const { brief } = await createCampaignAndBrief(
      agent,
      wsA.csrfToken,
      MINTO_BRIEF_TEXT,
      wsA.cookie
    );

    const firstEnqueue = await request(app)
      .post(`/api/v1/briefs/${brief.id}/extractions`)
      .set('Cookie', wsA.cookie)
      .set('X-CSRF-Token', wsA.csrfToken)
      .expect(202);
    const secondEnqueue = await request(app)
      .post(`/api/v1/briefs/${brief.id}/extractions`)
      .set('Cookie', wsA.cookie)
      .set('X-CSRF-Token', wsA.csrfToken)
      .expect(202);

    const jobId = (firstEnqueue.body as EnqueueExtractionResponse).job.id;
    expect((secondEnqueue.body as EnqueueExtractionResponse).job.id).toBe(jobId);

    // Workspace B cannot view job, view requirements, edit, extract, or confirm Workspace A's brief
    await request(app)
      .get(`/api/v1/jobs/${jobId}`)
      .set('Cookie', wsB.cookie)
      .expect(404);

    await request(app)
      .get(`/api/v1/briefs/${brief.id}/requirements`)
      .set('Cookie', wsB.cookie)
      .expect(404);

    await request(app)
      .post(`/api/v1/briefs/${brief.id}/extractions`)
      .set('Cookie', wsB.cookie)
      .set('X-CSRF-Token', wsB.csrfToken)
      .expect(404);

    await request(app)
      .patch(`/api/v1/briefs/${brief.id}/requirements`)
      .set('Cookie', wsB.cookie)
      .set('X-CSRF-Token', wsB.csrfToken)
      .send({ expectedRevision: 0, requirements: [] })
      .expect(404);

    await request(app)
      .post(`/api/v1/briefs/${brief.id}/confirm`)
      .set('Cookie', wsB.cookie)
      .set('X-CSRF-Token', wsB.csrfToken)
      .send({})
      .expect(404);
  });
});
