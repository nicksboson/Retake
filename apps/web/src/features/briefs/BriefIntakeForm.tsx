import type { BriefRevisionDto, CampaignDto, ExtractedBriefPreview } from '@retake/contracts';
import { BRIEF_MAX_CHARS, BRIEF_MAX_FILE_BYTES } from '@retake/contracts';
import * as Tabs from '@radix-ui/react-tabs';
import { ArrowRight, CheckCircle2, FileText, RefreshCw, RotateCcw, Trash2, Upload } from 'lucide-react';
import { useEffect, useId, useRef, useState, type DragEvent } from 'react';
import { BriefProgress } from './BriefProgress';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { ApiClientError, apiClient, createIdempotencyKey } from '@/lib/api-client';
import { formatBytes, formatNumber } from '@/lib/format';

type SourceTab = 'upload' | 'paste';

export interface BriefIntakeFormProps {
  existingCampaign?: CampaignDto;
  onSaved?: (result: { campaign: CampaignDto; brief: BriefRevisionDto }) => void;
}

export function BriefIntakeForm({ existingCampaign, onSaved }: BriefIntakeFormProps) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [previewFirst, setPreviewFirst] = useState(false);
  const [processing, setProcessing] = useState<0 | 1 | null>(null);
  const titleId = useId();
  const brandId = useId();
  const titleErrorId = useId();
  const pasteTextareaId = useId();
  const pasteErrorId = useId();
  const uploadedTextareaId = useId();
  const uploadErrorId = useId();

  const [title, setTitle] = useState(existingCampaign?.title ?? '');
  const [brandName, setBrandName] = useState(existingCampaign?.brandName ?? '');
  const [sourceTab, setSourceTab] = useState<SourceTab>('upload');

  const [pastedText, setPastedText] = useState('');
  const [uploadedPreview, setUploadedPreview] = useState<ExtractedBriefPreview | null>(null);
  const [uploadedEditedText, setUploadedEditedText] = useState('');

  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [uploadingFilename, setUploadingFilename] = useState<string | null>(null);

  const [titleError, setTitleError] = useState<string | null>(null);
  const [sourceError, setSourceError] = useState<{
    code?: string;
    message: string;
    suggestPaste?: boolean;
  } | null>(null);

  const [isSaving, setIsSaving] = useState(false);
  const [savedResult, setSavedResult] = useState<{
    campaign: CampaignDto;
    brief: BriefRevisionDto;
  } | null>(null);

  const [retryFile, setRetryFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const submittingRef = useRef(false);
  const idempotencyKeyRef = useRef<string>(createIdempotencyKey());
  const createdCampaignRef = useRef<CampaignDto | null>(existingCampaign ?? null);

  useEffect(() => {
    return () => {
      uploadAbortRef.current?.abort();
    };
  }, []);

  const resetIdempotencyKey = () => {
    idempotencyKeyRef.current = createIdempotencyKey();
  };

  const cleanupActiveStagedUpload = async (stagedId?: string) => {
    const targetId = stagedId ?? uploadedPreview?.stagedUploadId;
    if (!targetId) return;
    try {
      await apiClient.discardStagedUpload(targetId);
    } catch {
      // Best-effort cleanup; server TTL also expires staged uploads
    }
  };

  const cancelInFlightUpload = () => {
    if (uploadAbortRef.current) {
      uploadAbortRef.current.abort();
      uploadAbortRef.current = null;
    }
    setIsUploading(false);
    setUploadPercent(0);
    setUploadingFilename(null);
  };

  const handleFileSelected = async (file: File | undefined | null) => {
    if (!file || submittingRef.current) return;
    setRetryFile(null);

    cancelInFlightUpload();
    setSourceError(null);
    setSavedResult(null);
    resetIdempotencyKey();

    if (file.size > BRIEF_MAX_FILE_BYTES) {
      setSourceError({
        code: 'BRIEF_FILE_TOO_LARGE',
        message:
          'This file exceeds the 10 MB limit. Compress the file, remove heavy images, or paste the brief text.',
        suggestPaste: true,
      });
      return;
    }

    const previousStagedId = uploadedPreview?.stagedUploadId;
    const controller = new AbortController();
    uploadAbortRef.current = controller;

    setIsUploading(true);
    setUploadPercent(0);
    setUploadingFilename(file.name);

    try {
      const preview = await apiClient.extractBriefWithProgress({
        file,
        signal: controller.signal,
        onProgress: (pct) => setUploadPercent(pct),
      });

      if (controller.signal.aborted) {
        return;
      }

      if (previousStagedId && previousStagedId !== preview.stagedUploadId) {
        void cleanupActiveStagedUpload(previousStagedId);
      }

      setUploadedPreview(preview);
      setUploadedEditedText(preview.originalText);
      if (!previewFirst) await saveBrief(true, preview);
      setSourceError(null);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof ApiClientError && err.code === 'ABORTED')) {
        return;
      }
      if (err instanceof ApiClientError) {
        if (err.retryable || err.status >= 500) setRetryFile(file);
        const suggestPaste =
          err.code === 'BRIEF_NO_TEXT' ||
          err.code === 'BRIEF_PDF_ENCRYPTED' ||
          err.code === 'BRIEF_UNSUPPORTED_TYPE' ||
          err.code === 'BRIEF_MIME_MISMATCH' ||
          err.code === 'BRIEF_INVALID_ENCODING' ||
          err.code === 'BRIEF_FILE_CORRUPT' ||
          err.code === 'BRIEF_TOO_MANY_PAGES' ||
          err.code === 'BRIEF_TOO_LONG' ||
          err.code === 'BRIEF_FILE_TOO_LARGE';
        setSourceError({
          code: err.code,
          message: err.message,
          suggestPaste,
        });
      } else {
        setSourceError({
          message: 'We could not extract text from this file. Try again or paste the brief text.',
          suggestPaste: true,
        });
      }
    } finally {
      if (uploadAbortRef.current === controller) {
        uploadAbortRef.current = null;
        setIsUploading(false);
      }
    }
  };

  const handleRemoveFile = () => {
    setRetryFile(null);
    cancelInFlightUpload();
    const prevId = uploadedPreview?.stagedUploadId;
    setUploadedPreview(null);
    setUploadedEditedText('');
    setSourceError(null);
    resetIdempotencyKey();
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    if (prevId) {
      void cleanupActiveStagedUpload(prevId);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    void handleFileSelected(file);
  };

  const switchToPaste = () => {
    setRetryFile(null);
    setSourceTab('paste');
    setSourceError(null);
    resetIdempotencyKey();
  };

  const activeCharCount = sourceTab === 'upload' ? uploadedEditedText.length : pastedText.length;
  const isOverCharLimit = activeCharCount > BRIEF_MAX_CHARS;
  const isEditedFromOriginal =
    uploadedPreview !== null && uploadedEditedText.trim() !== uploadedPreview.originalText.trim();

  const saveBrief = async (extract: boolean, fresh?: ExtractedBriefPreview) => {
    if (submittingRef.current || (isUploading && !fresh)) {
      return;
    }

    setTitleError(null);
    setSourceError(null);

    const preview = fresh ?? uploadedPreview;
    const text = fresh?.originalText ?? uploadedEditedText;
    const trimmedTitle =
      title.trim() ||
      (fresh
        ? fresh.originalFilename
            .replace(/\.[^.]+$/, '')
            .replace(/[_-]+/g, ' ')
            .trim()
            .slice(0, 140) || 'Untitled campaign'
        : '');
    if (fresh && !title.trim()) setTitle(trimmedTitle);
    if (!existingCampaign && trimmedTitle.length === 0) {
      setTitleError('Enter a campaign title before saving.');
      return;
    }

    if (sourceTab === 'upload') {
      if (!preview) {
        setSourceError({
          message: 'Upload a searchable PDF, DOCX, or UTF-8 TXT file, or switch to Paste text.',
          suggestPaste: true,
        });
        return;
      }
      if (text.trim().length === 0) {
        setSourceError({
          code: 'BRIEF_EMPTY_TEXT',
          message: 'Brief text cannot be empty or whitespace only.',
        });
        return;
      }
      if (text.trim().length > BRIEF_MAX_CHARS) {
        setSourceError({
          code: 'BRIEF_TOO_LONG',
          message: `Brief text exceeds the ${formatNumber(BRIEF_MAX_CHARS)}-character limit.`,
        });
        return;
      }
    } else {
      if (pastedText.trim().length === 0) {
        setSourceError({
          code: 'BRIEF_EMPTY_TEXT',
          message: 'Paste the campaign brief text (cannot be empty or whitespace only).',
        });
        return;
      }
      if (pastedText.trim().length > BRIEF_MAX_CHARS) {
        setSourceError({
          code: 'BRIEF_TOO_LONG',
          message: `Brief text exceeds the ${formatNumber(BRIEF_MAX_CHARS)}-character limit.`,
        });
        return;
      }
    }

    submittingRef.current = true;
    if (extract) setProcessing(0);
    setIsSaving(true);

    try {
      let targetCampaign = createdCampaignRef.current ?? existingCampaign ?? null;
      if (!targetCampaign) {
        const campaignRes = await apiClient.createCampaign(
          {
            title: trimmedTitle,
            brandName: brandName.trim() || null,
          },
          `${idempotencyKeyRef.current}_cmp`,
        );
        targetCampaign = campaignRes.campaign;
        createdCampaignRef.current = targetCampaign;
      }

      const briefRes = await apiClient.saveBriefForCampaign(
        targetCampaign.id,
        sourceTab === 'upload' && preview
          ? {
              sourceType: 'staged_upload',
              stagedUploadId: preview.stagedUploadId,
              text,
            }
          : {
              sourceType: 'paste',
              text: pastedText,
            },
        `${idempotencyKeyRef.current}_brf`,
      );

      const updatedCampaign: CampaignDto = {
        ...targetCampaign,
        currentBriefId: briefRes.brief.id,
      };

      if (extract) {
        setProcessing(1);
        let enqueueError = '';
        try {
          await apiClient.enqueueBriefExtraction(briefRes.brief.id, createIdempotencyKey());
        } catch (err) {
          enqueueError =
            err instanceof Error ? err.message : 'Could not start extraction. Your brief is saved.';
        }
        void client.invalidateQueries({ queryKey: ['campaigns'] });
        void client.invalidateQueries({ queryKey: ['campaign', targetCampaign.id] });
        navigate(
          '/campaigns/' + targetCampaign.id + '/briefs/' + briefRes.brief.id + '/requirements',
          { state: { enqueueError, filename: briefRes.brief.originalFilename } },
        );
        return;
      }
      setSavedResult({
        campaign: updatedCampaign,
        brief: briefRes.brief,
      });
      setUploadedPreview(null);
      resetIdempotencyKey();
      onSaved?.({ campaign: updatedCampaign, brief: briefRes.brief });
    } catch (err) {
      if (err instanceof ApiClientError) {
        setSourceError({
          code: err.code,
          message: err.message,
        });
      } else {
        setSourceError({
          message:
            'Could not save the brief right now. Your inputs are preserved; please try again.',
        });
      }
    } finally {
      setProcessing(null);
      submittingRef.current = false;
      setIsSaving(false);
    }
  };

  if (processing !== null || (isUploading && !previewFirst)) {
    return (
      <BriefProgress
        step={processing ?? 0}
        file={uploadingFilename ?? 'Campaign brief'}
        {...(processing === null ? { percent: uploadPercent, cancel: cancelInFlightUpload } : {})}
      />
    );
  }

  if (savedResult) {
    return (
      <section className="studio-surface rounded-[14px] p-6 sm:p-8 space-y-6 max-w-3xl">
        <Alert tone="success" title="Brief saved">
          <p>
            Saved <span className="font-medium text-ink">{savedResult.campaign.title}</span>
            {savedResult.campaign.brandName ? ` (${savedResult.campaign.brandName})` : ''} as{' '}
            <span className="tabular-nums font-medium text-ink">
              Revision {savedResult.brief.revision}
            </span>{' '}
            with{' '}
            <span className="tabular-nums font-medium text-ink">
              {formatNumber(savedResult.brief.characterCount)} characters
            </span>
            .
          </p>
        </Alert>

        <div className="flex flex-wrap items-center gap-3">
          <Link
            to={`/campaigns/${savedResult.campaign.id}/briefs/${savedResult.brief.id}`}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-[10px] text-[14px] font-medium bg-accent text-[var(--accent-foreground)] hover:bg-accent-hover transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
          >
            Open saved brief
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
          <Link
            to={`/campaigns/${savedResult.campaign.id}/briefs/${savedResult.brief.id}/requirements`}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-[10px] text-[14px] font-medium bg-surface text-ink border border-line-strong hover:bg-subtle transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Continue to requirements
          </Link>
          {!existingCampaign ? (
            <Button
              variant="secondary"
              onClick={() => {
                setSavedResult(null);
                setTitle('');
                setBrandName('');
                setPastedText('');
                setUploadedPreview(null);
                setUploadedEditedText('');
                createdCampaignRef.current = null;
                resetIdempotencyKey();
              }}
            >
              Start another campaign
            </Button>
          ) : null}
        </div>
      </section>
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void saveBrief(true);
      }}
      noValidate
      className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start"
    >
      <div className="lg:col-span-8 studio-surface rounded-[14px] p-5 sm:p-6 space-y-5">
        {!existingCampaign ? (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-accent-subtle text-[11px] font-semibold text-accent-text tabular-nums">
                1
              </span>
              <h2 className="text-[15px] font-semibold text-ink">Campaign details</h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor={titleId} className="block text-[13px] font-medium text-ink mb-1.5">
                  Campaign title{' '}
                  {sourceTab === 'upload' && !previewFirst ? (
                    <span className="text-muted font-normal">(defaults to file name)</span>
                  ) : (
                    <span className="text-[var(--danger-text)]">*</span>
                  )}
                </label>
                <input
                  id={titleId}
                  name="title"
                  type="text"
                  required={sourceTab === 'paste' || previewFirst}
                  maxLength={140}
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    if (titleError) setTitleError(null);
                    resetIdempotencyKey();
                  }}
                  aria-invalid={titleError ? 'true' : 'false'}
                  aria-describedby={titleError ? titleErrorId : undefined}
                  placeholder="e.g., Minto Summer Launch"
                  className="studio-input w-full min-h-[44px] rounded-[10px] px-3.5 py-2 text-[14px]"
                />
                {titleError ? (
                  <p id={titleErrorId} role="alert" className="mt-1.5 text-[13px] text-[var(--danger-text)]">
                    {titleError}
                  </p>
                ) : null}
              </div>

              <div>
                <label htmlFor={brandId} className="block text-[13px] font-medium text-ink mb-1.5">
                  Brand name <span className="text-muted font-normal">(optional)</span>
                </label>
                <input
                  id={brandId}
                  name="brandName"
                  type="text"
                  maxLength={120}
                  value={brandName}
                  onChange={(e) => {
                    setBrandName(e.target.value);
                    resetIdempotencyKey();
                  }}
                  placeholder="e.g., Minto"
                  className="studio-input w-full min-h-[44px] rounded-[10px] px-3.5 py-2 text-[14px]"
                />
              </div>
            </div>
          </div>
        ) : null}

        <Tabs.Root
          value={sourceTab}
          onValueChange={(val) => {
            setSourceTab(val as SourceTab);
            setSourceError(null);
            resetIdempotencyKey();
          }}
          className="space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-subtle pt-4">
            <div className="flex items-center gap-2">
              {!existingCampaign ? (
                <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-accent-subtle text-[11px] font-semibold text-accent-text tabular-nums">
                  2
                </span>
              ) : null}
              <h2 className="text-[15px] font-semibold text-ink">Campaign brief</h2>
            </div>

            <Tabs.List
              aria-label="Choose brief input method"
              className="inline-flex w-fit rounded-[10px] bg-subtle p-1 border border-line-subtle gap-1"
            >
              <Tabs.Trigger
                value="upload"
                className="studio-tab inline-flex items-center justify-center min-h-[44px] lg:min-h-[36px] rounded-[8px] px-2.5 min-[360px]:px-3.5 py-1.5 text-[12.5px] min-[360px]:text-[13px] font-medium whitespace-nowrap text-[var(--text-secondary)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                Upload document
              </Tabs.Trigger>
              <Tabs.Trigger
                value="paste"
                className="studio-tab inline-flex items-center justify-center min-h-[44px] lg:min-h-[36px] rounded-[8px] px-2.5 min-[360px]:px-3.5 py-1.5 text-[12.5px] min-[360px]:text-[13px] font-medium whitespace-nowrap text-[var(--text-secondary)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                Paste text
              </Tabs.Trigger>
            </Tabs.List>
          </div>

          <Tabs.Content value="upload" className="space-y-4 focus:outline-none">
            <input
              ref={fileInputRef}
              type="file"
              aria-label="Select campaign brief file"
              accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
              className="sr-only"
              onChange={(e) => {
                const selected = e.target.files?.[0];
                void handleFileSelected(selected);
              }}
            />

            {!uploadedPreview && !isUploading ? (
              <div
                onDragEnter={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                }}
                onDrop={handleDrop}
                className={`rounded-xl border-2 border-dashed p-6 sm:p-8 text-center transition-colors ${
                  isDragging
                    ? 'border-accent bg-accent-subtle'
                    : 'border-line-strong bg-subtle'
                }`}
              >
                <div className="mx-auto flex max-w-md flex-col items-center gap-3">
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-surface border border-line-subtle shadow-sm">
                    <Upload className="h-5 w-5 text-accent-text" aria-hidden="true" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-[15px] font-medium text-ink">
                      Drop your campaign brief here
                    </p>
                    <p className="text-[13px] text-secondary">
                      Searchable PDF, DOCX, or UTF-8 TXT &middot; Up to 10 MB, 50 pages
                    </p>
                  </div>
                  <Button variant="primary" onClick={() => fileInputRef.current?.click()}>
                    {previewFirst ? 'Choose file' : 'Choose brief'}
                  </Button>
                  <label className="inline-flex min-h-[44px] items-center gap-2.5 text-[13px] text-secondary cursor-pointer px-2">
                    <input
                      type="checkbox"
                      className="size-5 rounded accent-[var(--accent)] cursor-pointer"
                      checked={previewFirst}
                      onChange={(e) => setPreviewFirst(e.target.checked)}
                      disabled={!!uploadedPreview || isUploading}
                    />
                    Review text first
                  </label>
                </div>
              </div>
            ) : null}

            {isUploading ? (
              <div className="studio-subtle rounded-xl p-5 space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-medium text-ink">
                      Extracting text from {uploadingFilename ?? 'document'}
                    </p>
                    <p className="text-[13px] text-secondary tabular-nums">
                      Uploading {uploadPercent}%
                    </p>
                  </div>
                  <Button variant="secondary" onClick={cancelInFlightUpload}>
                    Cancel upload
                  </Button>
                </div>
                <div
                  role="progressbar"
                  aria-label="Brief upload progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={uploadPercent}
                  className="h-2 w-full overflow-hidden rounded-full bg-surface border border-line-subtle"
                >
                  <div
                    className="h-full rounded-full bg-accent transition-[width] duration-150"
                    style={{ width: `${uploadPercent}%` }}
                  />
                </div>
              </div>
            ) : null}

            {sourceError ? (
              <Alert
                id={uploadErrorId}
                tone="error"
                title="Could not use this brief document"
                actions={
                  <>
                    {retryFile ? (
                      <Button
                        type="button"
                        variant="primary"
                        onClick={() => void handleFileSelected(retryFile)}
                      >
                        Retry upload
                      </Button>
                    ) : null}
                    {sourceError.suggestPaste ? (
                      <Button variant="primary" onClick={switchToPaste}>
                        Switch to Paste text
                      </Button>
                    ) : null}
                    <Button variant="secondary" onClick={() => fileInputRef.current?.click()}>
                      Choose another file
                    </Button>
                  </>
                }
              >
                <p>{sourceError.message}</p>
              </Alert>
            ) : null}

            {uploadedPreview ? (
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 studio-subtle rounded-xl p-4">
                  <div className="flex items-start gap-3 min-w-0">
                    <FileText className="h-5 w-5 shrink-0 text-accent-text mt-0.5" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="truncate text-[14px] font-medium text-ink">
                        {uploadedPreview.originalFilename}
                      </p>
                      <p className="text-[12px] text-secondary tabular-nums">
                        {uploadedPreview.sourceType.toUpperCase()} &middot;{' '}
                        {formatBytes(uploadedPreview.fileSizeBytes)}
                        {uploadedPreview.pageCount
                          ? ` · ${uploadedPreview.pageCount} ${
                              uploadedPreview.pageCount === 1 ? 'page' : 'pages'
                            }`
                          : ''}
                        {` · ${uploadedPreview.paragraphs.length} ${
                          uploadedPreview.paragraphs.length === 1 ? 'paragraph' : 'paragraphs'
                        }`}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button variant="secondary" size="sm" onClick={() => fileInputRef.current?.click()}>
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      Replace
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={handleRemoveFile}
                      aria-label="Remove uploaded brief"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Remove
                    </Button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor={uploadedTextareaId}
                      className="text-[13px] font-medium text-ink"
                    >
                      Brief text to save
                    </label>
                    <div className="flex items-center gap-3">
                      {isEditedFromOriginal ? (
                        <button
                          type="button"
                          onClick={() => {
                            setUploadedEditedText(uploadedPreview.originalText);
                            resetIdempotencyKey();
                          }}
                          className="inline-flex items-center gap-1 text-[13px] font-medium text-accent-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          Reset to extracted text
                        </button>
                      ) : null}
                      <span
                        className={`text-[12px] tabular-nums ${
                          isOverCharLimit ? 'font-semibold text-[var(--danger-text)]' : 'text-muted'
                        }`}
                      >
                        {formatNumber(activeCharCount)} / {formatNumber(BRIEF_MAX_CHARS)} characters
                      </span>
                    </div>
                  </div>
                  <textarea
                    id={uploadedTextareaId}
                    rows={8}
                    value={uploadedEditedText}
                    onChange={(e) => {
                      setUploadedEditedText(e.target.value);
                      if (sourceError) setSourceError(null);
                      resetIdempotencyKey();
                    }}
                    aria-describedby={sourceError ? uploadErrorId : undefined}
                    className="studio-input w-full rounded-xl p-3.5 text-[14px] leading-relaxed"
                  />
                  <p className="text-[12px] text-muted">
                    {isEditedFromOriginal
                      ? 'Edited before save — the original extracted text stays preserved separately.'
                      : 'You can edit the extracted text here before saving without altering the stored original.'}
                  </p>
                </div>
              </div>
            ) : null}
          </Tabs.Content>

          <Tabs.Content value="paste" className="space-y-3 focus:outline-none">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor={pasteTextareaId} className="text-[13px] font-medium text-ink">
                Campaign brief text
              </label>
              <span
                className={`text-[12px] tabular-nums ${
                  isOverCharLimit ? 'font-semibold text-[var(--danger-text)]' : 'text-muted'
                }`}
              >
                {formatNumber(activeCharCount)} / {formatNumber(BRIEF_MAX_CHARS)} characters
              </span>
            </div>
            <textarea
              id={pasteTextareaId}
              name="pastedText"
              rows={7}
              value={pastedText}
              onChange={(e) => {
                setPastedText(e.target.value);
                if (sourceError) setSourceError(null);
                resetIdempotencyKey();
              }}
              aria-invalid={sourceError ? 'true' : 'false'}
              aria-describedby={sourceError ? pasteErrorId : undefined}
              placeholder="Paste deliverables, required spoken lines, on-screen codes, prohibited items, and timing rules…"
              className="studio-input w-full rounded-xl p-3.5 text-[14px] leading-relaxed"
            />
            {sourceError ? (
              <Alert id={pasteErrorId} tone="error" title="Check the pasted brief">
                <p>{sourceError.message}</p>
              </Alert>
            ) : null}
          </Tabs.Content>
        </Tabs.Root>

        {(sourceTab === 'paste' || uploadedPreview) && (
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-t border-line-subtle pt-4">
            <p className="text-[12px] text-muted">
              Building the checklist extracts deliverables automatically. Only use authorized briefs.
            </p>
            <div className="flex flex-wrap items-center justify-end gap-2 shrink-0">
              <Button
                type="button"
                variant="secondary"
                disabled={isSaving || isUploading}
                onClick={() => void saveBrief(false)}
              >
                Save brief only
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={isSaving || isUploading}
                aria-busy={isSaving}
              >
                Build checklist
              </Button>
            </div>
          </div>
        )}
      </div>

      <aside className="lg:col-span-4 space-y-4">
        {uploadedPreview ? (
          <div className="studio-surface rounded-[14px] p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[14px] font-semibold text-ink">Extracted brief preview</h3>
              <span className="text-[12px] text-muted tabular-nums">
                {uploadedPreview.paragraphs.length} paragraphs
              </span>
            </div>
            <div
              role="region"
              aria-label="Extracted brief preview"
              tabIndex={0}
              className="max-h-96 overflow-y-auto rounded-xl border border-line-subtle bg-subtle p-3.5 space-y-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {uploadedPreview.paragraphs.map((paragraph) => (
                <div key={paragraph.id} className="text-[13px] leading-relaxed text-ink">
                  <span className="mr-2 inline-flex items-center rounded bg-surface px-1.5 py-0.5 text-[11px] font-medium text-muted border border-line-subtle tabular-nums">
                    {paragraph.pageNumber ? `p.${paragraph.pageNumber} · ` : ''}
                    {paragraph.id}
                  </span>
                  <span className="whitespace-pre-wrap">{paragraph.text}</span>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="studio-surface rounded-[14px] p-5 space-y-4">
            <h3 className="text-[14px] font-semibold text-ink">What happens next</h3>
            <ul className="space-y-3 text-[13px] text-secondary">
              <li className="flex items-start gap-2.5">
                <CheckCircle2 className="h-4 w-4 text-accent-text shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  Retake preserves the verbatim brief text alongside an editable requirements checklist.
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <CheckCircle2 className="h-4 w-4 text-accent-text shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  Contradictions across sections (like conflicting coupon codes or cut lengths) are flagged before review.
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <CheckCircle2 className="h-4 w-4 text-accent-text shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  Supports searchable PDF, DOCX, and UTF-8 TXT up to 10 MB, 50 pages, and {formatNumber(BRIEF_MAX_CHARS)} characters.
                </span>
              </li>
            </ul>
            {sourceTab === 'upload' && !previewFirst ? (
              <p className="border-t border-line-subtle pt-3 text-[12px] text-muted">
                Uploading saves your brief automatically and starts extracting your checklist. Check{' '}
                <strong className="font-medium text-secondary">Review text first</strong> if you
                want to edit extracted paragraphs beforehand.
              </p>
            ) : null}
          </div>
        )}
      </aside>
    </form>
  );
}
