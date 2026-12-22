import type { ApiErrorCode } from '@retake/contracts';

export class AppError extends Error {
  public readonly code: ApiErrorCode;
  public readonly statusCode: number;
  public readonly retryable: boolean;
  public readonly details: Record<string, unknown> | undefined;

  constructor(params: {
    code: ApiErrorCode;
    statusCode: number;
    message: string;
    retryable?: boolean;
    details?: Record<string, unknown>;
    cause?: unknown;
  }) {
    super(params.message, params.cause !== undefined ? { cause: params.cause } : undefined);
    this.name = 'AppError';
    this.code = params.code;
    this.statusCode = params.statusCode;
    this.retryable = params.retryable ?? false;
    this.details = params.details;
  }

  static badRequest(
    code: ApiErrorCode,
    message: string,
    details?: Record<string, unknown>
  ): AppError {
    return new AppError({
      code,
      statusCode: 400,
      message,
      retryable: false,
      ...(details ? { details } : {}),
    });
  }

  static unauthorized(message = 'Authentication is required.', code: ApiErrorCode = 'UNAUTHENTICATED'): AppError {
    return new AppError({
      code,
      statusCode: 401,
      message,
      retryable: false,
    });
  }

  static forbidden(message = 'You do not have access to this resource.', code: ApiErrorCode = 'FORBIDDEN'): AppError {
    return new AppError({
      code,
      statusCode: 403,
      message,
      retryable: false,
    });
  }

  static paymentRequired(
    code: ApiErrorCode,
    message: string,
    details?: Record<string, unknown>
  ): AppError {
    return new AppError({
      code,
      statusCode: 402,
      message,
      retryable: false,
      ...(details ? { details } : {}),
    });
  }

  static notFound(message = 'The requested resource was not found.'): AppError {
    return new AppError({
      code: 'NOT_FOUND',
      statusCode: 404,
      message,
      retryable: false,
    });
  }

  static conflict(
    code: ApiErrorCode,
    message: string,
    details?: Record<string, unknown>
  ): AppError {
    return new AppError({
      code,
      statusCode: 409,
      message,
      retryable: false,
      ...(details ? { details } : {}),
    });
  }

  static payloadTooLarge(
    code: ApiErrorCode,
    message: string,
    details?: Record<string, unknown>
  ): AppError {
    return new AppError({
      code,
      statusCode: 413,
      message,
      retryable: false,
      ...(details ? { details } : {}),
    });
  }

  static unsupportedMedia(
    code: ApiErrorCode,
    message: string,
    details?: Record<string, unknown>
  ): AppError {
    return new AppError({
      code,
      statusCode: 415,
      message,
      retryable: false,
      ...(details ? { details } : {}),
    });
  }

  static unprocessable(
    code: ApiErrorCode,
    message: string,
    details?: Record<string, unknown>,
    retryable = false
  ): AppError {
    return new AppError({
      code,
      statusCode: 422,
      message,
      retryable,
      ...(details ? { details } : {}),
    });
  }
}
