import { createId } from '@retake/domain';
import type { NextFunction, Request, Response } from 'express';

const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{4,64}$/;

export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header('x-request-id');
  const requestId = incoming && SAFE_REQUEST_ID.test(incoming) ? incoming : createId('req');
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}
