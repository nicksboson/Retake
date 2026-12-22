import path from 'node:path';
import {
  cleanCampaignFiles,
  connectMongo,
  createStorageAdapter,
  disconnectMongo,
  runAllMigrations,
  VideoService,
} from '@retake/domain';
import dotenv from 'dotenv';
import { createApp } from './app';
import { loadConfig } from './config/env';
import { createLogger } from './config/logger';
import { BullMqExtractionDispatcher } from './queues/extraction-dispatcher';

dotenv.config({ path: path.resolve(process.cwd(), '../../.env') });
dotenv.config();

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const logger = createLogger(config.nodeEnv);

  // Docker can still be electing the local replica-set primary when dev starts.
  for (let attempt = 1; ; attempt++) {
    try {
      await connectMongo(config.mongodbUri);
      break;
    } catch (error) {
      if (config.nodeEnv !== 'development' || attempt >= 5) throw error;
      logger.warn({ attempt }, 'Waiting for local MongoDB before starting the API');
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  await runAllMigrations();

  const storage = createStorageAdapter({
    driver: config.storageDriver,
    localStorageDir: config.localStorageDir,
    ...(config.storageSigningSecret ? { signingSecret: config.storageSigningSecret } : {}),
    ...(config.s3Endpoint ? { s3Endpoint: config.s3Endpoint } : {}),
    s3Region: config.s3Region,
    ...(config.s3Bucket ? { s3Bucket: config.s3Bucket } : {}),
    ...(config.s3AccessKey ? { s3AccessKey: config.s3AccessKey } : {}),
    ...(config.s3SecretKey ? { s3SecretKey: config.s3SecretKey } : {}),
    s3ForcePathStyle: config.s3ForcePathStyle,
  });

  if (storage.ensureBucket) {
    await storage.ensureBucket(config.corsOrigins).catch((err) => {
      logger.warn({ errMessage: err instanceof Error ? err.message : String(err) }, 'Bucket ensure warning');
    });
  }

  const videoService = new VideoService(storage);
  await videoService.expireOrphanedUploads().catch(() => undefined);

  void cleanCampaignFiles(storage).catch(() => logger.warn('Campaign cleanup pending'));
  const orphanCleanupInterval = setInterval(() => {
    void cleanCampaignFiles(storage).catch(() => logger.warn('Campaign cleanup pending'));
    void videoService.expireOrphanedUploads().catch(() => undefined);
  }, 5 * 60 * 1000);
  orphanCleanupInterval.unref();

  const extractionDispatcher = new BullMqExtractionDispatcher(
    config.redisUrl,
    config.bullmqPrefix
  );
  const webDistDir = path.resolve(__dirname, '../../web/dist');
  const app = createApp({
    config,
    storage,
    extractionDispatcher,
    ...(config.serveWebDist ? { serveWebDistDir: webDistDir } : {}),
  });

  const server = app.listen(config.port, () => {
    logger.info(
      {
        port: config.port,
        authMode: config.authMode,
        storageDriver: config.storageDriver,
        nodeEnv: config.nodeEnv,
      },
      'Retake API listening'
    );
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down Retake API');
    clearInterval(orphanCleanupInterval);
    server.close(async () => {
      await extractionDispatcher.close().catch(() => undefined);
      await disconnectMongo().catch(() => undefined);
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Failed to start Retake API:', err);
  process.exit(1);
});
