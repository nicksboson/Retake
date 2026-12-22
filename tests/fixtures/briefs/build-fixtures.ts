import { Document, Packer, Paragraph, TextRun } from 'docx';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts } from 'pdf-lib';

export const MINTO_BRIEF_TEXT =
  'Show the Minto bottle in the first three seconds.\n\n' +
  'Say SAVE20 aloud.\n\n' +
  'Display SAVE20 on screen.\n\n' +
  "End with 'Shop today'.\n\n" +
  'Keep the ad under 45 seconds.';

export async function createSearchablePdfBuffer(pages: string[][]): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);

  for (const pageParagraphs of pages) {
    const page = pdfDoc.addPage([612, 792]);
    let y = 730;
    for (const para of pageParagraphs) {
      page.drawText(para, {
        x: 50,
        y,
        size: 12,
        font,
      });
      y -= 36;
    }
  }

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}

export async function createScannedEmptyPdfBuffer(): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.addPage([612, 792]);
  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}

/**
 * Builds a syntactically recognizable PDF containing an /Encrypt dictionary so PDF.js triggers PasswordException.
 */
export function createEncryptedPdfBuffer(): Buffer {
  const pdf = [
    '%PDF-1.4',
    '1 0 obj',
    '<< /Type /Catalog /Pages 2 0 R >>',
    'endobj',
    '2 0 obj',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    'endobj',
    '3 0 obj',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>',
    'endobj',
    '4 0 obj',
    '<< /Filter /Standard /V 1 /R 2 /O <28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A> /U <28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A> /P -4 >>',
    'endobj',
    'xref',
    '0 5',
    '0000000000 65535 f ',
    '0000000009 00000 n ',
    '0000000058 00000 n ',
    '0000000115 00000 n ',
    '0000000190 00000 n ',
    'trailer',
    '<< /Size 5 /Root 1 0 R /Encrypt 4 0 R /ID [<0123456789abcdef> <0123456789abcdef>] >>',
    'startxref',
    '404',
    '%%EOF',
  ].join('\n');
  return Buffer.from(pdf, 'ascii');
}

export async function createDocxBuffer(paragraphs: string[]): Promise<Buffer> {
  const doc = new Document({
    sections: [
      {
        children: paragraphs.map(
          (text) =>
            new Paragraph({
              children: [new TextRun(text)],
            })
        ),
      },
    ],
  });
  return Packer.toBuffer(doc);
}

export async function createGenericZipBuffer(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('hello.txt', 'Not a docx file');
  return zip.generateAsync({ type: 'nodebuffer' });
}

export async function createDocxWithXml(documentXml: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>'
  );
  zip.file('word/document.xml', documentXml);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
