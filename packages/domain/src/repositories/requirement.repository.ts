import type {
  RequirementCategory,
  RequirementExpectedUnit,
  RequirementModality,
  RequirementOperator,
  RequirementPriority,
  RequirementProvenance,
  RequirementVerificationMode,
  RequirementVerificationWarning,
} from '@retake/contracts';
import type { ClientSession } from 'mongoose';
import { createId } from '../ids/id-generator';
import { RequirementModel, type RequirementDoc } from '../models/requirement.model';

export interface CreateRequirementInput {
  id?: string;
  workspaceId: string;
  campaignId: string;
  briefId: string;
  orderIndex: number;
  label: string;
  rule: string;
  sourceQuote: string | null;
  sourceLocator: string | null;
  category: RequirementCategory;
  modality: RequirementModality;
  priority: RequirementPriority;
  verificationMode: RequirementVerificationMode;
  expectedValue: string | number | boolean | null;
  expectedUnit: RequirementExpectedUnit | null;
  operator: RequirementOperator;
  provenance: RequirementProvenance;
  quoteVerified: boolean;
  verificationWarning: RequirementVerificationWarning | null;
  matchedParagraphIds: string[];
}

export class RequirementRepository {
  async findByBriefInWorkspace(
    workspaceId: string,
    briefId: string,
    session?: ClientSession
  ): Promise<RequirementDoc[]> {
    return RequirementModel.find({ workspaceId, briefId })
      .sort({ orderIndex: 1, _id: 1 })
      .session(session ?? null)
      .lean();
  }

  async countByBriefInWorkspace(
    workspaceId: string,
    briefId: string,
    session?: ClientSession
  ): Promise<number> {
    return RequirementModel.countDocuments({ workspaceId, briefId }).session(session ?? null);
  }

  async replaceForBriefInWorkspace(
    workspaceId: string,
    briefId: string,
    items: CreateRequirementInput[],
    session?: ClientSession
  ): Promise<RequirementDoc[]> {
    await RequirementModel.deleteMany({ workspaceId, briefId }, session ? { session } : undefined);

    if (items.length === 0) {
      return [];
    }

    await RequirementModel.insertMany(
      items.map((item, idx) => ({
        _id: item.id ?? createId('rqt'),
        workspaceId: item.workspaceId,
        campaignId: item.campaignId,
        briefId: item.briefId,
        orderIndex: idx,
        label: item.label,
        rule: item.rule,
        sourceQuote: item.sourceQuote,
        sourceLocator: item.sourceLocator,
        category: item.category,
        modality: item.modality,
        priority: item.priority,
        verificationMode: item.verificationMode,
        expectedValue: item.expectedValue,
        expectedUnit: item.expectedUnit,
        operator: item.operator,
        provenance: item.provenance,
        quoteVerified: item.quoteVerified,
        verificationWarning: item.verificationWarning,
        matchedParagraphIds: item.matchedParagraphIds,
      })),
      session ? { session, ordered: true } : { ordered: true }
    );

    return this.findByBriefInWorkspace(workspaceId, briefId, session);
  }
}
