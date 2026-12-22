import { FREE_TIER_ANALYSIS_LIMIT, PRO_TIER_ANALYSIS_LIMIT, type BillingStatusResponse } from '@retake/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Crown, Sparkles, X } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { useAuth } from '@/features/auth/AuthContext';
import { apiClient, createIdempotencyKey } from '@/lib/api-client';

interface RazorpayCheckoutInstance {
  open: () => void;
  on?: (event: string, handler: (res: { error?: { description?: string } }) => void) => void;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => RazorpayCheckoutInstance;
  }
}

let razorpayScriptPromise: Promise<void> | null = null;

function loadRazorpayCheckoutScript(): Promise<void> {
  if (typeof window !== 'undefined' && typeof window.Razorpay === 'function') {
    return Promise.resolve();
  }
  if (razorpayScriptPromise) return razorpayScriptPromise;

  razorpayScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      razorpayScriptPromise = null;
      reject(new Error('Could not load Razorpay Checkout. Check your internet connection.'));
    };
    document.head.appendChild(script);
  });

  return razorpayScriptPromise;
}

interface BillingContextValue {
  status: BillingStatusResponse | undefined;
  isLoading: boolean;
  openUpgradeModal: () => void;
  closeUpgradeModal: () => void;
  launchSample: () => Promise<void>;
  isLaunchingSample: boolean;
  refreshBilling: () => Promise<void>;
}

const BillingContext = createContext<BillingContextValue | null>(null);

export function BillingProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [sampleBusy, setSampleBusy] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [upgradeSuccess, setUpgradeSuccess] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['billing-status', auth.session?.workspace.id],
    queryFn: () => apiClient.getBillingStatus(),
    enabled: auth.status === 'authenticated' && Boolean(auth.session?.workspace.id),
    retry: false,
    staleTime: 10_000,
  });

  const refreshBilling = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ['billing-status'] });
  }, [queryClient]);

  const openUpgradeModal = useCallback(() => {
    setCheckoutError(null);
    setUpgradeSuccess(null);
    setModalOpen(true);
    const el = dialogRef.current;
    if (el && !el.open) {
      if (typeof el.showModal === 'function') el.showModal();
      else el.setAttribute('open', '');
    }
  }, []);

  const closeUpgradeModal = useCallback(() => {
    if (checkoutBusy) return;
    const el = dialogRef.current;
    if (el?.open) {
      if (typeof el.close === 'function') el.close();
      else el.removeAttribute('open');
    }
    setModalOpen(false);
  }, [checkoutBusy]);

  useEffect(() => {
    if (auth.status !== 'authenticated') {
      const el = dialogRef.current;
      if (el?.open) {
        if (typeof el.close === 'function') el.close();
        else el.removeAttribute('open');
      }
      setModalOpen(false);
    }
  }, [auth.status]);

  const handleLaunchSample = useCallback(async () => {
    if (sampleBusy) return;
    setSampleBusy(true);
    setCheckoutError(null);
    try {
      const res = await apiClient.launchSampleDemo(createIdempotencyKey());
      await queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      await queryClient.invalidateQueries({ queryKey: ['billing-status'] });
      closeUpgradeModal();
      navigate(
        `/campaigns/${res.campaignId}/videos/${res.videoId}/review?runId=${res.runId}&tab=assessment`
      );
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : 'Could not launch the free sample.');
    } finally {
      setSampleBusy(false);
    }
  }, [closeUpgradeModal, navigate, queryClient, sampleBusy]);

  const handleStartRazorpayCheckout = async () => {
    if (checkoutBusy) return;
    setCheckoutBusy(true);
    setCheckoutError(null);
    setUpgradeSuccess(null);

    try {
      const [order] = await Promise.all([
        apiClient.createProOrder(createIdempotencyKey()),
        loadRazorpayCheckoutScript(),
      ]);

      const RazorpayCtor = window.Razorpay;
      if (typeof RazorpayCtor !== 'function') {
        throw new Error('Razorpay Checkout failed to initialize.');
      }

      // Close native top-layer <dialog> cleanly so Razorpay iframe overlay sits clickable on top.
      const el = dialogRef.current;
      if (el?.open) {
        if (typeof el.close === 'function') el.close();
        else el.removeAttribute('open');
      }

      await new Promise<void>((resolve, reject) => {
        const instance = new RazorpayCtor({
          key: order.keyId,
          amount: order.amount,
          currency: order.currency,
          name: 'Retake',
          description: order.description,
          order_id: order.orderId,
          prefill: {
            ...(order.prefillName ? { name: order.prefillName } : {}),
            ...(order.prefillEmail ? { email: order.prefillEmail } : {}),
          },
          theme: {
            color: '#111318',
          },
          modal: {
            ondismiss: () => {
              reject(new Error('Checkout window closed before payment completed.'));
            },
          },
          handler: (response: {
            razorpay_order_id: string;
            razorpay_payment_id: string;
            razorpay_signature: string;
          }) => {
            void (async () => {
              try {
                const verified = await apiClient.verifyRazorpayPayment({
                  razorpay_order_id: response.razorpay_order_id,
                  razorpay_payment_id: response.razorpay_payment_id,
                  razorpay_signature: response.razorpay_signature,
                });
                queryClient.setQueryData(
                  ['billing-status', auth.session?.workspace.id],
                  verified.billing
                );
                await queryClient.invalidateQueries({ queryKey: ['billing-status'] });
                setUpgradeSuccess(
                  `Upgraded to Pro. ${verified.billing.analysisLimit} total analyses unlocked.`
                );
                resolve();
              } catch (verifyErr) {
                reject(
                  verifyErr instanceof Error
                    ? verifyErr
                    : new Error('Could not verify Razorpay payment.')
                );
              }
            })();
          },
        });

        instance.on?.('payment.failed', (failure) => {
          reject(new Error(failure.error?.description ?? 'Razorpay test payment failed.'));
        });

        instance.open();
      });

      if (modalOpen && dialogRef.current && !dialogRef.current.open) {
        if (typeof dialogRef.current.showModal === 'function') dialogRef.current.showModal();
        else dialogRef.current.setAttribute('open', '');
      }
    } catch (err) {
      if (modalOpen && dialogRef.current && !dialogRef.current.open) {
        if (typeof dialogRef.current.showModal === 'function') dialogRef.current.showModal();
        else dialogRef.current.setAttribute('open', '');
      }
      setCheckoutError(err instanceof Error ? err.message : 'Unable to start Razorpay checkout.');
    } finally {
      setCheckoutBusy(false);
    }
  };

  const billing = query.data;
  const planTier = billing?.planTier ?? auth.session?.workspace.planTier ?? 'free';
  const limit = billing?.analysisLimit ?? (planTier === 'pro' ? PRO_TIER_ANALYSIS_LIMIT : FREE_TIER_ANALYSIS_LIMIT);
  const completed = billing?.analysesCompleted ?? 0;
  const reserved = billing?.analysesReserved ?? 0;
  const remaining = billing?.remainingAnalyses ?? Math.max(0, limit - completed - reserved);

  return (
    <BillingContext.Provider
      value={{
        status: billing,
        isLoading: query.isLoading,
        openUpgradeModal,
        closeUpgradeModal,
        launchSample: handleLaunchSample,
        isLaunchingSample: sampleBusy,
        refreshBilling,
      }}
    >
      {children}

      <dialog
        ref={dialogRef}
        aria-labelledby="billing-modal-title"
        onCancel={(e) => {
          e.preventDefault();
          closeUpgradeModal();
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            closeUpgradeModal();
          }
        }}
        className="m-auto w-[min(640px,calc(100vw-2rem))] max-w-none max-h-[88vh] p-0 overflow-hidden rounded-[18px] border border-line-subtle bg-elevated text-ink shadow-[var(--shadow-elevated)] backdrop:bg-black/60 backdrop:backdrop-blur-[2px]"
      >
        <div className="flex max-h-[88vh] flex-col overflow-hidden">
          <div className="shrink-0 flex items-center justify-between gap-3 border-b border-line-subtle bg-elevated px-5 sm:px-6 py-4">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-accent-subtle text-accent-text border border-[var(--accent-border)]">
                <Crown className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <h2 id="billing-modal-title" className="text-[18px] font-semibold tracking-tight text-ink">
                  Workspace plan &amp; limits
                </h2>
                <p className="text-[12px] text-secondary">
                  {planTier === 'pro' ? 'Pro workspace active' : 'Free workspace tier · Razorpay test checkout'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={closeUpgradeModal}
              disabled={checkoutBusy}
              aria-label="Close"
              title="Close"
              className="inline-flex min-h-[44px] min-w-[44px] lg:min-h-[36px] lg:min-w-[36px] items-center justify-center rounded-lg text-secondary hover:bg-subtle hover:text-ink transition-colors"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6 space-y-5">
            {upgradeSuccess ? (
              <Alert tone="success" title="Plan upgraded to Pro">
                <p>{upgradeSuccess}</p>
              </Alert>
            ) : null}

            {checkoutError ? (
              <Alert tone="error" title="Checkout notice">
                <p>{checkoutError}</p>
              </Alert>
            ) : null}

            <div className="studio-subtle rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[14px] font-semibold text-ink">
                    {planTier === 'pro' ? 'Pro Plan' : 'Free Plan'}
                  </span>
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11px] font-semibold border ${
                      planTier === 'pro'
                        ? 'bg-[var(--success-subtle)] text-[var(--success-text)] border-[var(--success-border)]'
                        : 'bg-surface text-secondary border-line-subtle'
                    }`}
                  >
                    {planTier.toUpperCase()}
                  </span>
                </div>
                <span className="text-[13px] font-medium text-ink tabular-nums">
                  {remaining} of {limit} analyses remaining
                </span>
              </div>

              <div className="h-2 w-full rounded-full bg-surface border border-line-subtle overflow-hidden">
                <div
                  className="h-full rounded-full bg-accent transition-[width] duration-300"
                  style={{
                    width: `${Math.min(100, Math.round(((completed + reserved) / Math.max(1, limit)) * 100))}%`,
                  }}
                />
              </div>

              <p className="text-[12px] text-secondary tabular-nums">
                {completed} completed{reserved > 0 ? ` · ${reserved} running` : ''} · Existing notes and email drafts stay accessible even if limit is reached.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div
                className={`rounded-xl border p-4 space-y-2.5 ${
                  planTier === 'free'
                    ? 'border-[var(--accent-border)] bg-accent-subtle'
                    : 'border-line-subtle bg-surface'
                }`}
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-[15px] font-semibold text-ink">Free</h3>
                  <span className="text-[13px] font-semibold text-ink">$0</span>
                </div>
                <ul className="space-y-1.5 text-[13px] text-secondary">
                  <li className="flex items-center gap-2">
                    <CheckCircle2 className="h-3.5 w-3.5 text-accent-text shrink-0" />
                    {FREE_TIER_ANALYSIS_LIMIT} completed video analyses
                  </li>
                  <li className="flex items-center gap-2">
                    <CheckCircle2 className="h-3.5 w-3.5 text-accent-text shrink-0" />
                    1 interactive sample demo outside quota
                  </li>
                  <li className="flex items-center gap-2">
                    <CheckCircle2 className="h-3.5 w-3.5 text-accent-text shrink-0" />
                    Full review notes &amp; creator drafts
                  </li>
                </ul>
              </div>

              <div
                className={`rounded-xl border p-4 space-y-2.5 ${
                  planTier === 'pro'
                    ? 'border-[var(--success-border)] bg-[var(--success-subtle)]'
                    : 'border-line-subtle studio-surface'
                }`}
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-[15px] font-semibold text-ink">Pro</h3>
                  <span className="text-[13px] font-semibold text-ink">
                    {billing?.proPriceDisplay ?? '$49/mo'}
                  </span>
                </div>
                <ul className="space-y-1.5 text-[13px] text-secondary">
                  <li className="flex items-center gap-2">
                    <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success-text)] shrink-0" />
                    {billing?.proAmountSubunits ? PRO_TIER_ANALYSIS_LIMIT : 50} total real analyses
                  </li>
                  <li className="flex items-center gap-2">
                    <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success-text)] shrink-0" />
                    Failed or cancelled runs refund quota
                  </li>
                  <li className="flex items-center gap-2">
                    <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success-text)] shrink-0" />
                    Test checkout via Razorpay ({billing?.proCurrency ?? 'USD'})
                  </li>
                </ul>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-line-subtle">
              <Button
                type="button"
                variant="secondary"
                disabled={sampleBusy || checkoutBusy}
                onClick={() => void handleLaunchSample()}
              >
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                {sampleBusy
                  ? 'Preparing sample…'
                  : (billing?.freeSampleUsed ?? 0) > 0
                    ? 'Open sample campaign'
                    : 'Try free sample (no quota)'}
              </Button>

              {planTier === 'free' ? (
                <Button
                  type="button"
                  variant="primary"
                  disabled={checkoutBusy || !billing?.razorpayConfigured}
                  onClick={() => void handleStartRazorpayCheckout()}
                >
                  <Crown className="h-4 w-4" aria-hidden="true" />
                  {checkoutBusy
                    ? 'Opening Razorpay…'
                    : !billing?.razorpayConfigured
                      ? 'Add Razorpay test keys in .env'
                      : `Upgrade to Pro (${billing.proPriceDisplay})`}
                </Button>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--success-subtle)] border border-[var(--success-border)] px-3 py-1.5 text-[13px] font-medium text-[var(--success-text)]">
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  Pro tier active
                </span>
              )}
            </div>
          </div>
        </div>
      </dialog>
    </BillingContext.Provider>
  );
}

export function useOptionalBilling(): BillingContextValue | null {
  return useContext(BillingContext);
}

export function useBilling(): BillingContextValue {
  const ctx = useContext(BillingContext);
  if (!ctx) {
    throw new Error('useBilling must be used inside BillingProvider');
  }
  return ctx;
}
