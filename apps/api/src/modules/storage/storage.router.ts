import type { Readable } from 'node:stream';
import {
  AppError,
  LocalPrivateStorageAdapter,
  VideoRepository,
  type StorageAdapter,
} from '@retake/domain';
import type { Response } from 'express';
import { Router } from 'express';
import type { AppConfig } from '../../config/env';
import { asyncHandler } from '../../lib/async-handler';

function pipeReadStreamToResponse(stream: Readable, res: Response): void {
  res.on('close', () => {
    if (!res.writableEnded) {
      stream.destroy();
    }
  });
  stream.on('error', () => {
    if (!res.headersSent) {
      res.status(500).end();
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
}

function parseByteRange(
  rangeHeader: string,
  totalSize: number
): { start: number; end: number } | 'unsatisfiable' | null {
  if (!rangeHeader.startsWith('bytes=')) {
    return null;
  }

  const rangeSpec = rangeHeader.slice('bytes='.length).split(',')[0]?.trim() ?? '';
  const dashIndex = rangeSpec.indexOf('-');
  if (dashIndex === -1) {
    return 'unsatisfiable';
  }

  const startStr = rangeSpec.slice(0, dashIndex).trim();
  const endStr = rangeSpec.slice(dashIndex + 1).trim();

  if (startStr === '' && endStr === '') {
    return 'unsatisfiable';
  }

  if (startStr === '') {
    const suffixLen = Number(endStr);
    if (!Number.isInteger(suffixLen) || suffixLen <= 0) {
      return 'unsatisfiable';
    }
    const start = Math.max(0, totalSize - suffixLen);
    return { start, end: totalSize - 1 };
  }

  const start = Number(startStr);
  const end = endStr === '' ? totalSize - 1 : Math.min(Number(endStr), totalSize - 1);

  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    return 'unsatisfiable';
  }

  return { start, end };
}

export function createLocalStorageRouter(deps: {
  storage: StorageAdapter;
  config: AppConfig;
  videoRepo?: VideoRepository;
}): Router {
  const router = Router();
  const videoRepo = deps.videoRepo ?? new VideoRepository();

  router.put(
    '/upload/:token',
    asyncHandler(async (req, res) => {
      if (!(deps.storage instanceof LocalPrivateStorageAdapter)) {
        throw AppError.notFound('Direct local upload endpoint is disabled.');
      }

      const token = req.params['token'] ?? '';
      const payload = deps.storage.verifySignedToken(token, 'upload');

      const video = await videoRepo.findByIdInWorkspace(payload.workspaceId, payload.videoId);
      if (!video) {
        throw AppError.notFound('Upload target does not exist.');
      }

      if (video.processingState !== 'pending_upload') {
        throw AppError.conflict(
          'VIDEO_ALREADY_VALIDATED',
          'This upload target has already been finalized and cannot be overwritten.'
        );
      }

      if (video.uploadExpiresAt.getTime() <= Date.now()) {
        throw AppError.unprocessable(
          'VIDEO_UPLOAD_EXPIRED',
          'This upload target has expired.'
        );
      }

      const incomingType = (req.header('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
      if (payload.contentType && incomingType !== payload.contentType.toLowerCase()) {
        throw AppError.unsupportedMedia(
          'VIDEO_UNSUPPORTED_FORMAT',
          `Expected Content-Type "${payload.contentType}", received "${incomingType || 'none'}".`
        );
      }

      const declaredHeaderLen = Number(req.header('content-length') ?? '0');
      if (
        Number.isFinite(declaredHeaderLen) &&
        declaredHeaderLen > deps.config.videoMaxFileBytes
      ) {
        throw AppError.payloadTooLarge(
          'VIDEO_FILE_TOO_LARGE',
          'Uploaded video exceeds the maximum allowed byte size.'
        );
      }

      const stored = await deps.storage.putObjectFromStream(
        payload.key,
        req,
        deps.config.videoMaxFileBytes
      );

      res.status(200).json({
        ok: true,
        sizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
      });
    })
  );

  const handlePlayback = asyncHandler(async (req, res) => {
    if (!(deps.storage instanceof LocalPrivateStorageAdapter)) {
      throw AppError.notFound('Local playback endpoint is disabled.');
    }

    const token = req.params['token'] ?? '';
    const payload = deps.storage.verifySignedToken(token, 'playback');

    const video = await videoRepo.findByIdInWorkspace(payload.workspaceId, payload.videoId);
    if (!video || video.processingState !== 'ready') {
      throw AppError.notFound('Video is not available for playback.');
    }

    const head = await deps.storage.headObject(payload.key);
    if (!head.exists || head.sizeBytes <= 0) {
      throw AppError.notFound('Stored video bytes were not found.');
    }

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Cache-Control', 'private, no-store');

    const rangeHeader = req.header('range');
    if (rangeHeader) {
      const parsedRange = parseByteRange(rangeHeader, head.sizeBytes);
      if (parsedRange === 'unsatisfiable') {
        res.status(416);
        res.setHeader('Content-Range', `bytes */${head.sizeBytes}`);
        res.end();
        return;
      }

      if (parsedRange) {
        const chunkLength = parsedRange.end - parsedRange.start + 1;
        res.status(206);
        res.setHeader(
          'Content-Range',
          `bytes ${parsedRange.start}-${parsedRange.end}/${head.sizeBytes}`
        );
        res.setHeader('Content-Length', String(chunkLength));

        if (req.method === 'HEAD') {
          res.end();
          return;
        }

        const stream = deps.storage.openReadStream(payload.key, parsedRange);
        pipeReadStreamToResponse(stream, res);
        return;
      }
    }

    res.status(200);
    res.setHeader('Content-Length', String(head.sizeBytes));
    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const stream = deps.storage.openReadStream(payload.key);
    pipeReadStreamToResponse(stream, res);
  });

  router.get('/playback/:token', handlePlayback);
  router.head('/playback/:token', handlePlayback);

  return router;
}
