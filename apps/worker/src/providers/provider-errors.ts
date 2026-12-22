import { AppError } from '@retake/domain';

export function isConfiguredApiKey(apiKey: string, placeholder: string): boolean {
  const trimmed = apiKey.trim();
  if (!trimmed || trimmed === placeholder) {
    return false;
  }
  return trimmed.length >= 10;
}

export class ProviderCallError extends AppError {
  public readonly retryAfterMs: number | undefined;

  constructor(params: {
    code: AppError['code'];
    statusCode: number;
    message: string;
    retryable: boolean;
    retryAfterMs?: number;
    cause?: unknown;
  }) {
    super(params);
    this.retryAfterMs = params.retryAfterMs;
  }
}

export function parseRetryAfterMs(headers: unknown): number | undefined {
  if (!headers || typeof headers !== 'object') return undefined;
  const record = headers as Record<string, unknown>;
  const raw =
    typeof record['retry-after'] === 'string'
      ? record['retry-after']
      : typeof (record as { get?: (k: string) => string | null }).get === 'function'
        ? (record as { get: (k: string) => string | null }).get('retry-after')
        : null;
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, 60_000);
  }
  return undefined;
}

export function classifyProviderError(
  err: unknown,
  options: {
    providerName: string;
    envVarName: string;
    taskLabel: string;
  }
): ProviderCallError {
  if (err instanceof ProviderCallError) {
    return err;
  }
  if (err instanceof AppError) {
    return new ProviderCallError({
      code: err.code,
      statusCode: err.statusCode,
      message: err.message,
      retryable: err.retryable,
      cause: err,
    });
  }

  const record = err && typeof err === 'object' ? (err as Record<string, unknown>) : {};
  const status = typeof record['status'] === 'number' ? record['status'] : 0;
  const name = typeof record['name'] === 'string' ? record['name'] : '';
  const message =
    typeof record['message'] === 'string'
      ? record['message']
      : `${options.providerName} request failed.`;
  const retryAfterMs = parseRetryAfterMs(record['headers']);

  if (
    name === 'AbortError' ||
    name === 'APIConnectionTimeoutError' ||
    /timeout|timed out|ETIMEDOUT/i.test(message)
  ) {
    return new ProviderCallError({
      code: 'PROVIDER_TIMEOUT',
      statusCode: 504,
      message: `${options.taskLabel} timed out while waiting for ${options.providerName}.`,
      retryable: true,
      cause: err,
    });
  }

  if (status === 401 || status === 403 || /API_KEY_INVALID|invalid api key/i.test(message)) {
    return new ProviderCallError({
      code: 'PROVIDER_NOT_CONFIGURED',
      statusCode: 503,
      message: `${options.providerName} credentials were rejected. Check ${options.envVarName} configuration.`,
      retryable: false,
      cause: err,
    });
  }

  if (status === 429 || /RESOURCE_EXHAUSTED|rate limit/i.test(message)) {
    const isDailyQuota = /per day|daily|1h\d+m/i.test(message);
    return new ProviderCallError({
      code: 'PROVIDER_RATE_LIMITED',
      statusCode: 429,
      message: isDailyQuota
        ? `${options.providerName} daily quota reached. Retry later, adjust GEMINI_MODEL_ID, or proceed with uncertain checks.`
        : `${options.providerName} rate limit reached. Retrying shortly.`,
      retryable: !isDailyQuota,
      ...(!isDailyQuota && retryAfterMs !== undefined ? { retryAfterMs } : {}),
      cause: err,
    });
  }

  if (status >= 500 || status === 0) {
    return new ProviderCallError({
      code: 'PROVIDER_TIMEOUT',
      statusCode: 503,
      message: `Temporary error communicating with ${options.providerName}. You can retry this step.`,
      retryable: true,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      cause: err,
    });
  }

  return new ProviderCallError({
    code: 'PROVIDER_INVALID_OUTPUT',
    statusCode: 422,
    message: `${options.providerName} rejected the request (${status || 'invalid'}): ${message.slice(0, 160)}`,
    retryable: false,
    cause: err,
  });
}
