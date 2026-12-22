import type {
  BriefConflictDto,
  BriefRequirementsResponse,
  ConfirmRequirementsInput,
  EnqueueExtractionResponse,
  PatchRequirementsInput,
  RawProviderExtraction,
  RequirementDto,
} from '@retake/contracts';
import {
  ConfirmRequirementsInputSchema,
  PatchRequirementsInputSchema,
} from '@retake/contracts';
import { runWithOptionalTransaction } from '../db/connection';
import { AppError } from '../errors/app-error';
import type { BriefConflictStored } from '../models/brief-revision.model';
import type { JobRecordDoc } from '../models/job-record.model';
import type { RequirementDoc } from '../models/requirement.model';
import {
  assertSafeExtractionPayload,
  assertSafeRequirementText,
  buildBriefConflicts,
  mergeChunkRequirements,
  verifySourceQuoteAgainstBrief,
} from '../policies/requirements-processing';
import { AuditRepository } from '../repositories/audit.repository';
import { BriefRepository } from '../repositories/brief.repository';
import { JobRepository } from '../repositories/job.repository';
import {
  RequirementRepository,
  type CreateRequirementInput,
} from '../repositories/requirement.repository';
import { toBriefRevisionDto } from './brief.service';
import { toJobDto } from './job.service';

export function toRequirementDto(doc: RequirementDoc): RequirementDto {
  return {
    id: doc._id,
    briefId: doc.briefId,
    orderIndex: doc.orderIndex,
    label: doc.label,
    rule: doc.rule,
    sourceQuote: doc.sourceQuote,
    sourceLocator: doc.sourceLocator,
    category: doc.category,
    modality: doc.modality,
    priority: doc.priority,
    verificationMode: doc.verificationMode,
    expectedValue: doc.expectedValue,
    expectedUnit: doc.expectedUnit,
    operator: doc.operator,
    provenance: doc.provenance,
    quoteVerified: doc.quoteVerified,
    verificationWarning: doc.verificationWarning,
    matchedParagraphIds: doc.matchedParagraphIds,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export function toConflictDto(c: BriefConflictStored): BriefConflictDto {
  return {
    id: c.id,
    summary: c.summary,
    quotes: c.quotes,
    locators: c.locators,
    question: c.question,
    status: c.status,
    resolutionNote: c.resolutionNote,
  };
}

export type DispatchExtractionJob = (job: JobRecordDoc) => Promise<void>;

export class RequirementService {
  constructor(
    private readonly briefRepo = new BriefRepository(),
    private readonly requirementRepo = new RequirementRepository(),
    private readonly jobRepo = new JobRepository(),
    private readonly auditRepo = new AuditRepository()
  ) {}

  async getBriefRequirements(input: {
    workspaceId: string;
    briefId: string;
  }): Promise<BriefRequirementsResponse> {
    const brief = await this.briefRepo.findByIdInWorkspace(input.workspaceId, input.briefId);
    if (!brief) {
      throw AppError.notFound('Brief not found.');
    }

    const [requirements, latestJob] = await Promise.all([
      this.requirementRepo.findByBriefInWorkspace(input.workspaceId, input.briefId),
      this.jobRepo.findLatestForResource(
        input.workspaceId,
        'extract_requirements',
        input.briefId
      ),
    ]);

    return {
      brief: toBriefRevisionDto(brief),
      requirements: requirements.map(toRequirementDto),
      conflicts: (brief.conflicts ?? []).map(toConflictDto),
      openQuestions: brief.openQuestions ?? [],
      latestJob: latestJob ? toJobDto(latestJob) : null,
    };
  }

  async enqueueExtraction(input: {
    workspaceId: string;
    actorId: string;
    briefId: string;
    modelId: string;
    promptVersion: string;
    maxAttempts: number;
    dispatch: DispatchExtractionJob;
  }): Promise<EnqueueExtractionResponse> {
    const brief = await this.briefRepo.findByIdInWorkspace(input.workspaceId, input.briefId);
    if (!brief) {
      throw AppError.notFound('Brief not found.');
    }

    if (brief.status === 'confirmed') {
      throw AppError.conflict(
        'BRIEF_ALREADY_CONFIRMED',
        'This brief revision is already confirmed and immutable. Save a new brief revision to extract requirements again.'
      );
    }

    const activeJob = await this.jobRepo.findActiveForResource(
      input.workspaceId,
      'extract_requirements',
      input.briefId
    );
    if (activeJob) {
      return {
        job: toJobDto(activeJob),
        statusUrl: `/api/v1/jobs/${activeJob._id}`,
      };
    }

    const job = await this.jobRepo.createQueued({
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      kind: 'extract_requirements',
      resourceType: 'brief_revision',
      resourceId: input.briefId,
      stepLabel: 'Queued requirements extraction',
      maxAttempts: input.maxAttempts,
      modelId: input.modelId,
      promptVersion: input.promptVersion,
    });

    try {
      await input.dispatch(job);
    } catch (err) {
      await this.jobRepo.markFailed(job._id, {
        failureCode: 'INTERNAL_ERROR',
        failureMessage: 'Could not queue extraction job. Retry extraction or continue manually.',
        retryable: true,
      });
      throw err;
    }

    await this.auditRepo.record({
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      action: 'requirements.extraction_queued',
      resourceType: 'brief_revision',
      resourceId: input.briefId,
      metadata: { jobId: job._id, modelId: input.modelId, promptVersion: input.promptVersion },
    });

    return {
      job: toJobDto(job),
      statusUrl: `/api/v1/jobs/${job._id}`,
    };
  }

  async applyExtractionResult(input: {
    jobId: string;
    workspaceId: string;
    briefId: string;
    modelId: string;
    promptVersion: string;
    extraction: RawProviderExtraction;
  }): Promise<{ applied: boolean; requirementCount: number; conflictCount: number }> {
    assertSafeExtractionPayload(input.extraction);

    const brief = await this.briefRepo.findByIdInWorkspace(input.workspaceId, input.briefId);
    if (!brief) {
      await this.jobRepo.markCancelled(input.jobId, 'Brief no longer exists');
      return { applied: false, requirementCount: 0, conflictCount: 0 };
    }

    if (brief.status === 'confirmed') {
      await this.jobRepo.markCancelled(
        input.jobId,
        'Brief was confirmed before extraction finished'
      );
      return { applied: false, requirementCount: 0, conflictCount: 0 };
    }

    const merged = mergeChunkRequirements(input.extraction.requirements);
    const conflicts = buildBriefConflicts({
      requirements: merged,
      modelConflicts: input.extraction.conflicts,
    });

    const outcome = await runWithOptionalTransaction(async (session) => {
      const briefInTx = await this.briefRepo.findByIdInWorkspace(
        input.workspaceId,
        input.briefId,
        session
      );
      if (!briefInTx || briefInTx.status === 'confirmed') {
        return { applied: false };
      }

      const existing = await this.requirementRepo.findByBriefInWorkspace(
        input.workspaceId,
        input.briefId,
        session
      );
      const preservedHumanRows = existing.filter((r) => r.provenance === 'human');

      const aiItems: CreateRequirementInput[] = merged.map((item, idx) => {
        const quoteCheck = verifySourceQuoteAgainstBrief({
          sourceQuote: item.sourceQuote,
          sourceLocator: item.sourceLocator,
          briefText: briefInTx.text,
          paragraphs: briefInTx.paragraphs,
        });

        return {
          workspaceId: input.workspaceId,
          campaignId: briefInTx.campaignId,
          briefId: input.briefId,
          orderIndex: idx,
          label: item.label,
          rule: item.rule,
          sourceQuote: item.sourceQuote,
          sourceLocator: quoteCheck.resolvedLocator,
          category: item.category,
          modality: item.modality,
          priority: item.priority,
          verificationMode: item.verificationMode,
          expectedValue: item.expectedValue,
          expectedUnit: item.expectedUnit,
          operator: item.operator,
          provenance: 'ai',
          quoteVerified: quoteCheck.quoteVerified,
          verificationWarning: quoteCheck.verificationWarning,
          matchedParagraphIds: quoteCheck.matchedParagraphIds,
        };
      });

      const humanItems: CreateRequirementInput[] = preservedHumanRows.map((row, idx) => ({
        id: row._id,
        workspaceId: row.workspaceId,
        campaignId: row.campaignId,
        briefId: row.briefId,
        orderIndex: aiItems.length + idx,
        label: row.label,
        rule: row.rule,
        sourceQuote: row.sourceQuote,
        sourceLocator: row.sourceLocator,
        category: row.category,
        modality: row.modality,
        priority: row.priority,
        verificationMode: row.verificationMode,
        expectedValue: row.expectedValue,
        expectedUnit: row.expectedUnit,
        operator: row.operator,
        provenance: 'human',
        quoteVerified: row.quoteVerified,
        verificationWarning: row.verificationWarning,
        matchedParagraphIds: row.matchedParagraphIds,
      }));

      await this.requirementRepo.replaceForBriefInWorkspace(
        input.workspaceId,
        input.briefId,
        [...aiItems, ...humanItems],
        session
      );

      await this.briefRepo.updateExtractionSnapshot(
        {
          workspaceId: input.workspaceId,
          briefId: input.briefId,
          conflicts,
          openQuestions: input.extraction.openQuestions,
          modelId: input.modelId,
          promptVersion: input.promptVersion,
        },
        session
      );

      await this.jobRepo.markSucceeded(
        input.jobId,
        {
          modelId: input.modelId,
          promptVersion: input.promptVersion,
          stepLabel: 'Requirements extracted',
        },
        session
      );

      await this.auditRepo.record(
        {
          workspaceId: input.workspaceId,
          actorId: briefInTx.createdBy,
          action: 'requirements.extracted',
          resourceType: 'brief_revision',
          resourceId: input.briefId,
          metadata: {
            jobId: input.jobId,
            requirementCount: aiItems.length,
            conflictCount: conflicts.length,
            modelId: input.modelId,
            promptVersion: input.promptVersion,
          },
        },
        session
      );

      return { applied: true, requirementCount: aiItems.length + humanItems.length };
    });

    if (!outcome.applied) {
      await this.jobRepo.markCancelled(input.jobId, 'Brief became immutable before saving');
      return { applied: false, requirementCount: 0, conflictCount: 0 };
    }

    return {
      applied: true,
      requirementCount: outcome.requirementCount ?? merged.length,
      conflictCount: conflicts.length,
    };
  }

  async patchRequirements(input: {
    workspaceId: string;
    actorId: string;
    briefId: string;
    body: PatchRequirementsInput;
  }): Promise<BriefRequirementsResponse> {
    const parsed = PatchRequirementsInputSchema.safeParse(input.body);
    if (!parsed.success) {
      throw AppError.badRequest(
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid requirements payload.',
        { issues: parsed.error.issues }
      );
    }

    for (const row of parsed.data.requirements) {
      assertSafeRequirementText(row.label, 'requirement.label');
      assertSafeRequirementText(row.rule, 'requirement.rule');
      if (row.sourceQuote) {
        assertSafeRequirementText(row.sourceQuote, 'requirement.sourceQuote');
      }
      if (typeof row.expectedValue === 'string') {
        assertSafeRequirementText(row.expectedValue, 'requirement.expectedValue');
      }
    }
    for (const c of parsed.data.conflicts ?? []) {
      if (c.resolutionNote) {
        assertSafeRequirementText(c.resolutionNote, 'conflict.resolutionNote');
      }
    }

    const result = await runWithOptionalTransaction(async (session) => {
      const brief = await this.briefRepo.findByIdInWorkspace(
        input.workspaceId,
        input.briefId,
        session
      );
      if (!brief) {
        throw AppError.notFound('Brief not found.');
      }

      if (brief.status === 'confirmed') {
        throw AppError.conflict(
          'BRIEF_ALREADY_CONFIRMED',
          'Confirmed brief revisions are immutable. Create a new brief revision to edit requirements.'
        );
      }

      if (brief.requirementsRevision !== parsed.data.expectedRevision) {
        throw AppError.conflict(
          'REVISION_CONFLICT',
          'Requirements were modified in another session or background job. Reload the latest requirements before saving.',
          {
            expectedRevision: parsed.data.expectedRevision,
            currentRevision: brief.requirementsRevision,
          }
        );
      }

      const existingRows = await this.requirementRepo.findByBriefInWorkspace(
        input.workspaceId,
        input.briefId,
        session
      );
      const existingById = new Map(existingRows.map((r) => [r._id, r]));

      const usedIds = new Set<string>();
      const prepared: CreateRequirementInput[] = parsed.data.requirements.map((item, idx) => {
        const existing = item.id ? existingById.get(item.id) : undefined;
        const canReuseId = existing !== undefined && !usedIds.has(existing._id);
        if (canReuseId && existing) {
          usedIds.add(existing._id);
        }

        const quoteCheck = verifySourceQuoteAgainstBrief({
          sourceQuote: item.sourceQuote,
          sourceLocator: item.sourceLocator,
          briefText: brief.text,
          paragraphs: brief.paragraphs,
        });

        let provenance: RequirementDto['provenance'] = 'human';
        if (canReuseId && existing) {
          if (existing.provenance === 'human') {
            provenance = 'human';
          } else {
            const coreChanged =
              existing.label !== item.label ||
              existing.rule !== item.rule ||
              existing.category !== item.category ||
              existing.modality !== item.modality ||
              existing.priority !== item.priority ||
              existing.verificationMode !== item.verificationMode ||
              existing.operator !== item.operator ||
              existing.expectedValue !== item.expectedValue ||
              existing.expectedUnit !== item.expectedUnit;
            provenance = coreChanged ? 'ai_edited' : existing.provenance;
          }
        } else if (item.provenance === 'ai_edited') {
          // Allow split rows derived from an existing AI item to retain ai_edited provenance
          provenance = existingRows.some((r) => r.provenance !== 'human')
            ? 'ai_edited'
            : 'human';
        }

        return {
          ...(canReuseId && existing ? { id: existing._id } : {}),
          workspaceId: input.workspaceId,
          campaignId: brief.campaignId,
          briefId: input.briefId,
          orderIndex: idx,
          label: item.label,
          rule: item.rule,
          sourceQuote: item.sourceQuote,
          sourceLocator: quoteCheck.resolvedLocator,
          category: item.category,
          modality: item.modality,
          priority: item.priority,
          verificationMode: item.verificationMode,
          expectedValue: item.expectedValue,
          expectedUnit: item.expectedUnit,
          operator: item.operator,
          provenance,
          quoteVerified: quoteCheck.quoteVerified,
          verificationWarning: quoteCheck.verificationWarning,
          matchedParagraphIds: quoteCheck.matchedParagraphIds,
        };
      });

      const conflictUpdates = new Map(
        (parsed.data.conflicts ?? []).map((c) => [c.id, c])
      );
      const updatedConflicts: BriefConflictStored[] = (brief.conflicts ?? []).map((existing) => {
        const patch = conflictUpdates.get(existing.id);
        if (!patch) return existing;
        return {
          ...existing,
          status: patch.status,
          resolutionNote: patch.resolutionNote,
        };
      });

      const savedRows = await this.requirementRepo.replaceForBriefInWorkspace(
        input.workspaceId,
        input.briefId,
        prepared,
        session
      );

      const updatedBrief = await this.briefRepo.updateDraftRequirementsMetadata(
        {
          workspaceId: input.workspaceId,
          briefId: input.briefId,
          expectedRevision: parsed.data.expectedRevision,
          conflicts: updatedConflicts,
        },
        session
      );

      if (!updatedBrief) {
        throw AppError.conflict(
          'REVISION_CONFLICT',
          'Requirements changed concurrently. Reload and try again.'
        );
      }

      await this.auditRepo.record(
        {
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          action: 'requirements.updated',
          resourceType: 'brief_revision',
          resourceId: input.briefId,
          metadata: {
            requirementsRevision: updatedBrief.requirementsRevision,
            requirementCount: savedRows.length,
          },
        },
        session
      );

      return { brief: updatedBrief, requirements: savedRows };
    });

    const latestJob = await this.jobRepo.findLatestForResource(
      input.workspaceId,
      'extract_requirements',
      input.briefId
    );

    return {
      brief: toBriefRevisionDto(result.brief),
      requirements: result.requirements.map(toRequirementDto),
      conflicts: (result.brief.conflicts ?? []).map(toConflictDto),
      openQuestions: result.brief.openQuestions ?? [],
      latestJob: latestJob ? toJobDto(latestJob) : null,
    };
  }

  async confirmRequirements(input: {
    workspaceId: string;
    actorId: string;
    briefId: string;
    body: ConfirmRequirementsInput;
  }): Promise<BriefRequirementsResponse> {
    const parsed = ConfirmRequirementsInputSchema.safeParse(input.body ?? {});
    if (!parsed.success) {
      throw AppError.badRequest(
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid confirmation request.'
      );
    }

    const result = await runWithOptionalTransaction(async (session) => {
      const brief = await this.briefRepo.findByIdInWorkspace(
        input.workspaceId,
        input.briefId,
        session
      );
      if (!brief) {
        throw AppError.notFound('Brief not found.');
      }

      if (brief.status === 'confirmed') {
        throw AppError.conflict(
          'BRIEF_ALREADY_CONFIRMED',
          'This brief revision is already confirmed and locked.'
        );
      }

      if (
        parsed.data.expectedRevision !== undefined &&
        brief.requirementsRevision !== parsed.data.expectedRevision
      ) {
        throw AppError.conflict(
          'REVISION_CONFLICT',
          'Requirements changed since you loaded them. Review the latest list before confirming.',
          {
            expectedRevision: parsed.data.expectedRevision,
            currentRevision: brief.requirementsRevision,
          }
        );
      }

      const requirements = await this.requirementRepo.findByBriefInWorkspace(
        input.workspaceId,
        input.briefId,
        session
      );
      if (requirements.length === 0) {
        throw AppError.unprocessable(
          'REQUIREMENTS_EMPTY',
          'Add or extract at least one requirement before confirming this brief.'
        );
      }

      const unresolved = (brief.conflicts ?? []).filter((c) => c.status === 'unresolved');
      if (unresolved.length > 0) {
        throw AppError.unprocessable(
          'CONFLICTS_UNRESOLVED',
          `Resolve ${unresolved.length} conflicting requirement ${
            unresolved.length === 1 ? 'item' : 'items'
          } before confirming.`,
          { unresolvedConflictIds: unresolved.map((c) => c.id) }
        );
      }

      const confirmedBrief = await this.briefRepo.confirmDraftSnapshot(
        {
          workspaceId: input.workspaceId,
          briefId: input.briefId,
          ...(parsed.data.expectedRevision !== undefined
            ? { expectedRevision: parsed.data.expectedRevision }
            : {}),
        },
        session
      );

      if (!confirmedBrief) {
        throw AppError.conflict(
          'REVISION_CONFLICT',
          'Could not confirm brief because it changed concurrently. Reload and retry.'
        );
      }

      await this.auditRepo.record(
        {
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          action: 'brief.confirmed',
          resourceType: 'brief_revision',
          resourceId: input.briefId,
          metadata: {
            requirementsRevision: confirmedBrief.requirementsRevision,
            requirementCount: requirements.length,
          },
        },
        session
      );

      return { brief: confirmedBrief, requirements };
    });

    const latestJob = await this.jobRepo.findLatestForResource(
      input.workspaceId,
      'extract_requirements',
      input.briefId
    );

    return {
      brief: toBriefRevisionDto(result.brief),
      requirements: result.requirements.map(toRequirementDto),
      conflicts: (result.brief.conflicts ?? []).map(toConflictDto),
      openQuestions: result.brief.openQuestions ?? [],
      latestJob: latestJob ? toJobDto(latestJob) : null,
    };
  }
}
