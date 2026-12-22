import type { FindingDto } from './findings/index';
import { z } from 'zod';
const single = z
  .string()
  .min(1)
  .max(250)
  .regex(/^[^\r\n\0]+$/)
  .refine((s) => !!s.trim());
export const address = z
  .string()
  .max(254)
  .email()
  .regex(/^[^\s,;<>]+$/);
export const message = z.object({
  recipient: z.union([address, z.literal('')]),
  subject: single,
  body: z
    .string()
    .min(1)
    .max(30000)
    .refine((s) => !!s.trim() && !s.includes('\0')),
});
export const generation = z
  .object({
    selected: z.array(z.object({ id: z.string(), revision: z.number().int().positive() })).max(300),
    tone: z.enum(['formal', 'friendly', 'direct']),
    approval: z.boolean(),
    excludeDisputes: z.boolean(),
    expectedRevision: z.number().int().nonnegative(),
    writer: z.enum(['template', 'groq']),
  })
  .strict();
export type Generation = z.infer<typeof generation>;
export type Message = z.infer<typeof message>;
export type Draft = Message & {
  id: string;
  revision: number;
  selected: Generation['selected'];
  summary: string;
  status: 'draft' | 'sending' | 'sent' | 'unknown' | 'simulated' | 'failed';
  stale: boolean;
  writer: string;
  approval: boolean;
  sender: string;
};
export type MailView = {
  draft: Draft | null;
  sender: string;
  connected: boolean;
  configured: boolean;
  mode: 'sink' | 'live' | 'disabled';
  ai: boolean;
  conflicts: number;
  approvalAllowed: boolean;
};

// A finding selection points to the immutable assessment text, never to private annotations.
export function findingCorrection(f: FindingDto) {
  if (f.effectiveVerdict !== 'failed' && f.effectiveVerdict !== 'uncertain') return null;
  const clarification = f.effectiveVerdict === 'uncertain' || !!(f.conflictNotice && !f.override);
  const evidence = f.evidenceRefs.find((e) => e.startMs !== null);
  const label = f.requirementLabel?.trim() || 'Campaign requirement';
  const rule = f.requirementRule.trim();
  const fix = f.suggestedFix?.trim();
  const action = clarification
    ? 'Could you confirm how this requirement is met and share any relevant details?'
    : fix && fix !== rule
      ? fix
      : 'Please update the video to meet this requirement.';
  return {
    id: 'finding:' + f.id,
    revision: Date.parse(f.updatedAt),
    startMs: evidence?.startMs ?? null,
    endMs: evidence?.endMs ?? null,
    clarification,
    body: [
      label,
      rule && rule !== label ? '   Campaign brief: ' + rule : '',
      '   ' + (clarification ? 'Please confirm: ' : 'Requested change: ') + action,
    ]
      .filter(Boolean)
      .join('\n'),
  };
}
