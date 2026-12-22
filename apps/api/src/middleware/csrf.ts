import crypto from 'node:crypto';
import { AppError } from '@retake/domain';
import type { NextFunction, Request, Response } from 'express';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function requireCsrfToken(req: Request, _res: Response, next: NextFunction): void {
  if (!MUTATING_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  if (!req.auth) {
    next(AppError.unauthorized());
    return;
  }

  // Bearer JWT tokens sent via Authorization header are immune to ambient-cookie CSRF.
  if (req.auth.viaBearer) {
    next();
    return;
  }

  const provided = req.header('x-csrf-token') ?? '';
  const expected = req.auth.csrfToken;

  const providedBuf = Buffer.from(provided, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');

  if (
    providedBuf.length === 0 ||
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    next(AppError.forbidden('Invalid or missing CSRF token.', 'CSRF_INVALID'));
    return;
  }

  next();
}
