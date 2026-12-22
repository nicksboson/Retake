import mongoose, { Schema, type Model } from 'mongoose';

export interface IdempotencyRecordDoc {
  _id: string;
  workspaceId: string;
  actorId: string;
  method: string;
  path: string;
  key: string;
  requestHash: string;
  statusCode: number;
  responseBody: Record<string, unknown>;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const IdempotencyRecordSchema = new Schema<IdempotencyRecordDoc>(
  {
    _id: { type: String, required: true },
    workspaceId: { type: String, required: true },
    actorId: { type: String, required: true },
    method: { type: String, required: true },
    path: { type: String, required: true },
    key: { type: String, required: true },
    requestHash: { type: String, required: true },
    statusCode: { type: Number, required: true },
    responseBody: { type: Schema.Types.Mixed, required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true, versionKey: false, collection: 'idempotency_records' }
);

IdempotencyRecordSchema.index(
  { workspaceId: 1, actorId: 1, method: 1, path: 1, key: 1 },
  { unique: true }
);
IdempotencyRecordSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const IdempotencyRecordModel: Model<IdempotencyRecordDoc> =
  (mongoose.models['IdempotencyRecord'] as Model<IdempotencyRecordDoc> | undefined) ??
  mongoose.model<IdempotencyRecordDoc>('IdempotencyRecord', IdempotencyRecordSchema);
