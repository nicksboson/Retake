import type { JobKind, JobResourceType, JobState } from '@retake/contracts';
import type { ClientSession } from 'mongoose';
import { createId } from '../ids/id-generator';
import { JobRecordModel, type JobRecordDoc } from '../models/job-record.model';

export class JobRepository {
  async createQueued(input: {
    id?: string;
    workspaceId: string;
    actorId: string;
    kind: JobKind;
    resourceType: JobResourceType;
    resourceId: string;
    stepLabel: string;
    maxAttempts: number;
    modelId: string | null;
    promptVersion: string | null;
  }): Promise<JobRecordDoc> {
    const created = await JobRecordModel.create({
      _id: input.id ?? createId('job'),
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      kind: input.kind,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      state: 'queued',
      stepLabel: input.stepLabel,
      attempts: 0,
      maxAttempts: input.maxAttempts,
      modelId: input.modelId,
      promptVersion: input.promptVersion,
      failureCode: null,
      failureMessage: null,
      retryable: false,
      startedAt: null,
      completedAt: null,
    });
    return created.toObject();
  }

  async findByIdInWorkspace(workspaceId: string, jobId: string): Promise<JobRecordDoc | null> {
    return JobRecordModel.findOne({ _id: jobId, workspaceId }).lean();
  }

  async findById(jobId: string): Promise<JobRecordDoc | null> {
    return JobRecordModel.findById(jobId).lean();
  }

  async findActiveForResource(
    workspaceId: string,
    kind: JobKind,
    resourceId: string
  ): Promise<JobRecordDoc | null> {
    return JobRecordModel.findOne({
      workspaceId,
      kind,
      resourceId,
      state: { $in: ['queued', 'running'] },
    })
      .sort({ createdAt: -1 })
      .lean();
  }

  async findLatestForResource(
    workspaceId: string,
    kind: JobKind,
    resourceId: string
  ): Promise<JobRecordDoc | null> {
    return JobRecordModel.findOne({
      workspaceId,
      kind,
      resourceId,
    })
      .sort({ createdAt: -1 })
      .lean();
  }

  async markRunning(jobId: string, attempts: number, stepLabel?: string): Promise<JobRecordDoc | null> {
    return JobRecordModel.findOneAndUpdate(
      { _id: jobId, state: { $in: ['queued', 'running'] } },
      {
        $set: {
          state: 'running' satisfies JobState,
          attempts,
          ...(stepLabel ? { stepLabel } : {}),
          startedAt: new Date(),
          failureCode: null,
          failureMessage: null,
        },
      },
      { new: true }
    ).lean();
  }

  async markSucceeded(
    jobId: string,
    metadata?: { modelId?: string | null; promptVersion?: string | null; stepLabel?: string },
    session?: ClientSession
  ): Promise<JobRecordDoc | null> {
    return JobRecordModel.findOneAndUpdate(
      { _id: jobId, state: { $in: ['queued', 'running'] } },
      {
        $set: {
          state: 'succeeded' satisfies JobState,
          stepLabel: metadata?.stepLabel ?? 'Extraction complete',
          ...(metadata?.modelId !== undefined ? { modelId: metadata.modelId } : {}),
          ...(metadata?.promptVersion !== undefined
            ? { promptVersion: metadata.promptVersion }
            : {}),
          failureCode: null,
          failureMessage: null,
          retryable: false,
          completedAt: new Date(),
        },
      },
      { new: true, session: session ?? null }
    ).lean();
  }

  async markFailed(
    jobId: string,
    input: {
      failureCode: string;
      failureMessage: string;
      retryable: boolean;
      attempts?: number;
      stepLabel?: string;
    }
  ): Promise<JobRecordDoc | null> {
    return JobRecordModel.findOneAndUpdate(
      { _id: jobId, state: { $in: ['queued', 'running'] } },
      {
        $set: {
          state: 'failed' satisfies JobState,
          stepLabel: input.stepLabel ?? 'Extraction failed',
          failureCode: input.failureCode,
          failureMessage: input.failureMessage,
          retryable: input.retryable,
          ...(input.attempts !== undefined ? { attempts: input.attempts } : {}),
          completedAt: new Date(),
        },
      },
      { new: true }
    ).lean();
  }

  async markCancelled(jobId: string, reason?: string): Promise<JobRecordDoc | null> {
    return JobRecordModel.findOneAndUpdate(
      { _id: jobId, state: { $in: ['queued', 'running'] } },
      {
        $set: {
          state: 'cancelled' satisfies JobState,
          stepLabel: reason ?? 'Cancelled',
          completedAt: new Date(),
        },
      },
      { new: true }
    ).lean();
  }

  async listByResourceInWorkspace(
    workspaceId: string,
    resourceId: string
  ): Promise<JobRecordDoc[]> {
    return JobRecordModel.find({ workspaceId, resourceId })
      .sort({ createdAt: 1 })
      .lean();
  }

  async cancelActiveForResource(
    workspaceId: string,
    resourceId: string,
    reason = 'Cancelled by reviewer'
  ): Promise<JobRecordDoc[]> {
    const active = await JobRecordModel.find({
      workspaceId,
      resourceId,
      state: { $in: ['queued', 'running'] },
    }).lean();

    if (active.length === 0) {
      return [];
    }

    await JobRecordModel.updateMany(
      {
        workspaceId,
        resourceId,
        state: { $in: ['queued', 'running'] },
      },
      {
        $set: {
          state: 'cancelled' satisfies JobState,
          stepLabel: reason,
          completedAt: new Date(),
        },
      }
    );

    return JobRecordModel.find({
      _id: { $in: active.map((j) => j._id) },
    }).lean();
  }

  async findPendingJobsForReconciliation(olderThanMs = 60_000): Promise<JobRecordDoc[]> {
    const cutoff = new Date(Date.now() - olderThanMs);
    return JobRecordModel.find({
      state: { $in: ['queued', 'running'] },
      updatedAt: { $lt: cutoff },
    })
      .sort({ createdAt: 1 })
      .limit(100)
      .lean();
  }
}
