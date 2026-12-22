import mongoose, { Schema, type Model } from 'mongoose';

export interface UserDoc {
  _id: string;
  identitySubject: string;
  displayName: string;
  email: string | null;
  isDevUser: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const UserSchema = new Schema<UserDoc>(
  {
    _id: { type: String, required: true },
    identitySubject: { type: String, required: true },
    displayName: { type: String, required: true },
    email: { type: String, default: null },
    isDevUser: { type: Boolean, required: true, default: false },
  },
  { timestamps: true, versionKey: false, collection: 'users' }
);

UserSchema.index({ identitySubject: 1 }, { unique: true });

export const UserModel: Model<UserDoc> =
  (mongoose.models['User'] as Model<UserDoc> | undefined) ??
  mongoose.model<UserDoc>('User', UserSchema);
