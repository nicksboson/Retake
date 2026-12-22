import type { ApiErrorResponse } from '@retake/contracts';
import { AppError } from '@retake/domain';
import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import type { AppLogger } from '../config/logger';

export function createErrorHandler(logger: AppLogger) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    const requestId = req.requestId || 'req_unknown';

    if (err instanceof AppError) {
      const payload: ApiErrorResponse = {
        error: {
          code: err.code,
          message: err.message,
          requestId,
          retryable: err.retryable,
          ...(err.details ? { details: err.details } : {}),
        },
      };
      res.status(err.statusCode).json(payload);
      return;
    }

    if (err instanceof ZodError) {
      const payload: ApiErrorResponse = {
        error: {
          code: 'VALIDATION_ERROR',
          message: err.issues[0]?.message ?? 'Invalid request payload.',
          requestId,
          retryable: false,
          details: { issues: err.issues },
        },
      };
      res.status(400).json(payload);
      return;
    }

    if (err instanceof SyntaxError && 'status' in err && (err as { status?: number }).status === 400) {
      const payload: ApiErrorResponse = {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Malformed JSON request body.',
          requestId,
          retryable: false,
        },
      };
      res.status(400).json(payload);
      return;
    }

    logger.error(
      {
        requestId,
        method: req.method,
        path: req.route?.path ?? req.baseUrl,
        errName: err instanceof Error ? err.name : 'UnknownError',
        
      },
      'Unhandled API error'
    );

    const payload: ApiErrorResponse = {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred while processing your request.',
        requestId,
        retryable: true,
      },
    };
    res.status(500).json(payload);
  };
}
