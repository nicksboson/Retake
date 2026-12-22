import mongoose, { Schema, type Model } from 'mongoose';

export interface AuditEventDoc {
  _id: string;
  workspaceId: string;
  actorId: string;
  action: string;
  resourceType: string;
  resourceId: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

const AuditEventSchema = new Schema<AuditEventDoc>(
  {
    _id: { type: String, required: true },
    workspaceId: { type: String, required: true },
    actorId: { type: String, required: true },
    action: { type: String, required: true },
    resourceType: { type: String, required: true },
    resourceId: { type: String, required: true },
    metadata: { type: Schema.Types.Mixed, default: {} },
    createdAt: { type: Date, required: true, default: () => new Date() },
  },
  { versionKey: false, collection: 'audit_events' }
);

AuditEventSchema.index({ workspaceId: 1, createdAt: -1 });

export const AuditEventModel: Model<AuditEventDoc> =
  (mongoose.models['AuditEvent'] as Model<AuditEventDoc> | undefined) ??
  mongoose.model<AuditEventDoc>('AuditEvent', AuditEventSchema);
