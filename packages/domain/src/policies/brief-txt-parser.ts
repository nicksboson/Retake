import type { BriefParagraph } from '@retake/contracts';
import { BRIEF_MAX_CHARS } from '@retake/contracts';
import { AppError } from '../errors/app-error';

export interface ParsedTextResult {
  originalText: string;
  paragraphs: BriefParagraph[];
  characterCount: number;
}

export function normalizeBriefText(raw: string): string {
  const withoutBom = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  return withoutBom.replace(/\r\n?/g, '\n').trim();
}

export function splitParagraphs(text: string, pageNumber: number | null = null, idPrefix = 'p'): BriefParagraph[] {
  const blocks = text
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (blocks.length <= 1 && text.includes('\n')) {
    const lineBlocks = text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    return lineBlocks.map((line, idx) => ({
      id: `${idPrefix}_${idx + 1}`,
      text: line,
      pageNumber,
    }));
  }

  return blocks.map((block, idx) => ({
    id: `${idPrefix}_${idx + 1}`,
    text: block,
    pageNumber,
  }));
}

export function parseTxtBuffer(buffer: Buffer, maxChars = BRIEF_MAX_CHARS): ParsedTextResult {
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch (err) {
    throw new AppError({
      code: 'BRIEF_INVALID_ENCODING',
      statusCode: 422,
      message: 'This text file is not valid UTF-8. Re-save it with UTF-8 encoding or paste the brief text directly.',
      cause: err,
    });
  }

  const normalized = normalizeBriefText(decoded);
  if (normalized.length === 0) {
    throw AppError.unprocessable(
      'BRIEF_NO_TEXT',
      'We could not read text from this file. Paste the brief or upload a non-empty UTF-8 TXT file.'
    );
  }

  if (normalized.length > maxChars) {
    throw AppError.unprocessable(
      'BRIEF_TOO_LONG',
      `This brief has ${normalized.length.toLocaleString()} characters, exceeding the ${maxChars.toLocaleString()}-character limit. Trim extra notes or paste the campaign section.`,
      { maxChars, actualChars: normalized.length }
    );
  }

  return {
    originalText: normalized,
    paragraphs: splitParagraphs(normalized, null, 'p'),
    characterCount: normalized.length,
  };
}

export function parsePastedBriefText(rawText: string, maxChars = BRIEF_MAX_CHARS): ParsedTextResult {
  const normalized = normalizeBriefText(rawText);

  if (normalized.length === 0) {
    throw AppError.unprocessable(
      'BRIEF_EMPTY_TEXT',
      'Brief text cannot be empty or whitespace only. Paste the campaign brief or upload a document.'
    );
  }

  if (normalized.length > maxChars) {
    throw AppError.unprocessable(
      'BRIEF_TOO_LONG',
      `Brief text is ${normalized.length.toLocaleString()} characters, exceeding the ${maxChars.toLocaleString()}-character limit.`,
      { maxChars, actualChars: normalized.length }
    );
  }

  return {
    originalText: normalized,
    paragraphs: splitParagraphs(normalized, null, 'p'),
    characterCount: normalized.length,
  };
}
