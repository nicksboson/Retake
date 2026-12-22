import type { BriefFileType, BriefParagraph } from '@retake/contracts';
import {
  BRIEF_MAX_CHARS,
  BRIEF_MAX_FILE_BYTES,
  BRIEF_MAX_PAGES,
} from '@retake/contracts';
import { AppError } from '../errors/app-error';
import { hashSha256 } from '../ids/id-generator';
import { parseDocxBuffer } from './brief-docx-parser';
import { parsePdfBuffer } from './brief-pdf-parser';
import { parseTxtBuffer } from './brief-txt-parser';
import { inspectUploadedBriefFile, normalizeMimeType, sanitizeFilename } from './brief-validation';

export interface ExtractBriefLimits {
  maxFileBytes?: number;
  maxPages?: number;
  maxChars?: number;
  parseTimeoutMs?: number;
}

export interface ExtractedBriefData {
  sourceType: BriefFileType;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  originalText: string;
  paragraphs: BriefParagraph[];
  pageCount: number | null;
  characterCount: number;
  sourceHash: string;
}

export async function withParseTimeout<T>(
  operation: () => Promise<T>,
  timeoutMs: number
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new AppError({
              code: 'BRIEF_PARSE_TIMEOUT',
              statusCode: 422,
              message:
                'Extracting text from this document took too long. Try a smaller file or paste the brief text directly.',
              retryable: true,
            })
          );
        }, timeoutMs);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

export async function extractBriefFromUploadedFile(
  input: {
    originalFilename: string;
    mimeType: string;
    buffer: Buffer;
  },
  limits: ExtractBriefLimits = {}
): Promise<ExtractedBriefData> {
  const maxFileBytes = limits.maxFileBytes ?? BRIEF_MAX_FILE_BYTES;
  const maxPages = limits.maxPages ?? BRIEF_MAX_PAGES;
  const maxChars = limits.maxChars ?? BRIEF_MAX_CHARS;
  const parseTimeoutMs = limits.parseTimeoutMs ?? 10_000;

  const sourceType = inspectUploadedBriefFile({
    originalFilename: input.originalFilename,
    mimeType: input.mimeType,
    buffer: input.buffer,
    maxFileBytes,
  });

  const safeFilename = sanitizeFilename(input.originalFilename);
  const normalizedMime = normalizeMimeType(input.mimeType);
  const sourceHash = hashSha256(input.buffer);

  if (sourceType === 'txt') {
    const parsed = parseTxtBuffer(input.buffer, maxChars);
    return {
      sourceType,
      originalFilename: safeFilename,
      mimeType: normalizedMime,
      fileSizeBytes: input.buffer.length,
      originalText: parsed.originalText,
      paragraphs: parsed.paragraphs,
      pageCount: null,
      characterCount: parsed.characterCount,
      sourceHash,
    };
  }

  if (sourceType === 'docx') {
    const parsed = await withParseTimeout(
      () => parseDocxBuffer(input.buffer, { maxChars }),
      parseTimeoutMs
    );
    return {
      sourceType,
      originalFilename: safeFilename,
      mimeType: normalizedMime,
      fileSizeBytes: input.buffer.length,
      originalText: parsed.originalText,
      paragraphs: parsed.paragraphs,
      pageCount: null,
      characterCount: parsed.characterCount,
      sourceHash,
    };
  }

  const parsed = await parsePdfBuffer(input.buffer, {
    maxPages,
    maxChars,
    timeoutMs: parseTimeoutMs,
  });
  return {
    sourceType,
    originalFilename: safeFilename,
    mimeType: normalizedMime,
    fileSizeBytes: input.buffer.length,
    originalText: parsed.originalText,
    paragraphs: parsed.paragraphs,
    pageCount: parsed.pageCount,
    characterCount: parsed.characterCount,
    sourceHash,
  };
}
