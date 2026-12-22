import type { ClientSession } from 'mongoose';
import { createId } from '../ids/id-generator';
import { AuditEventModel, type AuditEventDoc } from '../models/audit-event.model';

export class AuditRepository {
  async record(
    input: {
      workspaceId: string;
      actorId: string;
      action: string;
      resourceType: string;
      resourceId: string;
      metadata?: Record<string, unknown>;
    },
    session?: ClientSession
  ): Promise<AuditEventDoc> {
    const docs = await AuditEventModel.create(
      [
        {
          _id: createId('aud'),
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          action: input.action,
          resourceType: input.resourceType,
          resourceId: input.resourceId,
          metadata: input.metadata ?? {},
          createdAt: new Date(),
        },
      ],
      session ? { session } : undefined
    );

    const created = docs[0];
    if (!created) {
      throw new Error('Failed to create audit event.');
    }
    return created.toObject();
  }
}
