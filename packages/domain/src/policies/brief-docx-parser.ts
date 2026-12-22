import path from 'node:path';
import type { BriefParagraph } from '@retake/contracts';
import { BRIEF_MAX_CHARS } from '@retake/contracts';
import { XMLParser } from 'fast-xml-parser';
import yauzl from 'yauzl';
import { AppError } from '../errors/app-error';
import { normalizeBriefText } from './brief-txt-parser';

const MAX_ZIP_ENTRIES = 500;
const MAX_SINGLE_ENTRY_UNCOMPRESSED_BYTES = 15 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 25 * 1024 * 1024;

export interface DocxParseLimits {
  maxChars?: number;
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}

export interface DocxParseResult {
  originalText: string;
  paragraphs: BriefParagraph[];
  characterCount: number;
}

interface OrderedXmlNode {
  [tagName: string]: unknown;
  ':@'?: Record<string, unknown>;
}

function isUnsafeZipPath(fileName: string): boolean {
  if (!fileName || fileName.startsWith('/') || fileName.startsWith('\\')) {
    return true;
  }
  const normalized = path.posix.normalize(fileName.replace(/\\/g, '/'));
  return normalized.startsWith('..') || normalized.includes('/../');
}

function readZipEntryLimited(
  zipFile: yauzl.ZipFile,
  entry: yauzl.Entry,
  maxBytes: number,
  remainingTotalBytes: number
): Promise<Buffer> {
  const effectiveCap = Math.min(maxBytes, remainingTotalBytes);

  if (entry.uncompressedSize > effectiveCap) {
    return Promise.reject(
      AppError.unprocessable(
        'BRIEF_FILE_CORRUPT',
        'This DOCX archive exceeds safe decompression limits. Re-save the document or paste the brief text.'
      )
    );
  }

  return new Promise((resolve, reject) => {
    zipFile.openReadStream(entry, (openErr, stream) => {
      if (openErr || !stream) {
        reject(
          AppError.unprocessable(
            'BRIEF_FILE_CORRUPT',
            'We could not read the contents of this DOCX file. Re-save as .docx or paste the brief text.'
          )
        );
        return;
      }

      const chunks: Buffer[] = [];
      let bytesRead = 0;
      let settled = false;

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        stream.destroy();
        reject(err);
      };

      stream.on('data', (chunk: Buffer) => {
        bytesRead += chunk.length;
        if (bytesRead > effectiveCap) {
          fail(
            AppError.unprocessable(
              'BRIEF_FILE_CORRUPT',
              'This DOCX archive exceeded safe decompression size limits while reading. Re-save the document or paste the brief text.'
            )
          );
          return;
        }
        chunks.push(chunk);
      });

      stream.on('error', () => {
        fail(
          AppError.unprocessable(
            'BRIEF_FILE_CORRUPT',
            'This DOCX archive appears corrupted. Re-save the document or paste the brief text.'
          )
        );
      });

      stream.on('end', () => {
        if (settled) return;
        settled = true;
        resolve(Buffer.concat(chunks));
      });
    });
  });
}

async function extractDocumentXmlFromDocx(
  buffer: Buffer,
  limits: Required<Omit<DocxParseLimits, 'maxChars'>>
): Promise<string> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true, autoClose: false }, (openErr, zipFile) => {
      if (openErr || !zipFile) {
        reject(
          AppError.unprocessable(
            'BRIEF_FILE_CORRUPT',
            'We could not open this DOCX file. The archive may be corrupted; try re-saving or pasting the brief text.'
          )
        );
        return;
      }

      let entryCount = 0;
      let totalUncompressedRead = 0;
      let hasContentTypes = false;
      let documentXmlBuffer: Buffer | null = null;
      let settled = false;

      const closeAndReject = (err: Error) => {
        if (settled) return;
        settled = true;
        try {
          zipFile.close();
        } catch {
          // ignore close error
        }
        reject(err);
      };

      const closeAndResolve = (xml: string) => {
        if (settled) return;
        settled = true;
        try {
          zipFile.close();
        } catch {
          // ignore close error
        }
        resolve(xml);
      };

      zipFile.on('error', () => {
        closeAndReject(
          AppError.unprocessable(
            'BRIEF_FILE_CORRUPT',
            'This DOCX archive appears corrupted. Re-save the document or paste the brief text.'
          )
        );
      });

      zipFile.on('entry', (entry: yauzl.Entry) => {
        if (settled) return;
        entryCount += 1;
        if (entryCount > limits.maxEntries) {
          closeAndReject(
            AppError.unprocessable(
              'BRIEF_FILE_CORRUPT',
              'This DOCX archive contains too many entries to parse safely. Re-save the document or paste the brief text.'
            )
          );
          return;
        }

        if (isUnsafeZipPath(entry.fileName)) {
          closeAndReject(
            AppError.unprocessable(
              'BRIEF_FILE_CORRUPT',
              'This DOCX archive contains an invalid internal path.'
            )
          );
          return;
        }

        const lowerName = entry.fileName.toLowerCase();
        if (lowerName === '[content_types].xml') {
          hasContentTypes = true;
        }

        if (lowerName === 'word/document.xml') {
          const remaining = limits.maxTotalBytes - totalUncompressedRead;
          readZipEntryLimited(zipFile, entry, limits.maxEntryBytes, remaining)
            .then((xmlBuf) => {
              totalUncompressedRead += xmlBuf.length;
              documentXmlBuffer = xmlBuf;
              zipFile.readEntry();
            })
            .catch(closeAndReject);
          return;
        }

        // Track declared uncompressed size for non-document entries to stay under zip-bomb budget
        if (entry.uncompressedSize > limits.maxTotalBytes) {
          closeAndReject(
            AppError.unprocessable(
              'BRIEF_FILE_CORRUPT',
              'This DOCX archive exceeds safe decompression limits.'
            )
          );
          return;
        }

        zipFile.readEntry();
      });

      zipFile.on('end', () => {
        if (settled) return;

        if (!hasContentTypes || !documentXmlBuffer) {
          closeAndReject(
            AppError.unsupportedMedia(
              'BRIEF_UNSUPPORTED_TYPE',
              'This archive does not contain a valid Word (word/document.xml) document. Upload a .docx file or paste the brief text.'
            )
          );
          return;
        }

        try {
          const xmlText = new TextDecoder('utf-8', { fatal: true }).decode(documentXmlBuffer);
          closeAndResolve(xmlText);
        } catch {
          closeAndReject(
            AppError.unprocessable(
              'BRIEF_FILE_CORRUPT',
              'The text inside this DOCX document is not valid UTF-8 XML.'
            )
          );
        }
      });

      zipFile.readEntry();
    });
  });
}

function collectTextFromParagraphChildren(nodes: OrderedXmlNode[]): string {
  let out = '';

  for (const node of nodes) {
    for (const [key, value] of Object.entries(node)) {
      if (key === ':@') continue;
      if (key === '#text') {
        if (typeof value === 'string') {
          out += value;
        } else if (typeof value === 'number') {
          out += String(value);
        }
      } else if (key === 'w:tab') {
        out += '\t';
      } else if (key === 'w:br' || key === 'w:cr') {
        out += '\n';
      } else if (Array.isArray(value)) {
        out += collectTextFromParagraphChildren(value as OrderedXmlNode[]);
      }
    }
  }

  return out;
}

function collectParagraphsFromDocumentAst(nodes: OrderedXmlNode[], acc: string[]): void {
  for (const node of nodes) {
    for (const [key, value] of Object.entries(node)) {
      if (key === ':@') continue;
      if (key === 'w:p' && Array.isArray(value)) {
        const text = collectTextFromParagraphChildren(value as OrderedXmlNode[]);
        const cleaned = text.replace(/\r\n?/g, '\n').trim();
        if (cleaned.length > 0) {
          acc.push(cleaned);
        }
      } else if (Array.isArray(value)) {
        collectParagraphsFromDocumentAst(value as OrderedXmlNode[], acc);
      }
    }
  }
}

export async function parseDocxBuffer(
  buffer: Buffer,
  limits: DocxParseLimits = {}
): Promise<DocxParseResult> {
  const maxChars = limits.maxChars ?? BRIEF_MAX_CHARS;
  const xmlText = await extractDocumentXmlFromDocx(buffer, {
    maxEntries: limits.maxEntries ?? MAX_ZIP_ENTRIES,
    maxEntryBytes: limits.maxEntryBytes ?? MAX_SINGLE_ENTRY_UNCOMPRESSED_BYTES,
    maxTotalBytes: limits.maxTotalBytes ?? MAX_TOTAL_UNCOMPRESSED_BYTES,
  });

  if (/<!DOCTYPE/i.test(xmlText) || /<!ENTITY/i.test(xmlText)) {
    throw AppError.unprocessable(
      'BRIEF_FILE_CORRUPT',
      'This DOCX XML contains disallowed entity declarations.'
    );
  }

  const parser = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: true,
    trimValues: false,
    parseTagValue: false,
    processEntities: true,
  });

  let ast: OrderedXmlNode[];
  try {
    ast = parser.parse(xmlText) as OrderedXmlNode[];
  } catch (err) {
    throw new AppError({
      code: 'BRIEF_FILE_CORRUPT',
      statusCode: 422,
      message: 'We could not parse the document structure of this DOCX file. Re-save as .docx or paste the brief text.',
      cause: err,
    });
  }

  const rawParagraphs: string[] = [];
  collectParagraphsFromDocumentAst(ast, rawParagraphs);

  const paragraphs: BriefParagraph[] = rawParagraphs.map((text, index) => ({
    id: `p_${index + 1}`,
    text,
    pageNumber: null,
  }));

  const joined = normalizeBriefText(paragraphs.map((p) => p.text).join('\n\n'));

  if (joined.length === 0) {
    throw AppError.unprocessable(
      'BRIEF_NO_TEXT',
      'We could not read any text from this DOCX file. Paste the brief text or upload another document.'
    );
  }

  if (joined.length > maxChars) {
    throw AppError.unprocessable(
      'BRIEF_TOO_LONG',
      `Extracted brief text has ${joined.length.toLocaleString()} characters, exceeding the ${maxChars.toLocaleString()}-character limit.`,
      { maxChars, actualChars: joined.length }
    );
  }

  return {
    originalText: joined,
    paragraphs,
    characterCount: joined.length,
  };
}
