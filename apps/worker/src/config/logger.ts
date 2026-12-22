import pino from 'pino';

export function createWorkerLogger(nodeEnv: string) {
  return pino({
    level: nodeEnv === 'test' ? 'silent' : nodeEnv === 'production' ? 'info' : 'debug',
    redact: {
      paths: [
        '*.apiKey',
        '*.groqApiKey',
        '*.briefText',
        '*.text',
        '*.originalText',
        '*.sourceQuote',
      ],
      censor: '[REDACTED]',
    },
  });
}

export type WorkerLogger = ReturnType<typeof createWorkerLogger>;
