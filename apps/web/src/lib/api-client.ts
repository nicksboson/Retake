import { reviewCopy } from '@/lib/review-copy';
import type {
  AnalysisRunListResponse,
  AnalysisRunResponse,
  ApiErrorDetail,
  ApiErrorResponse,
  AuthSessionResponse,
  BillingStatusResponse,
  BriefRequirementsResponse,
  BriefResponse,
  CampaignListResponse,
  CampaignResponse,
  CompleteVideoUploadInput,
  CompleteVideoUploadResponse,
  ConfirmRequirementsInput,
  CreateAnalysisRunInput,
  CreateCampaignInput,
  CreateRazorpayOrderResponse,
  EnqueueExtractionResponse,
  ExtractedBriefPreview,
  GetRunFindingsResponse,
  InitVideoUploadInput,
  InitVideoUploadResponse,
  JobResponse,
  OverrideFindingInput,
  OverrideFindingResponse,
  PatchRequirementsInput,
  ResolveSpeechConflictInput,
  ResolveSpeechConflictResponse,
  RunEvidenceQuery,
  RunEvidenceResponse,
  RunReviewResponse,
  SampleDemoResponse,
  SaveBriefJsonInput,
  VerifyRazorpayPaymentInput,
  VerifyRazorpayPaymentResponse,
  VideoListResponse,
  VideoPlaybackResponse,
  VideoResponse,
} from '@retake/contracts';

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: ApiErrorDetail['code'] | 'NETWORK_ERROR' | 'ABORTED';
  public readonly requestId: string;
  public readonly retryable: boolean;

  constructor(params: {
    status: number;
    code: ApiErrorDetail['code'] | 'NETWORK_ERROR' | 'ABORTED';
    message: string;
    requestId?: string;
    retryable?: boolean;
  }) {
    super(params.message);
    this.name = 'ApiClientError';
    this.status = params.status;
    this.code = params.code;
    this.requestId = params.requestId ?? 'client';
    this.retryable = params.retryable ?? false;
  }
}

let activeCsrfToken: string | null = null;
let activeTokenProvider: (() => Promise<string | null>) | null = null;

export function setApiCsrfToken(token: string | null): void {
  activeCsrfToken = token;
}

export function setApiTokenProvider(provider: (() => Promise<string | null>) | null): void {
  activeTokenProvider = provider;
}

export function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `idem_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `idem_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

async function parseErrorResponse(res: Response): Promise<ApiClientError> {
  try {
    const json = (await res.json()) as Partial<ApiErrorResponse>;
    if (json && json.error && typeof json.error.message === 'string') {
      return new ApiClientError({
        status: res.status,
        code: json.error.code,
        message: reviewCopy(json.error.message),
        requestId: json.error.requestId,
        retryable: json.error.retryable,
      });
    }
  } catch {
    // ignore JSON parse failure
  }
  return new ApiClientError({
    status: res.status,
    code: 'INTERNAL_ERROR',
    message: `Request failed with status ${res.status}.`,
    retryable: res.status >= 500,
  });
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (activeTokenProvider && !headers.has('Authorization')) {
    try {
      const bearer = await activeTokenProvider();
      if (bearer) {
        headers.set('Authorization', `Bearer ${bearer}`);
      }
    } catch {
      // Fall through cleanly; server rejects unauthorized calls with 401.
    }
  }
  const method = (init.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && activeCsrfToken) {
    headers.set('X-CSRF-Token', activeCsrfToken);
  }

  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers,
      credentials: 'include',
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiClientError({
        status: 0,
        code: 'ABORTED',
        message: 'Request was cancelled.',
        retryable: false,
      });
    }
    throw new ApiClientError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'Could not reach the server. Check your connection and try again.',
      retryable: true,
    });
  }

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return (await res.json()) as T;
}

export const apiClient = {
  async getSession(): Promise<AuthSessionResponse> {
    const data = await apiFetch<AuthSessionResponse>('/api/v1/auth/session');
    setApiCsrfToken(data.csrfToken);
    return data;
  },

  async createDevSession(): Promise<AuthSessionResponse> {
    const data = await apiFetch<AuthSessionResponse>('/api/v1/auth/dev-session', {
      method: 'POST',
    });
    setApiCsrfToken(data.csrfToken);
    return data;
  },

  deleteCampaign(id: string): Promise<void> {
    return apiFetch('/api/v1/campaigns/' + encodeURIComponent(id), { method: 'DELETE' });
  },

  async listCampaigns(cursor?: string | null): Promise<CampaignListResponse> {
    const params = new URLSearchParams({ limit: '20' });
    if (cursor) params.set('cursor', cursor);
    return apiFetch<CampaignListResponse>(`/api/v1/campaigns?${params.toString()}`);
  },

  async getCampaign(campaignId: string): Promise<CampaignResponse> {
    return apiFetch<CampaignResponse>(`/api/v1/campaigns/${encodeURIComponent(campaignId)}`);
  },

  async createCampaign(
    input: CreateCampaignInput,
    idempotencyKey?: string
  ): Promise<CampaignResponse> {
    return apiFetch<CampaignResponse>('/api/v1/campaigns', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
      body: JSON.stringify(input),
    });
  },

  async saveBriefForCampaign(
    campaignId: string,
    input: SaveBriefJsonInput,
    idempotencyKey?: string
  ): Promise<BriefResponse> {
    return apiFetch<BriefResponse>(
      `/api/v1/campaigns/${encodeURIComponent(campaignId)}/briefs`,
      {
        method: 'POST',
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
        body: JSON.stringify(input),
      }
    );
  },

  async getBrief(briefId: string): Promise<BriefResponse> {
    return apiFetch<BriefResponse>(`/api/v1/briefs/${encodeURIComponent(briefId)}`);
  },

  async discardStagedUpload(stagedUploadId: string): Promise<void> {
    await apiFetch<void>(`/api/v1/briefs/staged/${encodeURIComponent(stagedUploadId)}`, {
      method: 'DELETE',
    });
  },

  async enqueueBriefExtraction(
    briefId: string,
    idempotencyKey?: string
  ): Promise<EnqueueExtractionResponse> {
    return apiFetch<EnqueueExtractionResponse>(
      `/api/v1/briefs/${encodeURIComponent(briefId)}/extractions`,
      {
        method: 'POST',
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
      }
    );
  },

  async getJob(jobId: string): Promise<JobResponse> {
    return apiFetch<JobResponse>(`/api/v1/jobs/${encodeURIComponent(jobId)}`);
  },

  async getBriefRequirements(briefId: string): Promise<BriefRequirementsResponse> {
    return apiFetch<BriefRequirementsResponse>(
      `/api/v1/briefs/${encodeURIComponent(briefId)}/requirements`
    );
  },

  async patchBriefRequirements(
    briefId: string,
    input: PatchRequirementsInput
  ): Promise<BriefRequirementsResponse> {
    return apiFetch<BriefRequirementsResponse>(
      `/api/v1/briefs/${encodeURIComponent(briefId)}/requirements`,
      {
        method: 'PATCH',
        body: JSON.stringify(input),
      }
    );
  },

  async confirmBriefRequirements(
    briefId: string,
    input: ConfirmRequirementsInput,
    idempotencyKey?: string
  ): Promise<BriefRequirementsResponse> {
    return apiFetch<BriefRequirementsResponse>(
      `/api/v1/briefs/${encodeURIComponent(briefId)}/confirm`,
      {
        method: 'POST',
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
        body: JSON.stringify(input),
      }
    );
  },

  async initVideoUpload(
    campaignId: string,
    input: InitVideoUploadInput,
    idempotencyKey?: string
  ): Promise<InitVideoUploadResponse> {
    return apiFetch<InitVideoUploadResponse>(
      `/api/v1/campaigns/${encodeURIComponent(campaignId)}/videos/init`,
      {
        method: 'POST',
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
        body: JSON.stringify(input),
      }
    );
  },

  async listCampaignVideos(campaignId: string): Promise<VideoListResponse> {
    return apiFetch<VideoListResponse>(
      `/api/v1/campaigns/${encodeURIComponent(campaignId)}/videos`
    );
  },

  async getVideo(videoId: string): Promise<VideoResponse> {
    return apiFetch<VideoResponse>(`/api/v1/videos/${encodeURIComponent(videoId)}`);
  },

  async completeVideoUpload(
    videoId: string,
    input: CompleteVideoUploadInput = {}
  ): Promise<CompleteVideoUploadResponse> {
    return apiFetch<CompleteVideoUploadResponse>(
      `/api/v1/videos/${encodeURIComponent(videoId)}/complete`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    );
  },

  async getVideoPlaybackUrl(videoId: string): Promise<VideoPlaybackResponse> {
    return apiFetch<VideoPlaybackResponse>(
      `/api/v1/videos/${encodeURIComponent(videoId)}/playback`
    );
  },

  async createAnalysisRun(
    videoId: string,
    input: CreateAnalysisRunInput,
    idempotencyKey?: string
  ): Promise<AnalysisRunResponse> {
    return apiFetch<AnalysisRunResponse>(
      `/api/v1/videos/${encodeURIComponent(videoId)}/runs`,
      {
        method: 'POST',
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
        body: JSON.stringify(input),
      }
    );
  },

  async listCampaignRuns(campaignId: string): Promise<AnalysisRunListResponse> {
    return apiFetch<AnalysisRunListResponse>(
      `/api/v1/campaigns/${encodeURIComponent(campaignId)}/runs`
    );
  },

  async getAnalysisRun(runId: string): Promise<AnalysisRunResponse> {
    return apiFetch<AnalysisRunResponse>(`/api/v1/runs/${encodeURIComponent(runId)}`);
  },

  async retryAnalysisRun(
    runId: string,
    idempotencyKey?: string
  ): Promise<AnalysisRunResponse> {
    return apiFetch<AnalysisRunResponse>(`/api/v1/runs/${encodeURIComponent(runId)}/retry`, {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
      body: JSON.stringify({}),
    });
  },

  async cancelAnalysisRun(runId: string): Promise<AnalysisRunResponse> {
    return apiFetch<AnalysisRunResponse>(`/api/v1/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  async proceedPartialAnalysisRun(runId: string): Promise<AnalysisRunResponse> {
    return apiFetch<AnalysisRunResponse>(`/api/v1/runs/${encodeURIComponent(runId)}/proceed`, {
      method: 'POST',
      body: JSON.stringify({ acknowledgeUncertainChecks: true }),
    });
  },

  uploadVideoToSignedUrl(params: {
    url: string;
    headers: Record<string, string>;
    file: File;
    signal?: AbortSignal;
    onProgress?: (percent: number) => void;
  }): Promise<void> {
    if (typeof XMLHttpRequest === 'undefined') {
      params.onProgress?.(50);
      return fetch(params.url, {
        method: 'PUT',
        headers: params.headers,
        body: params.file,
        ...(params.signal ? { signal: params.signal } : {}),
      }).then((res) => {
        if (!res.ok) {
          throw new ApiClientError({
            status: res.status,
            code: 'INTERNAL_ERROR',
            message: `Video upload failed with status ${res.status}.`,
            retryable: res.status >= 500,
          });
        }
        params.onProgress?.(100);
      });
    }

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', params.url, true);

      for (const [key, value] of Object.entries(params.headers)) {
        xhr.setRequestHeader(key, value);
      }

      const onAbort = () => xhr.abort();

      if (params.signal) {
        if (params.signal.aborted) {
          reject(
            new ApiClientError({
              status: 0,
              code: 'ABORTED',
              message: 'Video upload cancelled.',
            })
          );
          return;
        }
        params.signal.addEventListener('abort', onAbort, { once: true });
      }

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          const percent = Math.min(100, Math.round((event.loaded / event.total) * 100));
          params.onProgress?.(percent);
        }
      };

      xhr.onload = () => {
        params.signal?.removeEventListener('abort', onAbort);
        if (xhr.status >= 200 && xhr.status < 300) {
          params.onProgress?.(100);
          resolve();
          return;
        }
        reject(
          new ApiClientError({
            status: xhr.status,
            code: xhr.status === 403 ? 'VIDEO_UPLOAD_EXPIRED' : 'INTERNAL_ERROR',
            message:
              xhr.status === 403
                ? 'Upload URL expired before upload completed. Retry to get a fresh upload link.'
                : `Upload failed with status ${xhr.status}. Please retry.`,
            retryable: true,
          })
        );
      };

      xhr.onerror = () => {
        params.signal?.removeEventListener('abort', onAbort);
        reject(
          new ApiClientError({
            status: 0,
            code: 'NETWORK_ERROR',
            message: 'Video upload failed due to a network interruption. Check your connection and retry.',
            retryable: true,
          })
        );
      };

      xhr.onabort = () => {
        params.signal?.removeEventListener('abort', onAbort);
        reject(
          new ApiClientError({
            status: 0,
            code: 'ABORTED',
            message: 'Video upload cancelled.',
          })
        );
      };

      xhr.send(params.file);
    });
  },

  async extractBriefWithProgress(params: {
    file: File;
    signal?: AbortSignal;
    onProgress?: (percent: number) => void;
  }): Promise<ExtractedBriefPreview> {
    const formData = new FormData();
    formData.append('file', params.file);

    // Fallback cleanly to fetch if XMLHttpRequest is unavailable or mocked in tests
    if (typeof XMLHttpRequest === 'undefined') {
      params.onProgress?.(50);
      return apiFetch<ExtractedBriefPreview>('/api/v1/briefs/extract', {
        method: 'POST',
        body: formData,
        ...(params.signal ? { signal: params.signal } : {}),
      });
    }

    const bearer = activeTokenProvider ? await activeTokenProvider().catch(() => null) : null;

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/v1/briefs/extract', true);
      xhr.withCredentials = true;

      if (bearer) {
        xhr.setRequestHeader('Authorization', `Bearer ${bearer}`);
      }
      if (activeCsrfToken) {
        xhr.setRequestHeader('X-CSRF-Token', activeCsrfToken);
      }

      const onAbort = () => {
        xhr.abort();
      };

      if (params.signal) {
        if (params.signal.aborted) {
          reject(
            new ApiClientError({
              status: 0,
              code: 'ABORTED',
              message: 'Upload cancelled.',
            })
          );
          return;
        }
        params.signal.addEventListener('abort', onAbort, { once: true });
      }

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          const percent = Math.min(100, Math.round((event.loaded / event.total) * 100));
          params.onProgress?.(percent);
        }
      };

      xhr.onload = () => {
        params.signal?.removeEventListener('abort', onAbort);
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const parsed = JSON.parse(xhr.responseText) as ExtractedBriefPreview;
            params.onProgress?.(100);
            resolve(parsed);
          } catch {
            reject(
              new ApiClientError({
                status: xhr.status,
                code: 'INTERNAL_ERROR',
                message: 'Server returned an unreadable response.',
                retryable: true,
              })
            );
          }
          return;
        }

        try {
          const parsedErr = JSON.parse(xhr.responseText) as Partial<ApiErrorResponse>;
          if (parsedErr.error && typeof parsedErr.error.message === 'string') {
            reject(
              new ApiClientError({
                status: xhr.status,
                code: parsedErr.error.code,
                message: parsedErr.error.message,
                requestId: parsedErr.error.requestId,
                retryable: parsedErr.error.retryable,
              })
            );
            return;
          }
        } catch {
          // ignore parse failure
        }

        reject(
          new ApiClientError({
            status: xhr.status,
            code: 'INTERNAL_ERROR',
            message: xhr.status >= 500
              ? 'The upload service is unavailable. Retry in a moment. Your file is still selected.'
              : 'The upload could not be completed. Please check the file and try again.',
            retryable: xhr.status >= 500,
          })
        );
      };

      xhr.onerror = () => {
        params.signal?.removeEventListener('abort', onAbort);
        reject(
          new ApiClientError({
            status: 0,
            code: 'NETWORK_ERROR',
            message: 'Upload failed due to a network error. Please try again.',
            retryable: true,
          })
        );
      };

      xhr.onabort = () => {
        params.signal?.removeEventListener('abort', onAbort);
        reject(
          new ApiClientError({
            status: 0,
            code: 'ABORTED',
            message: 'Upload cancelled.',
          })
        );
      };

      xhr.send(formData);
    });
  },

  getRunEvidence(
    runId: string,
    query: Partial<RunEvidenceQuery> = {}
  ): Promise<RunEvidenceResponse> {
    const params = new URLSearchParams();
    if (query.tab) params.set('tab', query.tab);
    if (query.source) params.set('source', query.source);
    if (query.q && query.q.trim().length > 0) params.set('q', query.q.trim());
    if (query.cursor) params.set('cursor', query.cursor);
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    const qs = params.toString();
    return apiFetch<RunEvidenceResponse>(
      `/api/v1/runs/${runId}/evidence${qs ? `?${qs}` : ''}`
    );
  },

  resolveSpeechConflict(
    runId: string,
    conflictId: string,
    input: ResolveSpeechConflictInput,
    idempotencyKey?: string
  ): Promise<ResolveSpeechConflictResponse> {
    return apiFetch<ResolveSpeechConflictResponse>(
      `/api/v1/runs/${runId}/conflicts/${conflictId}/resolve`,
      {
        method: 'POST',
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
        body: JSON.stringify(input),
      }
    );
  },

  getRunFindings(runId: string): Promise<GetRunFindingsResponse> {
    return apiFetch<GetRunFindingsResponse>(`/api/v1/runs/${runId}/findings`);
  },

  getRunReview(runId: string): Promise<RunReviewResponse> {
    return apiFetch<RunReviewResponse>(`/api/v1/runs/${runId}/review`);
  },

  triggerRunAssessment(
    runId: string,
    idempotencyKey?: string
  ): Promise<AnalysisRunResponse> {
    return apiFetch<AnalysisRunResponse>(`/api/v1/runs/${runId}/assess`, {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify({}),
    });
  },

  overrideFinding(
    findingId: string,
    input: OverrideFindingInput,
    idempotencyKey?: string
  ): Promise<OverrideFindingResponse> {
    return apiFetch<OverrideFindingResponse>(`/api/v1/findings/${findingId}/override`, {
      method: 'PATCH',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(input),
    });
  },

  getBillingStatus(): Promise<BillingStatusResponse> {
    return apiFetch<BillingStatusResponse>('/api/v1/billing/status');
  },

  launchSampleDemo(idempotencyKey?: string): Promise<SampleDemoResponse> {
    return apiFetch<SampleDemoResponse>('/api/v1/billing/sample', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify({}),
    });
  },

  createProOrder(idempotencyKey?: string): Promise<CreateRazorpayOrderResponse> {
    return apiFetch<CreateRazorpayOrderResponse>('/api/v1/billing/razorpay/order', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify({}),
    });
  },

  verifyRazorpayPayment(input: VerifyRazorpayPaymentInput): Promise<VerifyRazorpayPaymentResponse> {
    return apiFetch<VerifyRazorpayPaymentResponse>('/api/v1/billing/razorpay/verify', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
};
