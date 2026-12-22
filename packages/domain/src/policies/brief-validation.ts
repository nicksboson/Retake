import path from 'node:path';
import type { BriefFileType } from '@retake/contracts';
import { BRIEF_MAX_FILE_BYTES } from '@retake/contracts';
import { AppError } from '../errors/app-error';

export interface UploadedFileMetadata {
  originalFilename: string;
  mimeType: string;
  buffer: Buffer;
  maxFileBytes?: number;
}

const PDF_SIGNATURE = Buffer.from('%PDF-', 'ascii');
const ZIP_LOCAL_HEADER = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

const DISALLOWED_BINARY_SIGNATURES: Array<{ label: string; bytes: Buffer }> = [
  { label: 'PDF', bytes: PDF_SIGNATURE },
  { label: 'ZIP', bytes: ZIP_LOCAL_HEADER },
  { label: 'PNG', bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
  { label: 'JPEG', bytes: Buffer.from([0xff, 0xd8, 0xff]) },
  { label: 'GIF', bytes: Buffer.from('GIF8', 'ascii') },
  { label: 'ELF', bytes: Buffer.from([0x7f, 0x45, 0x4c, 0x46]) },
  { label: 'PE', bytes: Buffer.from('MZ', 'ascii') },
];

export function normalizeMimeType(rawMime: string): string {
  const base = rawMime.split(';')[0] ?? '';
  return base.trim().toLowerCase();
}

export function sanitizeFilename(rawFilename: string): string {
  const basename = path.basename(rawFilename || 'brief');
  const cleaned = basename.replace(/[^\w.\-() ]+/g, '_').trim();
  return cleaned.length > 0 ? cleaned.slice(0, 180) : 'brief';
}

export function inspectUploadedBriefFile(input: UploadedFileMetadata): BriefFileType {
  const maxFileBytes = input.maxFileBytes ?? BRIEF_MAX_FILE_BYTES;
  const { buffer } = input;

  if (buffer.length === 0) {
    throw AppError.unprocessable(
      'BRIEF_NO_TEXT',
      'We could not read text from this empty file. Paste the brief or upload a searchable PDF, DOCX, or UTF-8 TXT file.'
    );
  }

  if (buffer.length > maxFileBytes) {
    const maxMb = Math.round((maxFileBytes / (1024 * 1024)) * 10) / 10;
    throw AppError.payloadTooLarge(
      'BRIEF_FILE_TOO_LARGE',
      `This file exceeds the ${maxMb} MB upload limit. Compress the document or paste the brief text directly.`,
      { maxFileBytes, actualBytes: buffer.length }
    );
  }

  const ext = path.extname(input.originalFilename).toLowerCase();
  const mime = normalizeMimeType(input.mimeType);

  if (ext === '.pdf') {
    if (mime !== 'application/pdf') {
      throw AppError.unsupportedMedia(
        'BRIEF_MIME_MISMATCH',
        'This file has a .pdf extension, but its MIME type is not application/pdf. Upload a searchable PDF or paste the brief text.',
        { expectedMime: 'application/pdf', actualMime: mime }
      );
    }

    if (buffer.length < PDF_SIGNATURE.length || !buffer.subarray(0, PDF_SIGNATURE.length).equals(PDF_SIGNATURE)) {
      throw AppError.unsupportedMedia(
        'BRIEF_UNSUPPORTED_TYPE',
        'The file signature does not match a valid PDF document. Upload a searchable PDF or paste the brief text.'
      );
    }

    return 'pdf';
  }

  if (ext === '.docx') {
    const expectedDocxMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    if (mime !== expectedDocxMime) {
      throw AppError.unsupportedMedia(
        'BRIEF_MIME_MISMATCH',
        'This file has a .docx extension, but its MIME type does not match a Word (.docx) document. Re-save as .docx or paste the brief text.',
        { expectedMime: expectedDocxMime, actualMime: mime }
      );
    }

    if (buffer.length < ZIP_LOCAL_HEADER.length || !buffer.subarray(0, ZIP_LOCAL_HEADER.length).equals(ZIP_LOCAL_HEADER)) {
      throw AppError.unsupportedMedia(
        'BRIEF_UNSUPPORTED_TYPE',
        'The file signature does not match a valid DOCX archive. Re-save as .docx or paste the brief text.'
      );
    }

    return 'docx';
  }

  if (ext === '.txt') {
    if (mime !== 'text/plain') {
      throw AppError.unsupportedMedia(
        'BRIEF_MIME_MISMATCH',
        'This file has a .txt extension, but its MIME type is not text/plain. Upload a UTF-8 .txt file or paste the brief text.',
        { expectedMime: 'text/plain', actualMime: mime }
      );
    }

    for (const sig of DISALLOWED_BINARY_SIGNATURES) {
      if (buffer.length >= sig.bytes.length && buffer.subarray(0, sig.bytes.length).equals(sig.bytes)) {
        throw AppError.unsupportedMedia(
          'BRIEF_UNSUPPORTED_TYPE',
          `This .txt file starts with a binary ${sig.label} signature instead of plain UTF-8 text. Upload the original file with its real extension or paste the brief text.`
        );
      }
    }

    if (buffer.includes(0x00)) {
      throw AppError.unsupportedMedia(
        'BRIEF_UNSUPPORTED_TYPE',
        'This .txt file contains binary null bytes and cannot be parsed as UTF-8 text.'
      );
    }

    return 'txt';
  }

  throw AppError.unsupportedMedia(
    'BRIEF_UNSUPPORTED_TYPE',
    'Unsupported file format. Upload a searchable PDF, DOCX, or UTF-8 TXT file, or switch to Paste text.',
    { extension: ext || '(none)', mimeType: mime }
  );
}
