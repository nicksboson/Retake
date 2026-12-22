import { BRIEF_MAX_FILE_BYTES } from '@retake/contracts';
import { AppError, inspectUploadedBriefFile, parsePastedBriefText } from '@retake/domain';

describe('brief-validation', () => {
  it('accepts valid PDF, DOCX, and TXT when extension, MIME, and signature match', () => {
    expect(
      inspectUploadedBriefFile({
        originalFilename: 'campaign-brief.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.7\n1 0 obj', 'ascii'),
      })
    ).toBe('pdf');

    expect(
      inspectUploadedBriefFile({
        originalFilename: 'campaign-brief.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]),
      })
    ).toBe('docx');

    expect(
      inspectUploadedBriefFile({
        originalFilename: 'campaign-brief.txt',
        mimeType: 'text/plain; charset=utf-8',
        buffer: Buffer.from('Show the Minto bottle.', 'utf8'),
      })
    ).toBe('txt');
  });

  it('rejects empty buffers with BRIEF_NO_TEXT', () => {
    expect(() =>
      inspectUploadedBriefFile({
        originalFilename: 'empty.txt',
        mimeType: 'text/plain',
        buffer: Buffer.alloc(0),
      })
    ).toThrow(AppError);

    try {
      inspectUploadedBriefFile({
        originalFilename: 'empty.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.alloc(0),
      });
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe('BRIEF_NO_TEXT');
      expect((err as AppError).statusCode).toBe(422);
    }
  });

  it('rejects files exceeding 10 MB with 413 BRIEF_FILE_TOO_LARGE', () => {
    const oversized = Buffer.alloc(BRIEF_MAX_FILE_BYTES + 1, 0x61);
    try {
      inspectUploadedBriefFile({
        originalFilename: 'large.txt',
        mimeType: 'text/plain',
        buffer: oversized,
      });
      throw new Error('Expected oversized file to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).statusCode).toBe(413);
      expect((err as AppError).code).toBe('BRIEF_FILE_TOO_LARGE');
    }
  });

  it('rejects wrong MIME type for extension with 415 BRIEF_MIME_MISMATCH', () => {
    try {
      inspectUploadedBriefFile({
        originalFilename: 'brief.pdf',
        mimeType: 'image/png',
        buffer: Buffer.from('%PDF-1.7\n', 'ascii'),
      });
      throw new Error('Expected MIME mismatch to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).statusCode).toBe(415);
      expect((err as AppError).code).toBe('BRIEF_MIME_MISMATCH');
    }
  });

  it('rejects PNG disguised as PDF via magic byte signature verification', () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    try {
      inspectUploadedBriefFile({
        originalFilename: 'disguised.pdf',
        mimeType: 'application/pdf',
        buffer: pngBytes,
      });
      throw new Error('Expected signature mismatch to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).statusCode).toBe(415);
      expect((err as AppError).code).toBe('BRIEF_UNSUPPORTED_TYPE');
    }
  });

  it('rejects binary content disguised as TXT', () => {
    const pdfAsTxt = Buffer.from('%PDF-1.4\n1 0 obj', 'ascii');
    try {
      inspectUploadedBriefFile({
        originalFilename: 'binary.txt',
        mimeType: 'text/plain',
        buffer: pdfAsTxt,
      });
      throw new Error('Expected binary .txt to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).statusCode).toBe(415);
      expect((err as AppError).code).toBe('BRIEF_UNSUPPORTED_TYPE');
    }
  });

  it('rejects unsupported extensions such as .doc or .pages', () => {
    try {
      inspectUploadedBriefFile({
        originalFilename: 'legacy.doc',
        mimeType: 'application/msword',
        buffer: Buffer.from('legacy doc', 'utf8'),
      });
      throw new Error('Expected unsupported extension to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).statusCode).toBe(415);
      expect((err as AppError).code).toBe('BRIEF_UNSUPPORTED_TYPE');
    }
  });

  it('rejects whitespace-only pasted text and enforces 60,000-character cap', () => {
    expect(() => parsePastedBriefText('   \n\t\r\n  ')).toThrow(AppError);
    try {
      parsePastedBriefText('   \n\t  ');
    } catch (err) {
      expect((err as AppError).code).toBe('BRIEF_EMPTY_TEXT');
      expect((err as AppError).statusCode).toBe(422);
    }

    try {
      parsePastedBriefText('a'.repeat(60_001));
    } catch (err) {
      expect((err as AppError).code).toBe('BRIEF_TOO_LONG');
      expect((err as AppError).statusCode).toBe(422);
    }
  });
});
