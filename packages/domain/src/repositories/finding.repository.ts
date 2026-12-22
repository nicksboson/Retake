import type { FindingVerdict } from '@retake/contracts';
import type { ClientSession } from 'mongoose';
import { createId } from '../ids/id-generator';
import { FindingModel, type FindingDoc } from '../models/finding.model';
import type { EvaluatedFindingCandidate } from '../policies/deterministic-assessment';

export class FindingRepository {
  async replaceFindingsForRun(
    input: {
      workspaceId: string;
      runId: string;
      campaignId: string;
      videoId: string;
      videoVersion: number;
      briefId: string;
      briefRevision: number;
      findings: EvaluatedFindingCandidate[];
    },
    session?: ClientSession
  ): Promise<FindingDoc[]> {
    await FindingModel.deleteMany(
      { workspaceId: input.workspaceId, runId: input.runId },
      session ? { session } : undefined
    );

    if (input.findings.length === 0) {
      return [];
    }

    const docs = await FindingModel.create(
      input.findings.map((f) => ({
        _id: createId('fnd'),
        workspaceId: input.workspaceId,
        runId: input.runId,
        campaignId: input.campaignId,
        videoId: input.videoId,
        videoVersion: input.videoVersion,
        briefId: input.briefId,
        briefRevision: input.briefRevision,
        requirementId: f.requirementId,
        requirementOrderIndex: f.requirementOrderIndex,
        requirementLabel: f.requirementLabel,
        requirementRule: f.requirementRule,
        requirementCategory: f.requirementCategory,
        requirementModality: f.requirementModality,
        requirementPriority: f.requirementPriority,
        requirementVerificationMode: f.requirementVerificationMode,
        evaluationMode: f.evaluationMode,
        verdict: f.verdict,
        effectiveVerdict: f.verdict,
        confidence: f.confidence,
        rationale: f.rationale,
        suggestedFix: f.suggestedFix,
        suggestedInsertMs: f.suggestedInsertMs,
        evidenceRefs: f.evidenceRefs,
        occurrenceCount: f.occurrenceCount,
        uncertaintyReasons: f.uncertaintyReasons,
        conflictNotice: f.conflictNotice,
        modelId: f.modelId,
        promptVersion: f.promptVersion,
        override: null,
      })),
      session ? { session, ordered: true } : undefined
    );

    return docs.map((d) => d.toObject());
  }

  async listByRunInWorkspace(
    workspaceId: string,
    runId: string,
    session?: ClientSession
  ): Promise<FindingDoc[]> {
    return FindingModel.find({ workspaceId, runId })
      .sort({ requirementOrderIndex: 1, _id: 1 })
      .session(session ?? null)
      .lean();
  }

  async findByIdInWorkspace(
    workspaceId: string,
    findingId: string,
    session?: ClientSession
  ): Promise<FindingDoc | null> {
    return FindingModel.findOne({ _id: findingId, workspaceId })
      .session(session ?? null)
      .lean();
  }

  async applyOverride(input: {
    workspaceId: string;
    findingId: string;
    verdict: FindingVerdict;
    reason: string;
    actorId: string;
  }): Promise<FindingDoc | null> {
    return FindingModel.findOneAndUpdate(
      { _id: input.findingId, workspaceId: input.workspaceId },
      {
        $set: {
          effectiveVerdict: input.verdict,
          override: {
            verdict: input.verdict,
            reason: input.reason,
            overriddenBy: input.actorId,
            overriddenAt: new Date(),
          },
        },
      },
      { new: true }
    ).lean();
  }

  async countByRunInWorkspace(workspaceId: string, runId: string): Promise<number> {
    return FindingModel.countDocuments({ workspaceId, runId });
  }
}
