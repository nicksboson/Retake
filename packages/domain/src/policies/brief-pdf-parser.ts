import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { ApiErrorCode, BriefParagraph } from '@retake/contracts';
import { BRIEF_MAX_CHARS, BRIEF_MAX_PAGES } from '@retake/contracts';
import { AppError } from '../errors/app-error';

export interface PdfParseLimits {
  maxPages?: number;
  maxChars?: number;
  timeoutMs?: number;
}

export interface PdfParseResult {
  originalText: string;
  paragraphs: BriefParagraph[];
  pageCount: number;
  characterCount: number;
}

type WorkerOutcome =
  | { ok: true; result: PdfParseResult }
  | {
      ok: false;
      error: {
        code: ApiErrorCode;
        statusCode: number;
        message: string;
        details?: Record<string, unknown>;
      };
    };

/**
 * Extracts text from a searchable PDF inside an isolated Node worker thread
 * with bounded heap memory (256 MB) and hard termination timeout.
 */
export async function parsePdfBuffer(
  buffer: Buffer,
  limits: PdfParseLimits = {}
): Promise<PdfParseResult> {
  const maxPages = limits.maxPages ?? BRIEF_MAX_PAGES;
  const maxChars = limits.maxChars ?? BRIEF_MAX_CHARS;
  const timeoutMs = limits.timeoutMs ?? 10_000;
  const workerPath = path.resolve(__dirname, 'pdf-worker.cjs');

  return new Promise((resolve, reject) => {
    let settled = false;
    const worker = new Worker(workerPath, {
      workerData: {
        bytes: new Uint8Array(buffer),
        maxPages,
        maxChars,
      },
      resourceLimits: {
        maxOldGenerationSizeMb: 256,
        maxYoungGenerationSizeMb: 64,
      },
    });

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate().catch(() => undefined);
      fn();
    };

    const timer = setTimeout(() => {
      finish(() => {
        reject(
          new AppError({
            code: 'BRIEF_PARSE_TIMEOUT',
            statusCode: 422,
            message:
              'Extracting text from this PDF took too long. Try a smaller document or paste the brief text directly.',
            retryable: true,
          })
        );
      });
    }, timeoutMs);
    timer.unref();

    worker.once('message', (outcome: WorkerOutcome) => {
      if (outcome.ok) {
        finish(() => resolve(outcome.result));
        return;
      }

      finish(() => {
        reject(
          new AppError({
            code: outcome.error.code,
            statusCode: outcome.error.statusCode,
            message: outcome.error.message,
            retryable: false,
            ...(outcome.error.details ? { details: outcome.error.details } : {}),
          })
        );
      });
    });

    worker.once('error', (err) => {
      finish(() => {
        reject(
          new AppError({
            code: 'BRIEF_FILE_CORRUPT',
            statusCode: 422,
            message:
              'We could not open this PDF safely. Re-export the PDF or paste the brief text.',
            cause: err,
          })
        );
      });
    });

    worker.once('exit', (code) => {
      if (!settled) {
        finish(() => {
          reject(
            new AppError({
              code: 'BRIEF_FILE_CORRUPT',
              statusCode: 422,
              message: `PDF parser exited unexpectedly (code ${code}). Re-export the PDF or paste the brief text.`,
            })
          );
        });
      }
    });
  });
}
