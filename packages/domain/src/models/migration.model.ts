import mongoose, { Schema, type Model } from 'mongoose';

export interface MigrationRecordDoc {
  _id: string;
  appliedAt: Date;
}

const MigrationRecordSchema = new Schema<MigrationRecordDoc>(
  {
    _id: { type: String, required: true },
    appliedAt: { type: Date, required: true, default: () => new Date() },
  },
  { versionKey: false, collection: 'migrations' }
);

export const MigrationRecordModel: Model<MigrationRecordDoc> =
  (mongoose.models['MigrationRecord'] as Model<MigrationRecordDoc> | undefined) ??
  mongoose.model<MigrationRecordDoc>('MigrationRecord', MigrationRecordSchema);
