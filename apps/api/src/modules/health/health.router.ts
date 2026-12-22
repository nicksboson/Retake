import { isMongoConnected } from '@retake/domain';
import { Router } from 'express';

export function createHealthRouter(): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    const dbConnected = isMongoConnected();
    res.status(dbConnected ? 200 : 503).json({
      ok: dbConnected,
      db: dbConnected ? 'connected' : 'disconnected',
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
