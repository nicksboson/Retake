import type { JobDto } from '@retake/contracts';
import { AppError } from '../errors/app-error';
import type { JobRecordDoc } from '../models/job-record.model';
import { JobRepository } from '../repositories/job.repository';

export function toJobDto(doc: JobRecordDoc): JobDto {
  return {
    id: doc._id,
    workspaceId: doc.workspaceId,
    kind: doc.kind,
    resourceType: doc.resourceType,
    resourceId: doc.resourceId,
    state: doc.state,
    stepLabel: doc.stepLabel,
    attempts: doc.attempts,
    maxAttempts: doc.maxAttempts,
    modelId: doc.modelId,
    promptVersion: doc.promptVersion,
    failureCode: doc.failureCode,
    failureMessage: doc.failureMessage,
    retryable: doc.retryable,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
    startedAt: doc.startedAt ? doc.startedAt.toISOString() : null,
    completedAt: doc.completedAt ? doc.completedAt.toISOString() : null,
  };
}

export class JobService {
  constructor(private readonly jobRepo = new JobRepository()) {}

  async getJob(input: { workspaceId: string; jobId: string }): Promise<JobDto> {
    const job = await this.jobRepo.findByIdInWorkspace(input.workspaceId, input.jobId);
    if (!job) {
      throw AppError.notFound('Job not found.');
    }
    return toJobDto(job);
  }

  async reconcileStalledJobs(
    requeue: (job: JobRecordDoc) => Promise<void>,
    onExhausted?: (job: JobRecordDoc) => Promise<void>
  ): Promise<{ requeued: number; failed: number }> {
    const pending = await this.jobRepo.findPendingJobsForReconciliation(60_000);
    let requeued = 0;
    let failed = 0;

    for (const job of pending) {
      if (job.attempts >= job.maxAttempts) {
        const marked = await this.jobRepo.markFailed(job._id, {
          failureCode: 'PROVIDER_TIMEOUT',
          failureMessage: 'Background job stopped before completion. Retry to continue.',
          retryable: true,
        });
        if (onExhausted && marked) {
          await onExhausted(marked).catch(() => undefined);
        }
        failed += 1;
        continue;
      }

      try {
        await requeue(job);
        requeued += 1;
      } catch {
        const marked = await this.jobRepo.markFailed(job._id, {
          failureCode: 'INTERNAL_ERROR',
          failureMessage: 'Could not requeue interrupted job. Retry to continue.',
          retryable: true,
        });
        if (onExhausted && marked) {
          await onExhausted(marked).catch(() => undefined);
        }
        failed += 1;
      }
    }

    return { requeued, failed };
  }
}
