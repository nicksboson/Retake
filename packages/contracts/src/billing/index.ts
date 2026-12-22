import { z } from 'zod';

export const FREE_TIER_ANALYSIS_LIMIT = 3;
export const PRO_TIER_ANALYSIS_LIMIT = 50;
export const PRO_PLAN_CURRENCY = 'USD';
export const PRO_PLAN_AMOUNT_SUBUNITS = 4900;

export const PlanTierSchema = z.enum(['free', 'pro']);
export type PlanTier = z.infer<typeof PlanTierSchema>;

export const BillingStatusResponseSchema = z.object({
  workspaceId: z.string(),
  planTier: PlanTierSchema,
  analysisLimit: z.number().int().nonnegative(),
  analysesCompleted: z.number().int().nonnegative(),
  analysesReserved: z.number().int().nonnegative(),
  remainingAnalyses: z.number().int().nonnegative(),
  freeSampleLimit: z.number().int().nonnegative(),
  freeSampleUsed: z.number().int().nonnegative(),
  razorpayConfigured: z.boolean(),
  razorpayKeyId: z.string().nullable(),
  proPriceDisplay: z.string(),
  proCurrency: z.string(),
  proAmountSubunits: z.number().int().positive(),
  upgradedAt: z.string().datetime().nullable(),
});
export type BillingStatusResponse = z.infer<typeof BillingStatusResponseSchema>;

export const CreateRazorpayOrderResponseSchema = z.object({
  orderId: z.string(),
  amount: z.number().int().positive(),
  currency: z.string(),
  keyId: z.string(),
  workspaceId: z.string(),
  receipt: z.string(),
  planTier: z.literal('pro'),
  description: z.string(),
  prefillName: z.string().nullable(),
  prefillEmail: z.string().nullable(),
});
export type CreateRazorpayOrderResponse = z.infer<typeof CreateRazorpayOrderResponseSchema>;

export const VerifyRazorpayPaymentInputSchema = z.object({
  razorpay_order_id: z.string().trim().min(1, 'razorpay_order_id is required.'),
  razorpay_payment_id: z.string().trim().min(1, 'razorpay_payment_id is required.'),
  razorpay_signature: z.string().trim().min(1, 'razorpay_signature is required.'),
});
export type VerifyRazorpayPaymentInput = z.infer<typeof VerifyRazorpayPaymentInputSchema>;

export const VerifyRazorpayPaymentResponseSchema = z.object({
  verified: z.boolean(),
  paymentId: z.string(),
  orderId: z.string(),
  billing: BillingStatusResponseSchema,
});
export type VerifyRazorpayPaymentResponse = z.infer<typeof VerifyRazorpayPaymentResponseSchema>;

export const SampleDemoResponseSchema = z.object({
  campaignId: z.string(),
  videoId: z.string(),
  runId: z.string(),
  alreadyCreated: z.boolean(),
  billing: BillingStatusResponseSchema,
});
export type SampleDemoResponse = z.infer<typeof SampleDemoResponseSchema>;
