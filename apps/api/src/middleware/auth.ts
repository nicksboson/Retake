import { createClerkClient, getAuth } from '@clerk/express';
import { AppError, UserModel, type AuthService } from '@retake/domain';
import type { NextFunction, Request, Response } from 'express';
import type { AppConfig } from '../config/env';

function pickClaimString(claims: Record<string, unknown> | null | undefined, key: string): string | null {
  const val = claims?.[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
}

export function createRequireAuthMiddleware(authService: AuthService, config: AppConfig) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (config.authMode === 'clerk') {
        const clerkAuth = getAuth(req);
        if (!clerkAuth || !clerkAuth.userId) {
          throw AppError.unauthorized('Please sign in with Clerk to access this workspace.');
        }

        const claims = (clerkAuth.sessionClaims ?? null) as Record<string, unknown> | null;
        let email =
          pickClaimString(claims, 'email') ??
          pickClaimString(claims, 'primary_email') ??
          null;
        let displayName =
          pickClaimString(claims, 'name') ??
          pickClaimString(claims, 'full_name') ??
          pickClaimString(claims, 'username') ??
          null;

        const existingUser = await UserModel.findOne({
          identitySubject: clerkAuth.userId,
        }).lean();

        if (
          config.clerkSecretKey &&
          (!existingUser || (!existingUser.email && !email) || existingUser.displayName === 'Reviewer')
        ) {
          try {
            const client = createClerkClient({
              secretKey: config.clerkSecretKey,
              ...(config.clerkPublishableKey ? { publishableKey: config.clerkPublishableKey } : {}),
            });
            const clerkUser = await client.users.getUser(clerkAuth.userId);
            const fullName = [clerkUser.firstName, clerkUser.lastName]
              .filter((s): s is string => Boolean(s && s.trim()))
              .join(' ')
              .trim();
            displayName =
              fullName ||
              clerkUser.username ||
              clerkUser.emailAddresses?.[0]?.emailAddress ||
              displayName;
            email =
              clerkUser.primaryEmailAddress?.emailAddress ??
              clerkUser.emailAddresses?.[0]?.emailAddress ??
              email;
          } catch {
            // Fall back cleanly to JWT claims if Clerk user lookup is unavailable.
          }
        }

        req.auth = await authService.authenticateClerkIdentity({
          identitySubject: clerkAuth.userId,
          displayName: displayName ?? existingUser?.displayName ?? email ?? 'Workspace Reviewer',
          email: email ?? existingUser?.email ?? null,
          sessionId: clerkAuth.sessionId ?? `ses_clerk_${clerkAuth.userId}`,
          freeAnalysisLimit: config.freeAnalysisLimit,
        });
        next();
        return;
      }

      const cookies = req.cookies as Record<string, unknown> | undefined;
      const rawToken =
        cookies && typeof cookies[config.sessionCookieName] === 'string'
          ? (cookies[config.sessionCookieName] as string)
          : '';

      if (!rawToken) {
        throw AppError.unauthorized('Please sign in to access this workspace.');
      }

      const auth = await authService.authenticateToken(rawToken, config.authMode);
      if (!auth) {
        throw AppError.unauthorized('Your session has expired. Please sign in again.');
      }

      req.auth = auth;
      next();
    } catch (err) {
      next(err);
    }
  };
}
