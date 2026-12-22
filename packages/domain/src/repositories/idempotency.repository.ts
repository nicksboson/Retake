import type { ClientSession } from 'mongoose';
import { createId } from '../ids/id-generator';
import { IdempotencyRecordModel, type IdempotencyRecordDoc } from '../models/idempotency-record.model';

export class IdempotencyRepository {
  async findRecord(input: {
    workspaceId: string;
    actorId: string;
    method: string;
    path: string;
    key: string;
  }): Promise<IdempotencyRecordDoc | null> {
    return IdempotencyRecordModel.findOne({
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      method: input.method,
      path: input.path,
      key: input.key,
      expiresAt: { $gt: new Date() },
    }).lean();
  }

  async saveRecord(
    input: {
      workspaceId: string;
      actorId: string;
      method: string;
      path: string;
      key: string;
      requestHash: string;
      statusCode: number;
      responseBody: Record<string, unknown>;
      ttlHours?: number;
    },
    session?: ClientSession
  ): Promise<IdempotencyRecordDoc> {
    const expiresAt = new Date(Date.now() + (input.ttlHours ?? 24) * 3600 * 1000);
    const docs = await IdempotencyRecordModel.create(
      [
        {
          _id: createId('idem'),
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          method: input.method,
          path: input.path,
          key: input.key,
          requestHash: input.requestHash,
          statusCode: input.statusCode,
          responseBody: input.responseBody,
          expiresAt,
        },
      ],
      session ? { session } : undefined
    );

    const created = docs[0];
    if (!created) {
      throw new Error('Failed to persist idempotency record.');
    }
    return created.toObject();
  }
}
