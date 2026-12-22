import type { AuthenticatedContext } from '@retake/domain';

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      auth?: AuthenticatedContext;
    }
  }
}

export {};
