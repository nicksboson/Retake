import { AppError, type AuthService } from '@retake/domain';
import { Router } from 'express';
import type { AppConfig } from '../../config/env';
import { asyncHandler } from '../../lib/async-handler';
import { createRequireAuthMiddleware } from '../../middleware/auth';
import { requireCsrfToken } from '../../middleware/csrf';

export function createAuthRouter(authService: AuthService, config: AppConfig): Router {
  const router = Router();
  const requireAuth = createRequireAuthMiddleware(authService, config);

  router.get(
    '/session',
    requireAuth,
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      res.status(200).json({
        user: {
          id: auth.userId,
          displayName: auth.displayName,
          email: auth.email,
          isDevUser: auth.isDevUser,
        },
        workspace: {
          id: auth.workspaceId,
          name: auth.workspaceName,
          role: auth.role,
          planTier: auth.planTier,
        },
        csrfToken: auth.csrfToken,
        authMode: auth.authMode,
      });
    })
  );

  router.post(
    '/dev-session',
    asyncHandler(async (req, res) => {
      if (config.nodeEnv === 'production' || config.authMode !== 'dev') {
        throw AppError.forbidden('Development authentication is disabled.');
      }

      const origin = req.header('origin');
      if (origin && !config.corsOrigins.includes(origin)) {
        throw AppError.forbidden('Origin not allowed for session initialization.');
      }

      const { rawSessionToken, session } = await authService.createDevSession({
        nodeEnv: config.nodeEnv,
        authMode: config.authMode,
        identitySubject: config.devUserSubject,
        displayName: config.devUserName,
        workspaceName: config.devWorkspaceName,
        ttlHours: config.sessionTtlHours,
      });

      res.cookie(config.sessionCookieName, rawSessionToken, {
        httpOnly: true,
        sameSite: 'lax',
        secure: false,
        path: '/',
        maxAge: config.sessionTtlHours * 3600 * 1000,
      });

      res.status(201).json(session);
    })
  );

  router.post(
    '/logout',
    requireAuth,
    requireCsrfToken,
    asyncHandler(async (req, res) => {
      const cookies = req.cookies as Record<string, unknown> | undefined;
      const rawToken =
        cookies && typeof cookies[config.sessionCookieName] === 'string'
          ? (cookies[config.sessionCookieName] as string)
          : '';

      if (rawToken) {
        await authService.revokeSessionToken(rawToken);
      }

      res.clearCookie(config.sessionCookieName, {
        httpOnly: true,
        sameSite: 'lax',
        secure: config.nodeEnv === 'production',
        path: '/',
      });
      res.status(204).send();
    })
  );

  return router;
}
