import type {
  BriefRevisionDto,
  ExtractedBriefPreview,
} from '@retake/contracts';
import { BRIEF_MAX_CHARS } from '@retake/contracts';
import { runWithOptionalTransaction } from '../db/connection';
import { AppError } from '../errors/app-error';
import { createId, hashSha256 } from '../ids/id-generator';
import type { BriefRevisionDoc } from '../models/brief-revision.model';
import {
  extractBriefFromUploadedFile,
  type ExtractBriefLimits,
} from '../policies/brief-extraction';
import { normalizeBriefText, parsePastedBriefText } from '../policies/brief-txt-parser';
import { sanitizeFilename } from '../policies/brief-validation';
import { AuditRepository } from '../repositories/audit.repository';
import { BriefRepository } from '../repositories/brief.repository';
import { CampaignRepository } from '../repositories/campaign.repository';
import { StagedUploadRepository } from '../repositories/staged-upload.repository';
import type { StorageAdapter } from '../storage/storage-adapter';

export function toBriefRevisionDto(doc: BriefRevisionDoc): BriefRevisionDto {
  return {
    id: doc._id,
    workspaceId: doc.workspaceId,
    campaignId: doc.campaignId,
    revision: doc.revision,
    sourceType: doc.sourceType,
    originalFilename: doc.originalFilename,
    mimeType: doc.mimeType,
    fileSizeBytes: doc.fileSizeBytes,
    originalText: doc.originalText,
    text: doc.text,
    isEdited: doc.isEdited,
    paragraphs: doc.paragraphs,
    pageCount: doc.pageCount,
    originalCharacterCount: doc.originalCharacterCount,
    characterCount: doc.characterCount,
    sourceHash: doc.sourceHash,
    status: doc.status,
    requirementsRevision: doc.requirementsRevision ?? 0,
    confirmedAt: doc.confirmedAt ? doc.confirmedAt.toISOString() : null,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export type SaveBriefSourcePayload =
  | {
      kind: 'paste';
      text: string;
      originalText?: string | undefined;
    }
  | {
      kind: 'staged_upload';
      stagedUploadId: string;
      editedText?: string | undefined;
    }
  | {
      kind: 'direct_upload';
      file: {
        originalFilename: string;
        mimeType: string;
        buffer: Buffer;
      };
      editedText?: string | undefined;
    };

function validateEditedBriefText(rawText: string, maxChars: number): string {
  const normalized = normalizeBriefText(rawText);
  if (normalized.length === 0) {
    throw AppError.unprocessable(
      'BRIEF_EMPTY_TEXT',
      'Brief text cannot be empty or whitespace only.'
    );
  }
  if (normalized.length > maxChars) {
    throw AppError.unprocessable(
      'BRIEF_TOO_LONG',
      `Brief text is ${normalized.length.toLocaleString()} characters, exceeding the ${maxChars.toLocaleString()}-character limit.`,
      { maxChars, actualChars: normalized.length }
    );
  }
  return normalized;
}

export class BriefService {
  constructor(
    private readonly storage: StorageAdapter,
    private readonly campaignRepo = new CampaignRepository(),
    private readonly briefRepo = new BriefRepository(),
    private readonly stagedRepo = new StagedUploadRepository(),
    private readonly auditRepo = new AuditRepository()
  ) {}

  async extractAndStageUpload(input: {
    workspaceId: string;
    actorId: string;
    file: {
      originalFilename: string;
      mimeType: string;
      buffer: Buffer;
    };
    limits?: ExtractBriefLimits;
    stagedTtlMinutes?: number;
  }): Promise<ExtractedBriefPreview> {
    const extracted = await extractBriefFromUploadedFile(input.file, input.limits);
    const stagedId = createId('stg');
    const storageKey = `workspaces/${input.workspaceId}/staged/${stagedId}/${extracted.originalFilename}`;
    const expiresAt = new Date(Date.now() + (input.stagedTtlMinutes ?? 30) * 60 * 1000);

    await this.storage.putObject({
      key: storageKey,
      body: input.file.buffer,
      contentType: extracted.mimeType,
    });

    try {
      await this.stagedRepo.create({
        id: stagedId,
        workspaceId: input.workspaceId,
        actorId: input.actorId,
        sourceType: extracted.sourceType,
        storageKey,
        originalFilename: extracted.originalFilename,
        mimeType: extracted.mimeType,
        fileSizeBytes: extracted.fileSizeBytes,
        originalText: extracted.originalText,
        paragraphs: extracted.paragraphs,
        pageCount: extracted.pageCount,
        characterCount: extracted.characterCount,
        sourceHash: extracted.sourceHash,
        expiresAt,
      });

      await this.auditRepo.record({
        workspaceId: input.workspaceId,
        actorId: input.actorId,
        action: 'brief.extracted',
        resourceType: 'staged_upload',
        resourceId: stagedId,
        metadata: {
          sourceType: extracted.sourceType,
          fileSizeBytes: extracted.fileSizeBytes,
          pageCount: extracted.pageCount,
          characterCount: extracted.characterCount,
        },
      });
    } catch (err) {
      await this.storage.deleteObject(storageKey).catch(() => undefined);
      throw err;
    }

    return {
      stagedUploadId: stagedId,
      sourceType: extracted.sourceType,
      originalFilename: extracted.originalFilename,
      mimeType: extracted.mimeType,
      fileSizeBytes: extracted.fileSizeBytes,
      originalText: extracted.originalText,
      paragraphs: extracted.paragraphs,
      pageCount: extracted.pageCount,
      characterCount: extracted.characterCount,
      sourceHash: extracted.sourceHash,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async discardStagedUpload(input: {
    workspaceId: string;
    stagedUploadId: string;
  }): Promise<void> {
    const deleted = await this.stagedRepo.deleteInWorkspace(
      input.workspaceId,
      input.stagedUploadId
    );
    if (deleted) {
      await this.storage.deleteObject(deleted.storageKey).catch(() => undefined);
    }
  }

  async saveBriefRevision(input: {
    workspaceId: string;
    actorId: string;
    campaignId: string;
    payload: SaveBriefSourcePayload;
    limits?: ExtractBriefLimits;
  }): Promise<BriefRevisionDto> {
    const maxChars = input.limits?.maxChars ?? BRIEF_MAX_CHARS;

    const existingCampaign = await this.campaignRepo.findByIdInWorkspace(
      input.workspaceId,
      input.campaignId
    );
    if (!existingCampaign) {
      throw AppError.notFound('Campaign not found.');
    }

    const briefId = createId('brf');
    let permanentStorageKey: string | null = null;
    let stagedStorageKeyToDelete: string | null = null;

    try {
      const prepared = await (async () => {
        if (input.payload.kind === 'paste') {
          const parsedFinal = parsePastedBriefText(input.payload.text, maxChars);
          const rawOriginal = input.payload.originalText
            ? parsePastedBriefText(input.payload.originalText, maxChars).originalText
            : parsedFinal.originalText;
          return {
            sourceType: 'paste' as const,
            storageKey: null,
            originalFilename: null,
            mimeType: 'text/plain',
            fileSizeBytes: Buffer.byteLength(parsedFinal.originalText, 'utf8'),
            originalText: rawOriginal,
            text: parsedFinal.originalText,
            paragraphs: parsedFinal.paragraphs,
            pageCount: null,
            sourceHash: hashSha256(rawOriginal),
          };
        }

        if (input.payload.kind === 'direct_upload') {
          const extracted = await extractBriefFromUploadedFile(input.payload.file, input.limits);
          const finalText =
            input.payload.editedText !== undefined
              ? validateEditedBriefText(input.payload.editedText, maxChars)
              : extracted.originalText;

          const safeFilename = sanitizeFilename(extracted.originalFilename);
          permanentStorageKey = `workspaces/${input.workspaceId}/campaigns/${input.campaignId}/briefs/${briefId}/${safeFilename}`;

          await this.storage.putObject({
            key: permanentStorageKey,
            body: input.payload.file.buffer,
            contentType: extracted.mimeType,
          });

          return {
            sourceType: extracted.sourceType,
            storageKey: permanentStorageKey,
            originalFilename: extracted.originalFilename,
            mimeType: extracted.mimeType,
            fileSizeBytes: extracted.fileSizeBytes,
            originalText: extracted.originalText,
            text: finalText,
            paragraphs: extracted.paragraphs,
            pageCount: extracted.pageCount,
            sourceHash: extracted.sourceHash,
          };
        }

        const staged = await this.stagedRepo.findActiveInWorkspace(
          input.workspaceId,
          input.payload.stagedUploadId
        );
        if (!staged) {
          throw AppError.unprocessable(
            'STAGED_UPLOAD_NOT_FOUND',
            'This uploaded file preview expired or was already saved. Please upload the file again or paste the brief text.'
          );
        }

        const finalText =
          input.payload.editedText !== undefined
            ? validateEditedBriefText(input.payload.editedText, maxChars)
            : staged.originalText;

        const fileBytes = await this.storage.getObject(staged.storageKey);
        const safeFilename = sanitizeFilename(staged.originalFilename);
        permanentStorageKey = `workspaces/${input.workspaceId}/campaigns/${input.campaignId}/briefs/${briefId}/${safeFilename}`;

        await this.storage.putObject({
          key: permanentStorageKey,
          body: fileBytes,
          contentType: staged.mimeType,
        });

        stagedStorageKeyToDelete = staged.storageKey;

        return {
          sourceType: staged.sourceType,
          storageKey: permanentStorageKey,
          originalFilename: staged.originalFilename,
          mimeType: staged.mimeType,
          fileSizeBytes: staged.fileSizeBytes,
          originalText: staged.originalText,
          text: finalText,
          paragraphs: staged.paragraphs,
          pageCount: staged.pageCount,
          sourceHash: staged.sourceHash,
        };
      })();

      const createdBrief = await runWithOptionalTransaction(async (session) => {
        const campaignInTx = await this.campaignRepo.findByIdInWorkspace(
          input.workspaceId,
          input.campaignId,
          session
        );
        if (!campaignInTx) {
          throw AppError.notFound('Campaign not found.');
        }

        if (input.payload.kind === 'staged_upload') {
          const claimed = await this.stagedRepo.claimInWorkspace(
            input.workspaceId,
            input.payload.stagedUploadId,
            session
          );
          if (!claimed) {
            throw AppError.conflict(
              'CONFLICT',
              'This staged upload was already used or expired. Upload the file again to save a new revision.'
            );
          }
        }

        const latest = await this.briefRepo.findLatestByCampaignInWorkspace(
          input.workspaceId,
          input.campaignId,
          session
        );
        const nextRevision = (latest?.revision ?? 0) + 1;

        const saved = await this.briefRepo.createRevision(
          {
            id: briefId,
            workspaceId: input.workspaceId,
            campaignId: input.campaignId,
            revision: nextRevision,
            sourceType: prepared.sourceType,
            storageKey: prepared.storageKey,
            originalFilename: prepared.originalFilename,
            mimeType: prepared.mimeType,
            fileSizeBytes: prepared.fileSizeBytes,
            originalText: prepared.originalText,
            text: prepared.text,
            paragraphs: prepared.paragraphs,
            pageCount: prepared.pageCount,
            sourceHash: prepared.sourceHash,
            createdBy: input.actorId,
          },
          session
        );

        await this.campaignRepo.setCurrentBriefId(
          input.workspaceId,
          input.campaignId,
          saved._id,
          session
        );

        await this.auditRepo.record(
          {
            workspaceId: input.workspaceId,
            actorId: input.actorId,
            action: 'brief.saved',
            resourceType: 'brief_revision',
            resourceId: saved._id,
            metadata: {
              campaignId: input.campaignId,
              revision: saved.revision,
              sourceType: saved.sourceType,
              characterCount: saved.characterCount,
              isEdited: saved.isEdited,
            },
          },
          session
        );

        return saved;
      });

      if (stagedStorageKeyToDelete) {
        await this.storage.deleteObject(stagedStorageKeyToDelete).catch(() => undefined);
      }

      return toBriefRevisionDto(createdBrief);
    } catch (err) {
      if (permanentStorageKey) {
        await this.storage.deleteObject(permanentStorageKey).catch(() => undefined);
      }
      throw err;
    }
  }

  async getBrief(input: { workspaceId: string; briefId: string }): Promise<BriefRevisionDto> {
    const brief = await this.briefRepo.findByIdInWorkspace(input.workspaceId, input.briefId);
    if (!brief) {
      throw AppError.notFound('Brief not found.');
    }
    return toBriefRevisionDto(brief);
  }
}
