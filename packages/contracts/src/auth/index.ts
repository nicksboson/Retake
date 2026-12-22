import { z } from 'zod';

export const WorkspaceRoleSchema = z.enum(['owner', 'reviewer']);
export type WorkspaceRole = z.infer<typeof WorkspaceRoleSchema>;

export const AuthModeSchema = z.enum(['dev', 'oidc', 'clerk']);
export type AuthMode = z.infer<typeof AuthModeSchema>;

export const AuthSessionResponseSchema = z.object({
  user: z.object({
    id: z.string(),
    displayName: z.string(),
    email: z.string().nullable().optional(),
    isDevUser: z.boolean(),
  }),
  workspace: z.object({
    id: z.string(),
    name: z.string(),
    role: WorkspaceRoleSchema,
    planTier: z.enum(['free', 'pro']).optional(),
  }),
  csrfToken: z.string(),
  authMode: AuthModeSchema,
});

export type AuthSessionResponse = z.infer<typeof AuthSessionResponseSchema>;
