import {
  FREE_TIER_ANALYSIS_LIMIT,
  PRO_TIER_ANALYSIS_LIMIT,
  type BillingStatusResponse,
  type QuotaState,
} from '@retake/contracts';
import type { ClientSession } from 'mongoose';
import { AppError } from '../errors/app-error';
import { AnalysisRunModel } from '../models/analysis-run.model';
import { WorkspaceModel, type WorkspaceDoc } from '../models/workspace.model';

export const FREE_SAMPLE_LIMIT = 1;

export interface BillingDisplayConfig {
  razorpayKeyId?: string | undefined;
  razorpayKeySecret?: string | undefined;
  proCurrency: string;
  proAmountSubunits: number;
  freeAnalysisLimit?: number;
  proAnalysisLimit?: number;
}

export function formatBillingPrice(amountSubunits: number, currency: string): string {
  const major = amountSubunits / 100;
  if (currency.toUpperCase() === 'USD') {
    return `$${Number.isInteger(major) ? major : major.toFixed(2)}/mo`;
  }
  if (currency.toUpperCase() === 'INR') {
    return `₹${Number.isInteger(major) ? major.toLocaleString('en-IN') : major.toFixed(2)}/mo`;
  }
  return `${currency.toUpperCase()} ${major.toFixed(2)}/mo`;
}

export function toBillingStatusDto(
  workspace: WorkspaceDoc,
  config: BillingDisplayConfig
): BillingStatusResponse {
  const planTier = workspace.planTier ?? 'free';
  const analysisLimit =
    workspace.analysisLimit ??
    (planTier === 'pro'
      ? (config.proAnalysisLimit ?? PRO_TIER_ANALYSIS_LIMIT)
      : (config.freeAnalysisLimit ?? FREE_TIER_ANALYSIS_LIMIT));
  const analysesCompleted = workspace.analysesCompleted ?? 0;
  const analysesReserved = workspace.analysesReserved ?? 0;
  const remainingAnalyses = Math.max(0, analysisLimit - analysesCompleted - analysesReserved);

  return {
    workspaceId: workspace._id,
    planTier,
    analysisLimit,
    analysesCompleted,
    analysesReserved,
    remainingAnalyses,
    freeSampleLimit: FREE_SAMPLE_LIMIT,
    freeSampleUsed: workspace.freeSampleUsed ?? 0,
    razorpayConfigured: Boolean(config.razorpayKeyId && config.razorpayKeySecret),
    razorpayKeyId: config.razorpayKeyId ?? null,
    proPriceDisplay: formatBillingPrice(config.proAmountSubunits, config.proCurrency),
    proCurrency: config.proCurrency,
    proAmountSubunits: config.proAmountSubunits,
    upgradedAt: workspace.upgradedAt ? workspace.upgradedAt.toISOString() : null,
  };
}

export class QuotaService {
  async reserveForNewRun(input: {
    workspaceId: string;
    isSample?: boolean;
    session?: ClientSession;
  }): Promise<{ quotaState: QuotaState; isSample: boolean }> {
    if (input.isSample) {
      const updated = await WorkspaceModel.findOneAndUpdate(
        {
          _id: input.workspaceId,
          $expr: {
            $lt: [{ $ifNull: ['$freeSampleUsed', 0] }, FREE_SAMPLE_LIMIT],
          },
        },
        { $inc: { freeSampleUsed: 1 } },
        { new: true, session: input.session ?? null }
      ).lean();

      if (!updated) {
        throw AppError.paymentRequired(
          'QUOTA_EXCEEDED',
          'Your free sample analysis has already been used. Start a workspace analysis or upgrade to Pro.'
        );
      }

      return { quotaState: 'sample', isSample: true };
    }

    const reserved = await WorkspaceModel.findOneAndUpdate(
      {
        _id: input.workspaceId,
        $expr: {
          $lt: [
            {
              $add: [
                { $ifNull: ['$analysesCompleted', 0] },
                { $ifNull: ['$analysesReserved', 0] },
              ],
            },
            { $ifNull: ['$analysisLimit', FREE_TIER_ANALYSIS_LIMIT] },
          ],
        },
      },
      { $inc: { analysesReserved: 1 } },
      { new: true, session: input.session ?? null }
    ).lean();

    if (!reserved) {
      const ws = await WorkspaceModel.findById(input.workspaceId)
        .session(input.session ?? null)
        .lean();
      const limit = ws?.analysisLimit ?? FREE_TIER_ANALYSIS_LIMIT;
      const tier = ws?.planTier ?? 'free';
      throw AppError.paymentRequired(
        'QUOTA_EXCEEDED',
        tier === 'free'
          ? `Free plan limit reached (${limit} analyses). Existing notes and drafts stay accessible — upgrade to Pro for ${PRO_TIER_ANALYSIS_LIMIT} analyses.`
          : `Monthly Pro analysis limit reached (${limit} analyses).`,
        {
          planTier: tier,
          analysisLimit: limit,
          analysesCompleted: ws?.analysesCompleted ?? limit,
          analysesReserved: ws?.analysesReserved ?? 0,
        }
      );
    }

    return { quotaState: 'reserved', isSample: false };
  }

  async reReserveIfReleased(input: {
    workspaceId: string;
    runId: string;
    session?: ClientSession;
  }): Promise<void> {
    const run = await AnalysisRunModel.findOne({
      _id: input.runId,
      workspaceId: input.workspaceId,
    })
      .session(input.session ?? null)
      .lean();

    if (!run || run.quotaState !== 'released') {
      return;
    }

    await this.reserveForNewRun({
      workspaceId: input.workspaceId,
      isSample: false,
      ...(input.session ? { session: input.session } : {}),
    });

    await AnalysisRunModel.updateOne(
      { _id: input.runId, workspaceId: input.workspaceId, quotaState: 'released' },
      { $set: { quotaState: 'reserved' } },
      input.session ? { session: input.session } : undefined
    );
  }

  async settleReservedRun(
    workspaceId: string,
    runId: string,
    session?: ClientSession
  ): Promise<boolean> {
    const settledRun = await AnalysisRunModel.findOneAndUpdate(
      { _id: runId, workspaceId, quotaState: 'reserved' },
      { $set: { quotaState: 'settled' satisfies QuotaState } },
      { new: true, session: session ?? null }
    ).lean();

    if (!settledRun) {
      return false;
    }

    const decremented = await WorkspaceModel.updateOne(
      { _id: workspaceId, analysesReserved: { $gt: 0 } },
      { $inc: { analysesReserved: -1, analysesCompleted: 1 } },
      session ? { session } : undefined
    );

    if (decremented.modifiedCount === 0) {
      await WorkspaceModel.updateOne(
        { _id: workspaceId },
        { $inc: { analysesCompleted: 1 } },
        session ? { session } : undefined
      );
    }

    return true;
  }

  async releaseReservedRun(
    workspaceId: string,
    runId: string,
    session?: ClientSession
  ): Promise<boolean> {
    const releasedRun = await AnalysisRunModel.findOneAndUpdate(
      { _id: runId, workspaceId, quotaState: 'reserved' },
      { $set: { quotaState: 'released' satisfies QuotaState } },
      { new: true, session: session ?? null }
    ).lean();

    if (!releasedRun) {
      return false;
    }

    await WorkspaceModel.updateOne(
      { _id: workspaceId, analysesReserved: { $gt: 0 } },
      { $inc: { analysesReserved: -1 } },
      session ? { session } : undefined
    );

    return true;
  }
}
