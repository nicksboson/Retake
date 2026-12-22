import crypto from 'node:crypto';
import {
  VerifyRazorpayPaymentInputSchema,
  type BillingStatusResponse,
  type CreateRazorpayOrderResponse,
  type PlanTier,
  type SampleDemoResponse,
  type VerifyRazorpayPaymentResponse,
} from '@retake/contracts';
import type { ClientSession } from 'mongoose';
import { runWithOptionalTransaction } from '../db/connection';
import { AppError } from '../errors/app-error';
import { createId, hashSha256 } from '../ids/id-generator';
import { AnalysisRunModel } from '../models/analysis-run.model';
import { PaymentOrderModel, WebhookEventLogModel } from '../models/billing-event.model';
import { BriefRevisionModel } from '../models/brief-revision.model';
import { CampaignModel } from '../models/campaign.model';
import { FindingModel } from '../models/finding.model';
import { ObservationModel } from '../models/observation.model';
import { RequirementModel } from '../models/requirement.model';
import { TranscriptSegmentModel } from '../models/transcript-segment.model';
import { VideoVersionModel } from '../models/video-version.model';
import { WorkspaceModel, type WorkspaceDoc } from '../models/workspace.model';
import { AuditRepository } from '../repositories/audit.repository';
import { addNote, changeNote } from './notes';
import {
  FREE_SAMPLE_LIMIT,
  formatBillingPrice,
  toBillingStatusDto,
  type BillingDisplayConfig,
} from './quota.service';

export interface RazorpayOrderGateway {
  createOrder(input: {
    amount: number;
    currency: string;
    receipt: string;
    notes: Record<string, string>;
  }): Promise<{
    id: string;
    amount: number;
    currency: string;
    receipt: string;
  }>;
}

export interface BillingServiceConfig extends BillingDisplayConfig {
  razorpayWebhookSecret?: string | undefined;
  proAnalysisLimit: number;
  freeAnalysisLimit: number;
  onTierUpgraded?: (input: {
    userId: string;
    workspaceId: string;
    planTier: PlanTier;
    analysisLimit: number;
  }) => Promise<void>;
}

function timingSafeHexEqual(left: string, right: string): boolean {
  const leftNorm = left.trim().toLowerCase();
  const rightNorm = right.trim().toLowerCase();
  if (leftNorm.length === 0 || leftNorm.length !== rightNorm.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(leftNorm, 'utf8'), Buffer.from(rightNorm, 'utf8'));
}

export function computeRazorpayPaymentSignature(input: {
  orderId: string;
  paymentId: string;
  keySecret: string;
}): string {
  return crypto
    .createHmac('sha256', input.keySecret)
    .update(`${input.orderId}|${input.paymentId}`)
    .digest('hex');
}

export function computeRazorpayWebhookSignature(input: {
  rawBody: string;
  webhookSecret: string;
}): string {
  return crypto
    .createHmac('sha256', input.webhookSecret)
    .update(input.rawBody, 'utf8')
    .digest('hex');
}

const SAMPLE_CAMPAIGN_TITLE = 'Minto Beverage Launch (Sample)';

export class BillingService {
  constructor(
    private readonly config: BillingServiceConfig,
    private readonly razorpayGateway?: RazorpayOrderGateway,
    private readonly auditRepo = new AuditRepository()
  ) {}

  async getWorkspaceBillingStatus(workspaceId: string): Promise<BillingStatusResponse> {
    const workspace = await WorkspaceModel.findById(workspaceId).lean();
    if (!workspace) {
      throw AppError.notFound('Workspace not found.');
    }
    return toBillingStatusDto(workspace, this.config);
  }

  async createProCheckoutOrder(input: {
    workspaceId: string;
    userId: string;
    displayName: string;
    email: string | null;
  }): Promise<CreateRazorpayOrderResponse> {
    if (!this.config.razorpayKeyId || !this.config.razorpayKeySecret || !this.razorpayGateway) {
      throw AppError.unprocessable(
        'BILLING_NOT_CONFIGURED',
        'Razorpay test keys are not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in .env.'
      );
    }

    const workspace = await WorkspaceModel.findById(input.workspaceId).lean();
    if (!workspace) {
      throw AppError.notFound('Workspace not found.');
    }

    if (workspace.planTier === 'pro') {
      throw AppError.conflict('CONFLICT', 'This workspace is already subscribed to Pro.');
    }

    const receipt = `retake_${workspace._id.slice(0, 12)}_${Date.now().toString(36)}`.slice(0, 40);
    const order = await this.razorpayGateway.createOrder({
      amount: this.config.proAmountSubunits,
      currency: this.config.proCurrency,
      receipt,
      notes: {
        workspaceId: workspace._id,
        userId: input.userId,
        targetTier: 'pro',
      },
    });

    await PaymentOrderModel.create({
      _id: createId('ord'),
      workspaceId: workspace._id,
      userId: input.userId,
      provider: 'razorpay',
      providerOrderId: order.id,
      providerPaymentId: null,
      targetTier: 'pro',
      amount: order.amount,
      currency: order.currency,
      receipt: order.receipt,
      status: 'created',
      paidAt: null,
    });

    await this.auditRepo.record({
      workspaceId: workspace._id,
      actorId: input.userId,
      action: 'billing.order_created',
      resourceType: 'workspace',
      resourceId: workspace._id,
      metadata: {
        providerOrderId: order.id,
        amount: order.amount,
        currency: order.currency,
      },
    });

    return {
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId: this.config.razorpayKeyId,
      workspaceId: workspace._id,
      receipt: order.receipt,
      planTier: 'pro',
      description: `Retake Pro Plan (${this.config.proAnalysisLimit} analyses · ${formatBillingPrice(
        order.amount,
        order.currency
      )})`,
      prefillName: input.displayName,
      prefillEmail: input.email,
    };
  }

  private async upgradeWorkspaceInSession(input: {
    workspaceId: string;
    orderId: string;
    paymentId: string;
    actorId: string;
    session?: ClientSession;
  }): Promise<WorkspaceDoc> {
    const order = await PaymentOrderModel.findOne({
      providerOrderId: input.orderId,
      workspaceId: input.workspaceId,
    })
      .session(input.session ?? null)
      .lean();

    if (!order) {
      throw AppError.notFound('Checkout order was not found for this workspace.');
    }

    if (order.status !== 'paid') {
      await PaymentOrderModel.updateOne(
        { _id: order._id, status: { $ne: 'paid' } },
        {
          $set: {
            status: 'paid',
            providerPaymentId: input.paymentId,
            paidAt: new Date(),
          },
        },
        input.session ? { session: input.session } : undefined
      );
    }

    const updatedWorkspace = await WorkspaceModel.findOneAndUpdate(
      { _id: input.workspaceId },
      {
        $set: {
          planTier: 'pro' satisfies PlanTier,
          analysisLimit: this.config.proAnalysisLimit,
          upgradedAt: new Date(),
        },
      },
      { new: true, session: input.session ?? null }
    ).lean();

    if (!updatedWorkspace) {
      throw AppError.notFound('Workspace not found.');
    }

    await this.auditRepo.record(
      {
        workspaceId: input.workspaceId,
        actorId: input.actorId,
        action: 'billing.upgraded_to_pro',
        resourceType: 'workspace',
        resourceId: input.workspaceId,
        metadata: {
          providerOrderId: input.orderId,
          providerPaymentId: input.paymentId,
          analysisLimit: this.config.proAnalysisLimit,
        },
      },
      input.session
    );

    return updatedWorkspace;
  }

  async verifyPaymentAndUpgrade(input: {
    workspaceId: string;
    actorId: string;
    body: unknown;
  }): Promise<VerifyRazorpayPaymentResponse> {
    if (!this.config.razorpayKeySecret) {
      throw AppError.unprocessable(
        'BILLING_NOT_CONFIGURED',
        'Razorpay verification secret is missing. Configure RAZORPAY_KEY_SECRET in .env.'
      );
    }

    const parsed = VerifyRazorpayPaymentInputSchema.safeParse(input.body);
    if (!parsed.success) {
      throw AppError.badRequest(
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid Razorpay payment payload.'
      );
    }

    const expectedSignature = computeRazorpayPaymentSignature({
      orderId: parsed.data.razorpay_order_id,
      paymentId: parsed.data.razorpay_payment_id,
      keySecret: this.config.razorpayKeySecret,
    });

    if (!timingSafeHexEqual(parsed.data.razorpay_signature, expectedSignature)) {
      throw AppError.badRequest(
        'PAYMENT_VERIFICATION_FAILED',
        'Payment signature verification failed.'
      );
    }

    const upgradedWorkspace = await runWithOptionalTransaction((session) =>
      this.upgradeWorkspaceInSession({
        workspaceId: input.workspaceId,
        orderId: parsed.data.razorpay_order_id,
        paymentId: parsed.data.razorpay_payment_id,
        actorId: input.actorId,
        ...(session ? { session } : {}),
      })
    );

    if (this.config.onTierUpgraded) {
      await this.config
        .onTierUpgraded({
          userId: input.actorId,
          workspaceId: input.workspaceId,
          planTier: 'pro',
          analysisLimit: upgradedWorkspace.analysisLimit,
        })
        .catch(() => undefined);
    }

    return {
      verified: true,
      orderId: parsed.data.razorpay_order_id,
      paymentId: parsed.data.razorpay_payment_id,
      billing: toBillingStatusDto(upgradedWorkspace, this.config),
    };
  }

  async handleRazorpayWebhook(input: {
    rawBody: string;
    signature: string | undefined;
    eventIdHeader?: string | undefined;
  }): Promise<{ processed: boolean; duplicate: boolean; eventType: string | null }> {
    const webhookSecret = this.config.razorpayWebhookSecret ?? this.config.razorpayKeySecret;
    if (!webhookSecret) {
      throw AppError.unprocessable(
        'BILLING_NOT_CONFIGURED',
        'Razorpay webhook secret is not configured.'
      );
    }

    if (!input.signature) {
      throw AppError.forbidden('Missing Razorpay webhook signature.', 'WEBHOOK_INVALID_SIGNATURE');
    }

    const expected = computeRazorpayWebhookSignature({
      rawBody: input.rawBody,
      webhookSecret,
    });

    if (!timingSafeHexEqual(input.signature, expected)) {
      throw AppError.forbidden('Invalid Razorpay webhook signature.', 'WEBHOOK_INVALID_SIGNATURE');
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(input.rawBody) as Record<string, unknown>;
    } catch {
      throw AppError.badRequest('VALIDATION_ERROR', 'Invalid JSON in webhook payload.');
    }

    const eventType = typeof payload['event'] === 'string' ? payload['event'] : null;
    const bodyPayload = (payload['payload'] ?? {}) as Record<string, unknown>;
    const paymentEntity = ((bodyPayload['payment'] as Record<string, unknown> | undefined)?.[
      'entity'
    ] ?? {}) as Record<string, unknown>;
    const orderEntity = ((bodyPayload['order'] as Record<string, unknown> | undefined)?.['entity'] ??
      {}) as Record<string, unknown>;

    const orderId =
      (typeof paymentEntity['order_id'] === 'string' ? paymentEntity['order_id'] : null) ??
      (typeof orderEntity['id'] === 'string' ? orderEntity['id'] : null);
    const paymentId = typeof paymentEntity['id'] === 'string' ? paymentEntity['id'] : null;
    const createdAtNum = typeof payload['created_at'] === 'number' ? payload['created_at'] : 0;

    const replayId =
      input.eventIdHeader && input.eventIdHeader.trim().length > 0
        ? `rzp_${input.eventIdHeader.trim()}`
        : `rzp_${hashSha256(`${eventType ?? 'unknown'}:${orderId ?? ''}:${paymentId ?? ''}:${createdAtNum}`)}`;

    try {
      await WebhookEventLogModel.create({
        _id: replayId,
        provider: 'razorpay',
        eventType: eventType ?? 'unknown',
        workspaceId: null,
        processedAt: new Date(),
      });
    } catch (err) {
      if ((err as { code?: number })?.code === 11000) {
        return { processed: false, duplicate: true, eventType };
      }
      throw err;
    }

    let result: {
      processed: boolean;
      eventType: string | null;
      upgraded: { workspace: WorkspaceDoc; userId: string } | null;
    };
    try {
      result = await runWithOptionalTransaction(async (session) => {
        if (
          (eventType === 'payment.captured' || eventType === 'order.paid') &&
          orderId &&
          paymentId
        ) {
          const order = await PaymentOrderModel.findOne({ providerOrderId: orderId })
            .session(session ?? null)
            .lean();
          if (!order) {
            return { processed: true, eventType, upgraded: null };
          }

          await WebhookEventLogModel.updateOne(
            { _id: replayId },
            { $set: { workspaceId: order.workspaceId } },
            session ? { session } : undefined
          );

          const upgraded = await this.upgradeWorkspaceInSession({
            workspaceId: order.workspaceId,
            orderId,
            paymentId,
            actorId: order.userId,
            ...(session ? { session } : {}),
          });

          return {
            processed: true,
            eventType,
            upgraded: { workspace: upgraded, userId: order.userId },
          };
        }

        return { processed: true, eventType, upgraded: null };
      });
    } catch (err) {
      // Allow legitimate webhook retries if upgrading inside the transaction failed.
      await WebhookEventLogModel.deleteOne({ _id: replayId }).catch(() => undefined);
      throw err;
    }

    if (result.upgraded && this.config.onTierUpgraded) {
      await this.config
        .onTierUpgraded({
          userId: result.upgraded.userId,
          workspaceId: result.upgraded.workspace._id,
          planTier: 'pro',
          analysisLimit: result.upgraded.workspace.analysisLimit,
        })
        .catch(() => undefined);
    }

    return {
      processed: result.processed,
      duplicate: false,
      eventType: result.eventType,
    };
  }

  async launchFreeSampleDemo(input: {
    workspaceId: string;
    actorId: string;
  }): Promise<SampleDemoResponse> {
    const existingCampaign = await CampaignModel.findOne({
      workspaceId: input.workspaceId,
      title: SAMPLE_CAMPAIGN_TITLE,
    }).lean();

    if (existingCampaign) {
      const existingRun = await AnalysisRunModel.findOne({
        workspaceId: input.workspaceId,
        campaignId: existingCampaign._id,
      })
        .sort({ createdAt: -1 })
        .lean();
      if (existingRun) {
        const billing = await this.getWorkspaceBillingStatus(input.workspaceId);
        return {
          campaignId: existingCampaign._id,
          videoId: existingRun.videoId,
          runId: existingRun._id,
          alreadyCreated: true,
          billing,
        };
      }
    }

    const createdIds = await runWithOptionalTransaction(async (session) => {
      const reservedSample = await WorkspaceModel.findOneAndUpdate(
        {
          _id: input.workspaceId,
          $expr: { $lt: [{ $ifNull: ['$freeSampleUsed', 0] }, FREE_SAMPLE_LIMIT] },
        },
        { $inc: { freeSampleUsed: 1 } },
        { new: true, session: session ?? null }
      );
      if (!reservedSample) {
        throw AppError.paymentRequired(
          'QUOTA_EXCEEDED',
          'Your free sample analysis has already been used. Start a workspace analysis or upgrade to Pro.'
        );
      }

      const campaignId = createId('cmp');
      const briefId = createId('brf');
      const videoId = createId('vid');
      const runId = createId('run');

      const sampleBriefText =
        'Show the Minto bottle in the first three seconds. Say SAVE20 aloud. Display SAVE20 on screen. End with "Shop today". Keep the ad under 45 seconds.';

      await CampaignModel.create(
        [
          {
            _id: campaignId,
            workspaceId: input.workspaceId,
            ownerId: input.actorId,
            title: SAMPLE_CAMPAIGN_TITLE,
            brandName: 'Minto',
            creatorName: 'Alex Rivera',
            creatorEmail: 'alex.creator@example.com',
            currentBriefId: briefId,
          },
        ],
        session ? { session } : undefined
      );

      await BriefRevisionModel.create(
        [
          {
            _id: briefId,
            workspaceId: input.workspaceId,
            campaignId,
            revision: 1,
            sourceType: 'paste',
            originalFilename: null,
            mimeType: 'text/plain',
            fileSizeBytes: Buffer.byteLength(sampleBriefText, 'utf8'),
            originalText: sampleBriefText,
            text: sampleBriefText,
            isEdited: false,
            paragraphs: [
              { id: 'p_1', text: 'Show the Minto bottle in the first three seconds.', pageNumber: null },
              { id: 'p_2', text: 'Say SAVE20 aloud. Display SAVE20 on screen.', pageNumber: null },
              { id: 'p_3', text: 'End with "Shop today". Keep the ad under 45 seconds.', pageNumber: null },
            ],
            pageCount: null,
            originalCharacterCount: sampleBriefText.length,
            characterCount: sampleBriefText.length,
            sourceHash: hashSha256(sampleBriefText),
            status: 'confirmed',
            requirementsRevision: 1,
            confirmedAt: new Date(),
            createdBy: input.actorId,
          },
        ],
        session ? { session } : undefined
      );

      const reqIds = [createId('rqt'), createId('rqt'), createId('rqt'), createId('rqt'), createId('rqt')];
      await RequirementModel.create(
        [
          {
            _id: reqIds[0],
            workspaceId: input.workspaceId,
            campaignId,
            briefId,
            orderIndex: 0,
            label: 'Show Minto bottle early',
            rule: 'Show the Minto bottle within the first 3 seconds.',
            sourceQuote: 'Show the Minto bottle in the first three seconds.',
            sourceLocator: 'p_1',
            category: 'visual',
            modality: 'visual',
            priority: 'mandatory',
            verificationMode: 'semantic',
            expectedValue: 3000,
            expectedUnit: 'ms',
            operator: 'lte',
            provenance: 'ai',
            quoteVerified: true,
            matchedParagraphIds: ['p_1'],
          },
          {
            _id: reqIds[1],
            workspaceId: input.workspaceId,
            campaignId,
            briefId,
            orderIndex: 1,
            label: 'Spoken promo code SAVE20',
            rule: 'Speak the discount code SAVE20 clearly in voiceover.',
            sourceQuote: 'Say SAVE20 aloud.',
            sourceLocator: 'p_2',
            category: 'spoken_claim',
            modality: 'audio',
            priority: 'mandatory',
            verificationMode: 'semantic',
            expectedValue: 'SAVE20',
            expectedUnit: 'text',
            operator: 'contains',
            provenance: 'ai',
            quoteVerified: true,
            matchedParagraphIds: ['p_2'],
          },
          {
            _id: reqIds[2],
            workspaceId: input.workspaceId,
            campaignId,
            briefId,
            orderIndex: 2,
            label: 'On-screen code SAVE20',
            rule: 'Display SAVE20 visibly as on-screen text.',
            sourceQuote: 'Display SAVE20 on screen.',
            sourceLocator: 'p_2',
            category: 'on_screen_text',
            modality: 'ocr',
            priority: 'mandatory',
            verificationMode: 'semantic',
            expectedValue: 'SAVE20',
            expectedUnit: 'text',
            operator: 'contains',
            provenance: 'ai',
            quoteVerified: true,
            matchedParagraphIds: ['p_2'],
          },
          {
            _id: reqIds[3],
            workspaceId: input.workspaceId,
            campaignId,
            briefId,
            orderIndex: 3,
            label: 'Closing CTA "Shop today"',
            rule: 'End the video with the spoken or visual CTA "Shop today".',
            sourceQuote: 'End with "Shop today".',
            sourceLocator: 'p_3',
            category: 'spoken_claim',
            modality: 'audio',
            priority: 'mandatory',
            verificationMode: 'semantic',
            operator: 'present',
            provenance: 'ai',
            quoteVerified: true,
            matchedParagraphIds: ['p_3'],
          },
          {
            _id: reqIds[4],
            workspaceId: input.workspaceId,
            campaignId,
            briefId,
            orderIndex: 4,
            label: 'Duration under 45 seconds',
            rule: 'Video duration must be strictly under 45 seconds.',
            sourceQuote: 'Keep the ad under 45 seconds.',
            sourceLocator: 'p_3',
            category: 'duration',
            modality: 'metadata',
            priority: 'mandatory',
            verificationMode: 'deterministic',
            expectedValue: 45000,
            expectedUnit: 'ms',
            operator: 'lt',
            provenance: 'ai',
            quoteVerified: true,
            matchedParagraphIds: ['p_3'],
          },
        ],
        { ordered: true, ...(session ? { session } : {}) }
      );

      const sampleHash = hashSha256(`sample:${campaignId}:${briefId}`);
      await VideoVersionModel.create(
        [
          {
            _id: videoId,
            workspaceId: input.workspaceId,
            campaignId,
            version: 1,
            originalFilename: 'minto-sample-cut.mp4',
            mimeType: 'video/mp4',
            storageKey: `samples/${campaignId}/minto-sample-cut.mp4`,
            declaredSizeBytes: 1_240_000,
            actualSizeBytes: 1_240_000,
            sha256: sampleHash,
            processingState: 'ready',
            failureCode: null,
            failureMessage: null,
            metadata: {
              containerFormat: 'mov,mp4,m4a,3gp,3g2,mj2',
              videoCodec: 'h264',
              audioCodec: 'aac',
              hasAudio: true,
              durationMs: 30_000,
              codedWidth: 1080,
              codedHeight: 1920,
              displayWidth: 1080,
              displayHeight: 1920,
              rotation: 0,
              orientation: 'portrait',
              fps: 30,
              bitrateBps: 1_500_000,
              audioSampleRateHz: 48_000,
              audioChannels: 2,
            },
            uploadExpiresAt: new Date(Date.now() + 86_400_000),
            validatedAt: new Date(),
            createdBy: input.actorId,
          },
        ],
        session ? { session } : undefined
      );

      await AnalysisRunModel.create(
        [
          {
            _id: runId,
            workspaceId: input.workspaceId,
            campaignId,
            videoId,
            videoVersion: 1,
            videoSha256: sampleHash,
            briefId,
            briefRevision: 1,
            confirmedRequirementCount: 5,
            inputHash: hashSha256(`sample_run:${campaignId}`),
            state: 'ready',
            stepStates: {
              mediaValidation: 'succeeded',
              videoUnderstanding: 'succeeded',
              audioTranscription: 'succeeded',
              assessment: 'succeeded',
            },
            audioOutcome: 'transcribed',
            audioLanguage: 'English',
            videoSummary:
              'Sample fixture: The spoken code differs from the visible SAVE20 offer. Verify the closing CTA.',
            coverageLimitations: [],
            undetectedCues: ['Closing CTA "Shop today" was not heard over background music.'],
            incompleteEvidenceWarnings: [],
            proceedWithPartialEvidence: false,
            uncertainChecksFlagged: false,
            modelIds: {
              videoUnderstanding: 'fixture/sample',
              audioTranscription: 'fixture/sample',
              assessment: 'fixture/sample',
            },
            promptVersions: {
              videoUnderstanding: 'sample_v1',
              audioTranscription: 'sample_v1',
              assessment: 'sample_v1',
            },
            activeRemoteUploads: [],
            attempts: 1,
            quotaState: 'sample',
            isSample: true,
            createdBy: input.actorId,
          },
        ],
        session ? { session } : undefined
      );

      await ObservationModel.create(
        [
          {
            _id: createId('obs'),
            workspaceId: input.workspaceId,
            runId,
            evidenceId: 'ev_sample_v1',
            source: 'gemini_visual',
            modality: 'visual',
            startMs: 1200,
            endMs: 3200,
            content: 'Minto bottle held prominently in opening shot.',
            verbatimText: null,
            uncertainty: null,
          },
          {
            _id: createId('obs'),
            workspaceId: input.workspaceId,
            runId,
            evidenceId: 'ev_sample_ocr1',
            source: 'gemini_ocr',
            modality: 'ocr',
            startMs: 14000,
            endMs: 17200,
            content: 'Promo overlay reads SAVE20.',
            verbatimText: 'SAVE20',
            uncertainty: null,
          },
          {
            _id: createId('obs'),
            workspaceId: input.workspaceId,
            runId,
            evidenceId: 'ev_sample_a1',
            source: 'gemini_audio',
            modality: 'audio',
            startMs: 14500,
            endMs: 15600,
            content: 'Creator speaks promo code SAVE10.',
            verbatimText: 'SAVE10',
            uncertainty: null,
          },
        ],
        { ordered: true, ...(session ? { session } : {}) }
      );

      await TranscriptSegmentModel.create(
        [
          {
            _id: createId('seg'),
            workspaceId: input.workspaceId,
            runId,
            evidenceId: 'ev_sample_w1',
            source: 'whisper',
            startMs: 14500,
            endMs: 15600,
            content: 'Use code SAVE10 at checkout.',
            language: 'English',
            uncertainty: null,
          },
        ],
        session ? { session } : undefined
      );

      const findingIds = [
        createId('fnd'),
        createId('fnd'),
        createId('fnd'),
        createId('fnd'),
        createId('fnd'),
      ];
      await FindingModel.create(
        [
          {
            _id: findingIds[0],
            workspaceId: input.workspaceId,
            runId,
            campaignId,
            videoId,
            videoVersion: 1,
            briefId,
            briefRevision: 1,
            requirementId: reqIds[0],
            requirementOrderIndex: 0,
            requirementLabel: 'Show Minto bottle early',
            requirementRule: 'Show the Minto bottle within the first 3 seconds.',
            requirementCategory: 'visual',
            requirementModality: 'visual',
            requirementPriority: 'mandatory',
            requirementVerificationMode: 'semantic',
            evaluationMode: 'semantic',
            verdict: 'satisfied',
            effectiveVerdict: 'satisfied',
            confidence: 'high',
            rationale: 'Bottle is visible at 00:01.200 in opening shot.',
            suggestedFix: null,
            suggestedInsertMs: 1200,
            evidenceRefs: [
              {
                evidenceId: 'ev_sample_v1',
                source: 'gemini_visual',
                startMs: 1200,
                endMs: 3200,
                quote: 'Minto bottle held prominently in opening shot.',
              },
            ],
            occurrenceCount: 1,
            uncertaintyReasons: [],
            conflictNotice: null,
            modelId: 'fixture/sample',
            promptVersion: 'sample_v1',
            override: null,
          },
          {
            _id: findingIds[1],
            workspaceId: input.workspaceId,
            runId,
            campaignId,
            videoId,
            videoVersion: 1,
            briefId,
            briefRevision: 1,
            requirementId: reqIds[1],
            requirementOrderIndex: 1,
            requirementLabel: 'Spoken promo code SAVE20',
            requirementRule: 'Speak the discount code SAVE20 clearly in voiceover.',
            requirementCategory: 'spoken_claim',
            requirementModality: 'audio',
            requirementPriority: 'mandatory',
            requirementVerificationMode: 'semantic',
            evaluationMode: 'semantic',
            verdict: 'failed',
            effectiveVerdict: 'failed',
            confidence: 'high',
            rationale: 'Both speech sources report SAVE10 at 00:14.500 instead of SAVE20.',
            suggestedFix: 'Re-record voiceover line to say SAVE20 instead of SAVE10.',
            suggestedInsertMs: 14500,
            evidenceRefs: [
              {
                evidenceId: 'ev_sample_w1',
                source: 'whisper',
                startMs: 14500,
                endMs: 15600,
                quote: 'Use code SAVE10 at checkout.',
              },
            ],
            occurrenceCount: 1,
            uncertaintyReasons: [],
            conflictNotice: null,
            modelId: 'fixture/sample',
            promptVersion: 'sample_v1',
            override: null,
          },
          {
            _id: findingIds[2],
            workspaceId: input.workspaceId,
            runId,
            campaignId,
            videoId,
            videoVersion: 1,
            briefId,
            briefRevision: 1,
            requirementId: reqIds[2],
            requirementOrderIndex: 2,
            requirementLabel: 'On-screen code SAVE20',
            requirementRule: 'Display SAVE20 visibly as on-screen text.',
            requirementCategory: 'on_screen_text',
            requirementModality: 'ocr',
            requirementPriority: 'mandatory',
            requirementVerificationMode: 'semantic',
            evaluationMode: 'semantic',
            verdict: 'satisfied',
            effectiveVerdict: 'satisfied',
            confidence: 'high',
            rationale: 'Overlay accurately reads SAVE20 at 00:14.000.',
            suggestedFix: null,
            suggestedInsertMs: 14000,
            evidenceRefs: [
              {
                evidenceId: 'ev_sample_ocr1',
                source: 'gemini_ocr',
                startMs: 14000,
                endMs: 17200,
                quote: 'SAVE20',
              },
            ],
            occurrenceCount: 1,
            uncertaintyReasons: [],
            conflictNotice: null,
            modelId: 'fixture/sample',
            promptVersion: 'sample_v1',
            override: null,
          },
          {
            _id: findingIds[3],
            workspaceId: input.workspaceId,
            runId,
            campaignId,
            videoId,
            videoVersion: 1,
            briefId,
            briefRevision: 1,
            requirementId: reqIds[3],
            requirementOrderIndex: 3,
            requirementLabel: 'Closing CTA "Shop today"',
            requirementRule: 'End the video with the spoken or visual CTA "Shop today".',
            requirementCategory: 'spoken_claim',
            requirementModality: 'audio',
            requirementPriority: 'mandatory',
            requirementVerificationMode: 'semantic',
            evaluationMode: 'semantic',
            verdict: 'uncertain',
            effectiveVerdict: 'uncertain',
            confidence: 'low',
            rationale: 'Closing music plays over the final frames without a detected CTA.',
            suggestedFix: 'If missing, add the spoken or visual CTA "Shop today" at the end.',
            suggestedInsertMs: null,
            evidenceRefs: [],
            occurrenceCount: 0,
            uncertaintyReasons: ['No closing speech detected over outro music.'],
            conflictNotice: null,
            modelId: 'fixture/sample',
            promptVersion: 'sample_v1',
            override: null,
          },
          {
            _id: findingIds[4],
            workspaceId: input.workspaceId,
            runId,
            campaignId,
            videoId,
            videoVersion: 1,
            briefId,
            briefRevision: 1,
            requirementId: reqIds[4],
            requirementOrderIndex: 4,
            requirementLabel: 'Duration under 45 seconds',
            requirementRule: 'Video duration must be strictly under 45 seconds.',
            requirementCategory: 'duration',
            requirementModality: 'metadata',
            requirementPriority: 'mandatory',
            requirementVerificationMode: 'deterministic',
            evaluationMode: 'deterministic',
            verdict: 'satisfied',
            effectiveVerdict: 'satisfied',
            confidence: 'high',
            rationale: '30,000 ms is strictly under 45,000 ms.',
            suggestedFix: null,
            suggestedInsertMs: null,
            evidenceRefs: [],
            occurrenceCount: 0,
            uncertaintyReasons: [],
            conflictNotice: null,
            modelId: 'deterministic/ffprobe-evaluator',
            promptVersion: 'deterministic_v1',
            override: null,
          },
        ],
        { ordered: true, ...(session ? { session } : {}) }
      );

      await this.auditRepo.record(
        {
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          action: 'billing.sample_launched',
          resourceType: 'analysis_run',
          resourceId: runId,
          metadata: { campaignId, videoId },
        },
        session
      );

      return { campaignId, videoId, runId };
    });

    // Seed an example internal note & creator-facing note outside transaction gracefully
    await addNote(input.workspaceId, input.actorId, createdIds.videoId, {
      runId: createdIds.runId,
      body: 'Discuss revised budget with finance.',
      startMs: null,
      endMs: null,
      findingId: null,
      clientId: crypto.randomUUID(),
    }).catch(() => undefined);

    const pub = await addNote(input.workspaceId, input.actorId, createdIds.videoId, {
      runId: createdIds.runId,
      body: 'Hold the bottle label in focus a little longer.',
      startMs: 8200,
      endMs: null,
      findingId: null,
      clientId: crypto.randomUUID(),
    }).catch(() => null);
    if (pub) {
      await changeNote(input.workspaceId, pub.id, {
        expectedRevision: 1,
        visibility: 'creator_facing',
        selectedForDraft: true,
      }).catch(() => undefined);
    }

    const billing = await this.getWorkspaceBillingStatus(input.workspaceId);
    return {
      ...createdIds,
      alreadyCreated: false,
      billing,
    };
  }
}
