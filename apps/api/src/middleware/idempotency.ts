import { AppError, hashSha256, IdempotencyRepository } from '@retake/domain';
import type { NextFunction, Request, Response } from 'express';

const SAFE_IDEMPOTENCY_KEY = /^[A-Za-z0-9_.:-]{8,128}$/;

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b)
  );
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(',')}}`;
}

function computeRequestFingerprint(req: Request): string {
  const parts: Record<string, unknown> = {
    body: req.body ?? null,
    file: req.file
      ? {
          originalname: req.file.originalname,
          mimetype: req.file.mimetype,
          size: req.file.size,
          sha256: hashSha256(req.file.buffer),
        }
      : null,
  };
  return hashSha256(stableStringify(parts));
}

export function createIdempotencyMiddleware(repo = new IdempotencyRepository()) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const rawKey = req.header('idempotency-key');
    if (!rawKey) {
      next();
      return;
    }

    if (!SAFE_IDEMPOTENCY_KEY.test(rawKey)) {
      next(
        AppError.badRequest(
          'VALIDATION_ERROR',
          'Idempotency-Key must be 8–128 URL-safe characters.'
        )
      );
      return;
    }

    if (!req.auth) {
      next(AppError.unauthorized());
      return;
    }

    const requestHash = computeRequestFingerprint(req);
    const scope = {
      workspaceId: req.auth.workspaceId,
      actorId: req.auth.userId,
      method: req.method.toUpperCase(),
      path: req.originalUrl.split('?')[0] ?? req.path,
      key: rawKey,
    };

    try {
      const existing = await repo.findRecord(scope);
      if (existing) {
        if (existing.requestHash !== requestHash) {
          next(
            AppError.conflict(
              'IDEMPOTENCY_CONFLICT',
              'Idempotency-Key was already used with different request inputs.'
            )
          );
          return;
        }
        res.setHeader('X-Idempotency-Replay', 'true');
        res.status(existing.statusCode).json(existing.responseBody);
        return;
      }

      const originalJson = res.json.bind(res);
      res.json = ((body: unknown) => {
        if (res.statusCode >= 200 && res.statusCode < 300 && body && typeof body === 'object') {
          void repo
            .saveRecord({
              ...scope,
              requestHash,
              statusCode: res.statusCode,
              responseBody: body as Record<string, unknown>,
            })
            .catch(() => undefined);
        }
        return originalJson(body);
      }) as Response['json'];

      next();
    } catch (err) {
      next(err);
    }
  };
}
