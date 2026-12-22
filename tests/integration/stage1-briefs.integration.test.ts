import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BriefResponse, CampaignListResponse, CampaignResponse, ExtractedBriefPreview } from '@retake/contracts';
import {
  AuthService,
  BriefRevisionModel,
  CampaignModel,
  connectMongo,
  disconnectMongo,
  LocalPrivateStorageAdapter,
  runStage1Migrations,
} from '@retake/domain';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { loadConfig } from '../../apps/api/src/config/env';
import {
  createDocxBuffer,
  createEncryptedPdfBuffer,
  createScannedEmptyPdfBuffer,
  createSearchablePdfBuffer,
  MINTO_BRIEF_TEXT,
} from '../fixtures/briefs/build-fixtures';

describe('Stage 1 Brief Intake API integration', () => {
  jest.setTimeout(120_000);

  let replSet: MongoMemoryReplSet;
  let storageDir: string;
  let storage: LocalPrivateStorageAdapter;
  let app: ReturnType<typeof createApp>;
  let config: ReturnType<typeof loadConfig>;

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
      identitySubject: `test_user_${label}_${Date.now()}`,
      displayName: `Reviewer ${label}`,
      workspaceName: `Workspace ${label}`,
      role: 'owner',
      isDevUser: true,
    });
    const agent = request.agent(app);
    return {
      agent,
      cookieHeader: `${config.sessionCookieName}=${created.rawSessionToken}`,
      csrfToken: created.session.csrfToken,
      workspaceId: created.session.workspace.id,
    };
  }

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'retake-stage1-storage-'));
    storage = new LocalPrivateStorageAdapter(storageDir);
    config = loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      EXTRACTION_QUEUE_MODE: 'inline',
      MONGODB_URI: replSet.getUri(),
      LOCAL_STORAGE_DIR: storageDir,
      BRIEF_MAX_FILE_BYTES: String(256 * 1024),
      CORS_ORIGIN: 'http://localhost:5173',
    });

    await connectMongo(config.mongodbUri);
    await runStage1Migrations();
    app = createApp({ config, storage });
  }, 300_000);

  afterAll(async () => {
    await disconnectMongo();
    await replSet.stop();
    await fs.rm(storageDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await Promise.all([
      CampaignModel.deleteMany({}),
      BriefRevisionModel.deleteMany({}),
    ]);
  });

  it('reports database health and enforces authentication + CSRF protection', async () => {
    const health = await request(app).get('/api/v1/health').expect(200);
    expect(health.body.ok).toBe(true);
    expect(health.body.db).toBe('connected');

    const unauth = await request(app).get('/api/v1/campaigns').expect(401);
    expect(unauth.body.error.code).toBe('UNAUTHENTICATED');

    const { agent } = await initDevAgent();
    const missingCsrf = await agent
      .post('/api/v1/campaigns')
      .send({ title: 'No CSRF' })
      .expect(403);
    expect(missingCsrf.body.error.code).toBe('CSRF_INVALID');
  });

  it('persists pasted campaign briefs and survives reload', async () => {
    const { agent, csrfToken } = await initDevAgent();

    const campaignRes = await agent
      .post('/api/v1/campaigns')
      .set('X-CSRF-Token', csrfToken)
      .send({ title: 'Minto Launch', brandName: 'Minto' })
      .expect(201);

    const createdCampaign = (campaignRes.body as CampaignResponse).campaign;
    expect(createdCampaign.title).toBe('Minto Launch');
    expect(createdCampaign.brandName).toBe('Minto');

    const briefRes = await agent
      .post(`/api/v1/campaigns/${createdCampaign.id}/briefs`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        sourceType: 'paste',
        text: MINTO_BRIEF_TEXT,
      })
      .expect(201);

    const savedBrief = (briefRes.body as BriefResponse).brief;
    expect(savedBrief.revision).toBe(1);
    expect(savedBrief.sourceType).toBe('paste');
    expect(savedBrief.status).toBe('draft');
    expect(savedBrief.isEdited).toBe(false);
    expect(savedBrief.text).toBe(MINTO_BRIEF_TEXT);

    const reloadedCampaign = await agent
      .get(`/api/v1/campaigns/${createdCampaign.id}`)
      .expect(200);
    expect((reloadedCampaign.body as CampaignResponse).campaign.currentBriefId).toBe(
      savedBrief.id
    );

    const reloadedBrief = await agent
      .get(`/api/v1/briefs/${savedBrief.id}`)
      .expect(200);
    expect((reloadedBrief.body as BriefResponse).brief.text).toBe(MINTO_BRIEF_TEXT);
  });

  it('extracts PDF, keeps original and edited text distinct, stores private file, and survives reload', async () => {
    const { agent, csrfToken, workspaceId } = await initDevAgent();

    const pdfBuf = await createSearchablePdfBuffer([
      ['Show the Minto bottle in the first three seconds.', 'Say SAVE20 aloud.'],
      ['Display SAVE20 on screen.', "End with 'Shop today'."],
    ]);

    const extractRes = await agent
      .post('/api/v1/briefs/extract')
      .set('X-CSRF-Token', csrfToken)
      .attach('file', pdfBuf, {
        filename: 'minto-brief.pdf',
        contentType: 'application/pdf',
      })
      .expect(200);

    const preview = extractRes.body as ExtractedBriefPreview;
    expect(preview.sourceType).toBe('pdf');
    expect(preview.pageCount).toBe(2);
    expect(preview.paragraphs.length).toBeGreaterThanOrEqual(2);
    expect(preview.originalText).toContain('Say SAVE20 aloud.');

    const campaignRes = await agent
      .post('/api/v1/campaigns')
      .set('X-CSRF-Token', csrfToken)
      .send({ title: 'Minto PDF Campaign', brandName: 'Minto' })
      .expect(201);
    const campaignId = (campaignRes.body as CampaignResponse).campaign.id;

    const editedText = `${preview.originalText}\n\nKeep the ad under 45 seconds.`;
    const saveRes = await agent
      .post(`/api/v1/campaigns/${campaignId}/briefs`)
      .set('X-CSRF-Token', csrfToken)
      .send({
        sourceType: 'staged_upload',
        stagedUploadId: preview.stagedUploadId,
        text: editedText,
      })
      .expect(201);

    const saved = (saveRes.body as BriefResponse).brief;
    expect(saved.isEdited).toBe(true);
    expect(saved.originalText).toBe(preview.originalText);
    expect(saved.text).toBe(editedText);
    expect(saved.pageCount).toBe(2);
    expect('storageKey' in saved).toBe(false);

    const storedDoc = await BriefRevisionModel.findById(saved.id).lean();
    expect(storedDoc?.storageKey).toBeTruthy();
    expect(await storage.exists(storedDoc!.storageKey!)).toBe(true);

    const stagedKey = `workspaces/${workspaceId}/staged/${preview.stagedUploadId}/minto-brief.pdf`;
    expect(await storage.exists(stagedKey)).toBe(false);

    const fetched = await agent.get(`/api/v1/briefs/${saved.id}`).expect(200);
    const fetchedBrief = (fetched.body as BriefResponse).brief;
    expect(fetchedBrief.originalText).toBe(preview.originalText);
    expect(fetchedBrief.text).toBe(editedText);
    expect(fetchedBrief.paragraphs.some((p) => p.pageNumber === 2)).toBe(true);
  });

  it('supports direct DOCX and UTF-8 TXT uploads and discards abandoned staged uploads', async () => {
    const { agent, csrfToken } = await initDevAgent();

    const campaignRes = await agent
      .post('/api/v1/campaigns')
      .set('X-CSRF-Token', csrfToken)
      .send({ title: 'Minto Multi-format' })
      .expect(201);
    const campaignId = (campaignRes.body as CampaignResponse).campaign.id;

    const docxBuf = await createDocxBuffer(['Say SAVE20 aloud.', 'Keep the ad under 45 seconds.']);
    const docxSave = await agent
      .post(`/api/v1/campaigns/${campaignId}/briefs`)
      .set('X-CSRF-Token', csrfToken)
      .attach('file', docxBuf, {
        filename: 'minto.docx',
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      })
      .expect(201);
    expect((docxSave.body as BriefResponse).brief.revision).toBe(1);
    expect((docxSave.body as BriefResponse).brief.sourceType).toBe('docx');

    const txtSave = await agent
      .post(`/api/v1/campaigns/${campaignId}/briefs`)
      .set('X-CSRF-Token', csrfToken)
      .attach('file', Buffer.from(MINTO_BRIEF_TEXT, 'utf8'), {
        filename: 'minto.txt',
        contentType: 'text/plain',
      })
      .expect(201);
    expect((txtSave.body as BriefResponse).brief.revision).toBe(2);
    expect((txtSave.body as BriefResponse).brief.sourceType).toBe('txt');

    // Stage and discard
    const extractRes = await agent
      .post('/api/v1/briefs/extract')
      .set('X-CSRF-Token', csrfToken)
      .attach('file', Buffer.from('Temporary brief', 'utf8'), {
        filename: 'temp.txt',
        contentType: 'text/plain',
      })
      .expect(200);
    const stagedId = (extractRes.body as ExtractedBriefPreview).stagedUploadId;

    await agent
      .delete(`/api/v1/briefs/staged/${stagedId}`)
      .set('X-CSRF-Token', csrfToken)
      .expect(204);

    const saveDiscarded = await agent
      .post(`/api/v1/campaigns/${campaignId}/briefs`)
      .set('X-CSRF-Token', csrfToken)
      .send({ sourceType: 'staged_upload', stagedUploadId: stagedId })
      .expect(422);
    expect(saveDiscarded.body.error.code).toBe('STAGED_UPLOAD_NOT_FOUND');
  });

  it('rejects whitespace-only, wrong MIME, oversized, encrypted, and scanned PDFs with structured errors', async () => {
    const { agent, csrfToken } = await initDevAgent();
    const campaignRes = await agent
      .post('/api/v1/campaigns')
      .set('X-CSRF-Token', csrfToken)
      .send({ title: 'Validation Cases' })
      .expect(201);
    const campaignId = (campaignRes.body as CampaignResponse).campaign.id;

    const whitespaceRes = await agent
      .post(`/api/v1/campaigns/${campaignId}/briefs`)
      .set('X-CSRF-Token', csrfToken)
      .send({ sourceType: 'paste', text: '   \n\t  ' })
      .expect(422);
    expect(whitespaceRes.body.error.code).toBe('BRIEF_EMPTY_TEXT');

    const wrongMime = await agent
      .post('/api/v1/briefs/extract')
      .set('X-CSRF-Token', csrfToken)
      .attach('file', Buffer.from('%PDF-1.4\n', 'ascii'), {
        filename: 'brief.pdf',
        contentType: 'image/png',
      })
      .expect(415);
    expect(wrongMime.body.error.code).toBe('BRIEF_MIME_MISMATCH');

    const oversized = Buffer.alloc(config.briefMaxFileBytes + 1024, 0x61);
    const oversizedRes = await agent
      .post('/api/v1/briefs/extract')
      .set('X-CSRF-Token', csrfToken)
      .attach('file', oversized, {
        filename: 'too-big.txt',
        contentType: 'text/plain',
      })
      .expect(413);
    expect(oversizedRes.body.error.code).toBe('BRIEF_FILE_TOO_LARGE');

    const encryptedRes = await agent
      .post('/api/v1/briefs/extract')
      .set('X-CSRF-Token', csrfToken)
      .attach('file', createEncryptedPdfBuffer(), {
        filename: 'encrypted.pdf',
        contentType: 'application/pdf',
      })
      .expect(422);
    expect(encryptedRes.body.error.code).toBe('BRIEF_PDF_ENCRYPTED');

    const scannedBuf = await createScannedEmptyPdfBuffer();
    const scannedRes = await agent
      .post('/api/v1/briefs/extract')
      .set('X-CSRF-Token', csrfToken)
      .attach('file', scannedBuf, {
        filename: 'scanned.pdf',
        contentType: 'application/pdf',
      })
      .expect(422);
    expect(scannedRes.body.error.code).toBe('BRIEF_NO_TEXT');
  });

  it('handles duplicate submission via Idempotency-Key and rejects conflicting reuse', async () => {
    const { agent, csrfToken } = await initDevAgent();

    const first = await agent
      .post('/api/v1/campaigns')
      .set('X-CSRF-Token', csrfToken)
      .set('Idempotency-Key', 'cmp_idem_key_001')
      .send({ title: 'Idempotent Minto', brandName: 'Minto' })
      .expect(201);

    const replay = await agent
      .post('/api/v1/campaigns')
      .set('X-CSRF-Token', csrfToken)
      .set('Idempotency-Key', 'cmp_idem_key_001')
      .send({ title: 'Idempotent Minto', brandName: 'Minto' })
      .expect(201);

    expect(replay.headers['x-idempotency-replay']).toBe('true');
    expect((replay.body as CampaignResponse).campaign.id).toBe(
      (first.body as CampaignResponse).campaign.id
    );

    const conflict = await agent
      .post('/api/v1/campaigns')
      .set('X-CSRF-Token', csrfToken)
      .set('Idempotency-Key', 'cmp_idem_key_001')
      .send({ title: 'Different Campaign Name', brandName: 'Minto' })
      .expect(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');

    const campaignId = (first.body as CampaignResponse).campaign.id;
    const firstBrief = await agent
      .post(`/api/v1/campaigns/${campaignId}/briefs`)
      .set('X-CSRF-Token', csrfToken)
      .set('Idempotency-Key', 'brf_idem_key_001')
      .send({ sourceType: 'paste', text: MINTO_BRIEF_TEXT })
      .expect(201);

    const replayBrief = await agent
      .post(`/api/v1/campaigns/${campaignId}/briefs`)
      .set('X-CSRF-Token', csrfToken)
      .set('Idempotency-Key', 'brf_idem_key_001')
      .send({ sourceType: 'paste', text: MINTO_BRIEF_TEXT })
      .expect(201);

    expect((replayBrief.body as BriefResponse).brief.id).toBe(
      (firstBrief.body as BriefResponse).brief.id
    );
    expect(await BriefRevisionModel.countDocuments({ campaignId })).toBe(1);
  });

  it('prevents Workspace B from reading or modifying Workspace A campaigns, briefs, or staged uploads', async () => {
    const wsA = await initWorkspaceAgent('A');
    const wsB = await initWorkspaceAgent('B');

    const wsACampaignRes = await request(app)
      .post('/api/v1/campaigns')
      .set('Cookie', wsA.cookieHeader)
      .set('X-CSRF-Token', wsA.csrfToken)
      .send({ title: 'Confidential Workspace A Campaign' })
      .expect(201);
    const wsACampaignId = (wsACampaignRes.body as CampaignResponse).campaign.id;

    const wsABriefRes = await request(app)
      .post(`/api/v1/campaigns/${wsACampaignId}/briefs`)
      .set('Cookie', wsA.cookieHeader)
      .set('X-CSRF-Token', wsA.csrfToken)
      .send({ sourceType: 'paste', text: 'Secret Workspace A launch details' })
      .expect(201);
    const wsABriefId = (wsABriefRes.body as BriefResponse).brief.id;

    const wsAStagedRes = await request(app)
      .post('/api/v1/briefs/extract')
      .set('Cookie', wsA.cookieHeader)
      .set('X-CSRF-Token', wsA.csrfToken)
      .attach('file', Buffer.from('Workspace A staged doc', 'utf8'), {
        filename: 'a.txt',
        contentType: 'text/plain',
      })
      .expect(200);
    const wsAStagedId = (wsAStagedRes.body as ExtractedBriefPreview).stagedUploadId;

    // Workspace B list should not include Workspace A campaign
    const wsBList = await request(app)
      .get('/api/v1/campaigns')
      .set('Cookie', wsB.cookieHeader)
      .expect(200);
    expect((wsBList.body as CampaignListResponse).items).toHaveLength(0);

    // Workspace B cannot read Workspace A campaign or brief
    await request(app)
      .get(`/api/v1/campaigns/${wsACampaignId}`)
      .set('Cookie', wsB.cookieHeader)
      .expect(404);

    await request(app)
      .get(`/api/v1/briefs/${wsABriefId}`)
      .set('Cookie', wsB.cookieHeader)
      .expect(404);

    // Workspace B cannot attach a brief to Workspace A's campaign
    await request(app)
      .post(`/api/v1/campaigns/${wsACampaignId}/briefs`)
      .set('Cookie', wsB.cookieHeader)
      .set('X-CSRF-Token', wsB.csrfToken)
      .send({ sourceType: 'paste', text: 'Cross-tenant hijack attempt' })
      .expect(404);

    // Workspace B cannot claim Workspace A's staged upload inside Workspace B's own campaign
    const wsBCampaignRes = await request(app)
      .post('/api/v1/campaigns')
      .set('Cookie', wsB.cookieHeader)
      .set('X-CSRF-Token', wsB.csrfToken)
      .send({ title: 'Workspace B Campaign' })
      .expect(201);
    const wsBCampaignId = (wsBCampaignRes.body as CampaignResponse).campaign.id;

    const hijackStaged = await request(app)
      .post(`/api/v1/campaigns/${wsBCampaignId}/briefs`)
      .set('Cookie', wsB.cookieHeader)
      .set('X-CSRF-Token', wsB.csrfToken)
      .send({ sourceType: 'staged_upload', stagedUploadId: wsAStagedId })
      .expect(422);
    expect(hijackStaged.body.error.code).toBe('STAGED_UPLOAD_NOT_FOUND');
  });
});
