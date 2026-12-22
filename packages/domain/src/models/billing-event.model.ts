import type { PlanTier } from '@retake/contracts';
import mongoose, { Schema, type Model } from 'mongoose';

export type PaymentOrderStatus = 'created' | 'paid' | 'failed';

export interface PaymentOrderDoc {
  _id: string;
  workspaceId: string;
  userId: string;
  provider: 'razorpay';
  providerOrderId: string;
  providerPaymentId: string | null;
  targetTier: PlanTier;
  amount: number;
  currency: string;
  receipt: string;
  status: PaymentOrderStatus;
  paidAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const PaymentOrderSchema = new Schema<PaymentOrderDoc>(
  {
    _id: { type: String, required: true },
    workspaceId: { type: String, required: true },
    userId: { type: String, required: true },
    provider: { type: String, enum: ['razorpay'], required: true, default: 'razorpay' },
    providerOrderId: { type: String, required: true },
    providerPaymentId: { type: String, default: null },
    targetTier: { type: String, enum: ['free', 'pro'], required: true, default: 'pro' },
    amount: { type: Number, required: true },
    currency: { type: String, required: true },
    receipt: { type: String, required: true },
    status: { type: String, enum: ['created', 'paid', 'failed'], required: true, default: 'created' },
    paidAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false, collection: 'payment_orders' }
);

PaymentOrderSchema.index({ providerOrderId: 1 }, { unique: true });
PaymentOrderSchema.index(
  { providerPaymentId: 1 },
  { unique: true, partialFilterExpression: { providerPaymentId: { $type: 'string' } } }
);
PaymentOrderSchema.index({ workspaceId: 1, createdAt: -1 });

export const PaymentOrderModel: Model<PaymentOrderDoc> =
  (mongoose.models['PaymentOrder'] as Model<PaymentOrderDoc> | undefined) ??
  mongoose.model<PaymentOrderDoc>('PaymentOrder', PaymentOrderSchema);

export interface WebhookEventLogDoc {
  _id: string;
  provider: 'razorpay' | 'clerk';
  eventType: string;
  workspaceId: string | null;
  processedAt: Date;
}

const WebhookEventLogSchema = new Schema<WebhookEventLogDoc>(
  {
    _id: { type: String, required: true },
    provider: { type: String, enum: ['razorpay', 'clerk'], required: true },
    eventType: { type: String, required: true },
    workspaceId: { type: String, default: null },
    processedAt: { type: Date, required: true, default: () => new Date() },
  },
  { timestamps: false, versionKey: false, collection: 'billing_webhook_events' }
);

export const WebhookEventLogModel: Model<WebhookEventLogDoc> =
  (mongoose.models['WebhookEventLog'] as Model<WebhookEventLogDoc> | undefined) ??
  mongoose.model<WebhookEventLogDoc>('WebhookEventLog', WebhookEventLogSchema);
