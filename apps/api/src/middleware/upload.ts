import { AppError } from '@retake/domain';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import type { AppConfig } from '../config/env';

export function createBriefUploadMiddleware(config: AppConfig) {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: config.briefMaxFileBytes,
      files: 1,
      fields: 10,
      fieldSize: config.briefMaxChars * 4,
    },
  }).single('file');

  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.is('multipart/form-data')) {
      next();
      return;
    }

    upload(req, res, (err: unknown) => {
      if (!err) {
        next();
        return;
      }

      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          const maxMb = Math.round((config.briefMaxFileBytes / (1024 * 1024)) * 10) / 10;
          next(
            AppError.payloadTooLarge(
              'BRIEF_FILE_TOO_LARGE',
              `This file exceeds the ${maxMb} MB upload limit. Compress the document or paste the brief text directly.`,
              { maxFileBytes: config.briefMaxFileBytes }
            )
          );
          return;
        }
        if (err.code === 'LIMIT_FIELD_VALUE') {
          next(
            AppError.unprocessable(
              'BRIEF_TOO_LONG',
              `Submitted brief text exceeds the ${config.briefMaxChars.toLocaleString()}-character limit.`
            )
          );
          return;
        }
        next(
          AppError.badRequest('VALIDATION_ERROR', `Invalid multipart upload (${err.code}).`)
        );
        return;
      }

      next(err);
    });
  };
}
