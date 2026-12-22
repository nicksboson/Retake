import type { AuthMode, AuthSessionResponse, PlanTier, WorkspaceRole } from '@retake/contracts';
import { FREE_TIER_ANALYSIS_LIMIT } from '@retake/contracts';
import { AppError } from '../errors/app-error';
import { createOpaqueToken, hashSha256 } from '../ids/id-generator';
import { AuthRepository } from '../repositories/auth.repository';

export interface AuthenticatedContext {
  sessionId: string;
  userId: string;
  identitySubject?: string;
  displayName: string;
  email: string | null;
  isDevUser: boolean;
  workspaceId: string;
  workspaceName: string;
  planTier: PlanTier;
  role: WorkspaceRole;
  csrfToken: string;
  authMode: AuthMode;
  viaBearer?: boolean;
}

export function assertAuthConfigurationSafe(input: {
  nodeEnv: string;
  authMode: AuthMode;
}): void {
  if (input.nodeEnv === 'production' && input.authMode === 'dev') {
    throw new Error(
      'SECURITY ERROR: AUTH_MODE=dev is forbidden when NODE_ENV=production. Configure OIDC authentication before starting in production.'
    );
  }
}

export class AuthService {
  constructor(private readonly authRepo = new AuthRepository()) {}

  async createDevSession(input: {
    nodeEnv: string;
    authMode: AuthMode;
    identitySubject: string;
    displayName: string;
    workspaceName: string;
    workspaceSlug?: string;
    ttlHours?: number;
  }): Promise<{ rawSessionToken: string; session: AuthSessionResponse }> {
    assertAuthConfigurationSafe({ nodeEnv: input.nodeEnv, authMode: input.authMode });

    if (input.authMode !== 'dev') {
      throw AppError.forbidden('Development login is disabled.');
    }

    const user = await this.authRepo.findOrCreateUser({
      identitySubject: input.identitySubject,
      displayName: input.displayName,
      isDevUser: true,
    });

    const workspace = await this.authRepo.findOrCreateWorkspaceBySlug({
      slug: input.workspaceSlug ?? 'dev-default-workspace',
      name: input.workspaceName,
    });

    const membership = await this.authRepo.ensureMembership({
      workspaceId: workspace._id,
      userId: user._id,
      role: 'owner',
    });

    const rawSessionToken = createOpaqueToken(32);
    const tokenHash = hashSha256(rawSessionToken);
    const csrfToken = createOpaqueToken(24);
    const expiresAt = new Date(Date.now() + (input.ttlHours ?? 24) * 3600 * 1000);

    await this.authRepo.createSession({
      tokenHash,
      userId: user._id,
      workspaceId: workspace._id,
      csrfToken,
      expiresAt,
    });

    return {
      rawSessionToken,
      session: {
        user: {
          id: user._id,
          displayName: user.displayName,
          email: user.email,
          isDevUser: user.isDevUser,
        },
        workspace: {
          id: workspace._id,
          name: workspace.name,
          role: membership.role,
          planTier: workspace.planTier ?? 'free',
        },
        csrfToken,
        authMode: input.authMode,
      },
    };
  }

  async createWorkspaceUserSession(input: {
    identitySubject: string;
    displayName: string;
    workspaceName: string;
    role?: WorkspaceRole;
    isDevUser?: boolean;
    ttlHours?: number;
    authMode?: AuthMode;
  }): Promise<{ rawSessionToken: string; session: AuthSessionResponse }> {
    const user = await this.authRepo.findOrCreateUser({
      identitySubject: input.identitySubject,
      displayName: input.displayName,
      isDevUser: input.isDevUser ?? false,
    });

    const workspace = await this.authRepo.createWorkspace({
      name: input.workspaceName,
    });

    const membership = await this.authRepo.ensureMembership({
      workspaceId: workspace._id,
      userId: user._id,
      role: input.role ?? 'owner',
    });

    const rawSessionToken = createOpaqueToken(32);
    const tokenHash = hashSha256(rawSessionToken);
    const csrfToken = createOpaqueToken(24);
    const expiresAt = new Date(Date.now() + (input.ttlHours ?? 24) * 3600 * 1000);

    await this.authRepo.createSession({
      tokenHash,
      userId: user._id,
      workspaceId: workspace._id,
      csrfToken,
      expiresAt,
    });

    return {
      rawSessionToken,
      session: {
        user: {
          id: user._id,
          displayName: user.displayName,
          email: user.email,
          isDevUser: user.isDevUser,
        },
        workspace: {
          id: workspace._id,
          name: workspace.name,
          role: membership.role,
          planTier: workspace.planTier ?? 'free',
        },
        csrfToken,
        authMode: input.authMode ?? 'dev',
      },
    };
  }

  async authenticateToken(rawToken: string, authMode: AuthMode): Promise<AuthenticatedContext | null> {
    if (!rawToken) return null;
    const tokenHash = hashSha256(rawToken);
    const found = await this.authRepo.findActiveSessionContext(tokenHash);
    if (!found) {
      return null;
    }

    return {
      sessionId: found.session._id,
      userId: found.user._id,
      identitySubject: found.user.identitySubject,
      displayName: found.user.displayName,
      email: found.user.email ?? null,
      isDevUser: found.user.isDevUser,
      workspaceId: found.workspace._id,
      workspaceName: found.workspace.name,
      planTier: found.workspace.planTier ?? 'free',
      role: found.membership.role,
      csrfToken: found.session.csrfToken,
      authMode,
    };
  }

  async authenticateClerkIdentity(input: {
    identitySubject: string;
    displayName: string;
    email?: string | null;
    sessionId: string;
    freeAnalysisLimit?: number;
  }): Promise<AuthenticatedContext> {
    const context = await this.authRepo.findOrCreateFreshWorkspaceContext({
      identitySubject: input.identitySubject,
      displayName: input.displayName,
      email: input.email ?? null,
      freeAnalysisLimit: input.freeAnalysisLimit ?? FREE_TIER_ANALYSIS_LIMIT,
    });

    return {
      sessionId: input.sessionId,
      userId: context.user._id,
      identitySubject: context.user.identitySubject,
      displayName: context.user.displayName,
      email: context.user.email ?? null,
      isDevUser: false,
      workspaceId: context.workspace._id,
      workspaceName: context.workspace.name,
      planTier: context.workspace.planTier ?? 'free',
      role: context.membership.role,
      csrfToken: 'bearer_clerk_session',
      authMode: 'clerk',
      viaBearer: true,
    };
  }

  async revokeSessionToken(rawToken: string): Promise<void> {
    if (!rawToken) return;
    await this.authRepo.deleteSessionByTokenHash(hashSha256(rawToken));
  }
}
