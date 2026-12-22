import { SignInButton, SignUpButton } from '@clerk/react';
import { FREE_TIER_ANALYSIS_LIMIT, PRO_TIER_ANALYSIS_LIMIT } from '@retake/contracts';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Clock,
  Crown,
  FileText,
  Film,
  Lock,
  Mail,
  MessageSquare,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

function ScrollReveal({
  children,
  className = '',
  delayMs = 0,
  variant = 'fade-up',
}: {
  children: ReactNode;
  className?: string;
  delayMs?: number;
  variant?: 'fade-up' | 'slide-left' | 'slide-right' | 'zoom-in' | 'blur-rise';
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { threshold: 0.12, rootMargin: '0px 0px -40px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      data-reveal={variant}
      style={delayMs ? { transitionDelay: `${delayMs}ms` } : undefined}
      className={`scroll-reveal ${visible ? 'is-visible' : ''} ${className}`}
    >
      {children}
    </div>
  );
}
import { Link } from 'react-router-dom';
import { BorderGlow } from '@/components/ui/BorderGlow';
import { ChromaCard, ChromaGrid } from '@/components/ui/ChromaGrid';
import { MagicBentoCard } from '@/components/ui/MagicBento';
import { PixelCard } from '@/components/ui/PixelCard';
import { Plasma } from '@/components/ui/Plasma';
import { ReflectiveCard } from '@/components/ui/ReflectiveCard';
import { LandingNavBar } from '@/components/ui/RetakeBrand';
import { useAuth } from '@/features/auth/AuthContext';
import { useOptionalBilling } from '@/features/billing/BillingContext';
import { useDocumentDarkMode } from '@/lib/use-dark-mode';

interface PreviewFinding {
  id: string;
  label: string;
  rule: string;
  verdict: 'satisfied' | 'failed' | 'uncertain';
  timeLabel: string;
  positionPct: number;
  sceneCaption: string;
  overlayBadge: string;
  sources: Array<{ name: string; quote: string }>;
  creatorNote: string | null;
}

const PREVIEW_FINDINGS: PreviewFinding[] = [
  {
    id: 'f_bottle',
    label: 'Show Minto bottle early',
    rule: 'Bottle must appear within the first 3 seconds.',
    verdict: 'satisfied',
    timeLabel: '00:01.200',
    positionPct: 4,
    sceneCaption: 'Creator holds the frosted Minto bottle centered on kitchen counter.',
    overlayBadge: 'Visual match · 00:01.200 to 00:03.200',
    sources: [{ name: 'gemini_visual', quote: 'Minto bottle visible prominently at 1.2s' }],
    creatorNote: null,
  },
  {
    id: 'f_spoken',
    label: 'Spoken promo code SAVE20',
    rule: 'Say discount code "SAVE20" aloud clearly in voiceover.',
    verdict: 'failed',
    timeLabel: '00:14.500',
    positionPct: 48,
    sceneCaption: 'Voiceover says "SAVE10" while on-screen banner shows "SAVE20".',
    overlayBadge: 'Speech mismatch · Whisper + Gemini audio',
    sources: [
      { name: 'whisper', quote: '"Use code SAVE10 at checkout." (00:14.500)' },
      { name: 'gemini_audio', quote: 'Spoken promo code: "SAVE10"' },
      { name: 'gemini_ocr', quote: 'On-screen text matches "SAVE20"' },
    ],
    creatorNote: 'Please say SAVE20 instead of SAVE10. Keep the existing on-screen overlay.',
  },
  {
    id: 'f_overlay',
    label: 'On-screen code SAVE20',
    rule: 'Display promo code "SAVE20" visibly as an overlay.',
    verdict: 'satisfied',
    timeLabel: '00:14.000',
    positionPct: 47,
    sceneCaption: 'High-contrast promo badge "SAVE20" stays legible for 3.2 seconds.',
    overlayBadge: 'OCR verified · "SAVE20"',
    sources: [{ name: 'gemini_ocr', quote: 'Promo overlay reads SAVE20 (00:14.000 to 00:17.200)' }],
    creatorNote: null,
  },
  {
    id: 'f_cta',
    label: 'Closing CTA "Shop today"',
    rule: 'End the cut with spoken or visible "Shop today" call to action.',
    verdict: 'uncertain',
    timeLabel: 'Whole video',
    positionPct: 92,
    sceneCaption: 'Outro music plays for final 3 seconds; no spoken closing line detected.',
    overlayBadge: 'Reviewer confirmation needed',
    sources: [{ name: 'whisper', quote: 'No speech detected over outro music track (00:26 to 00:30)' }],
    creatorNote: 'Please end the final shot with "Shop today".',
  },
];

const WORKFLOW_STEPS = [
  {
    step: '01',
    icon: FileText,
    title: 'Capture & anchor the brief',
    summary:
      'Upload searchable PDF, DOCX, or TXT briefs (up to 10 MB / 50 pages / 60,000 chars) or paste deliverables directly.',
    detail: 'Original text stays intact alongside paragraph locators before extraction starts.',
  },
  {
    step: '02',
    icon: CheckCircle2,
    title: 'Confirm the testable checklist',
    summary:
      'Turn prose into individual spoken, on-screen, visual, duration, or off-video checks with mandatory vs recommended priorities.',
    detail: 'Edit, split, reorder, surface brief conflicts, and freeze an immutable revision.',
  },
  {
    step: '03',
    icon: Film,
    title: 'Inspect video & speech together',
    summary:
      'Run video understanding alongside FFprobe media checks, FFmpeg audio normalization, and Whisper speech transcription.',
    detail: 'Partial failures preserve completed branches so you retry only what failed.',
  },
  {
    step: '04',
    icon: Mail,
    title: 'Review timeline & send cleanly',
    summary:
      'Jump directly to integer-millisecond evidence, capture paused reviewer notes with N, override verdicts, and preview the email.',
    detail: 'Internal notes stay excluded from creator prompts, drafts, and send-only Gmail payloads.',
  },
] as const;

const GUARANTEES = [
  {
    icon: ShieldCheck,
    title: 'Evidence-bound verdicts only',
    description:
      'Assessments reference verified server-issued evidence records. Unseen moments stay flagged as Uncertain instead of being fabricated.',
  },
  {
    icon: Lock,
    title: 'Private notes never leak',
    description:
      'Manual notes default to internal visibility. Private comments are stripped from email generation prompts, creator drafts, and MIME messages.',
  },
  {
    icon: Clock,
    title: 'Failed runs never burn quota',
    description:
      'Runs reserve capacity atomically, settle on completion, and release automatically on failure or cancellation. Notes and drafts always stay open.',
  },
  {
    icon: Mail,
    title: 'Human approval before sending',
    description:
      'Draft creation never emails automatically. Connecting Gmail requests send-only OAuth scope and claims each approved revision once.',
  },
] as const;

function verdictStyle(verdict: PreviewFinding['verdict']) {
  if (verdict === 'satisfied') {
    return {
      label: 'Passed',
      pill: 'bg-[var(--success-subtle)] text-[var(--success-text)] border-[var(--success-border)]',
      dot: 'bg-[var(--success-text)]',
    };
  }
  if (verdict === 'failed') {
    return {
      label: 'Needs changes',
      pill: 'bg-[var(--danger-subtle)] text-[var(--danger-text)] border-[var(--danger-border)]',
      dot: 'bg-[var(--danger-text)]',
    };
  }
  return {
    label: 'To verify',
    pill: 'bg-[var(--warning-subtle)] text-[var(--warning-text)] border-[var(--warning-border)]',
    dot: 'bg-[var(--warning-text)]',
  };
}

export function LandingPage() {
  const auth = useAuth();
  const billing = useOptionalBilling();
  const isDark = useDocumentDarkMode();
  const [selectedId, setSelectedId] = useState<string>('f_spoken');
  const [previewTab, setPreviewTab] = useState<'findings' | 'email'>('findings');
  const [isSimulating, setIsSimulating] = useState<boolean>(true);

  useEffect(() => {
    if (!isSimulating || previewTab !== 'findings') return undefined;
    const timer = window.setInterval(() => {
      setSelectedId((current) => {
        const idx = PREVIEW_FINDINGS.findIndex((item) => item.id === current);
        const next = PREVIEW_FINDINGS[(idx + 1) % PREVIEW_FINDINGS.length];
        return next ? next.id : PREVIEW_FINDINGS[0]!.id;
      });
    }, 3200);
    return () => window.clearInterval(timer);
  }, [isSimulating, previewTab]);

  const selectedFinding =
    PREVIEW_FINDINGS.find((item) => item.id === selectedId) ?? PREVIEW_FINDINGS[1]!;
  const isAuthenticated = auth.status === 'authenticated';
  const isFree =
    (billing?.status?.planTier ?? auth.session?.workspace.planTier ?? 'free') === 'free';
  const proPriceDisplay = billing?.status?.proPriceDisplay ?? '$49/mo';
  const freeLimit = FREE_TIER_ANALYSIS_LIMIT;
  const proLimit =
    billing?.status?.analysisLimit && !isFree ? billing.status.analysisLimit : PRO_TIER_ANALYSIS_LIMIT;
  const focusRing =
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:ring-offset-2';
  const primaryTone = isDark
    ? 'bg-white text-[#0b0d11] hover:bg-white/90'
    : 'bg-[#111318] text-white hover:bg-[#111318]/90';
  const heroPrimaryBtnClass = `w-full sm:w-auto inline-flex h-12 sm:h-[52px] items-center justify-center gap-2 rounded-2xl sm:rounded-xl px-6 sm:px-7 text-[15px] font-semibold transition-all duration-200 ${
    isDark
      ? 'shadow-[0_0_28px_rgba(255,255,255,0.18)] hover:shadow-[0_0_36px_rgba(255,255,255,0.28)]'
      : 'shadow-[0_8px_24px_rgba(17,19,24,0.18)] hover:shadow-[0_12px_28px_rgba(17,19,24,0.24)]'
  } hover:-translate-y-0.5 ${primaryTone} ${focusRing}`;
  const heroSecondaryBtnClass = `w-full sm:w-auto inline-flex h-12 sm:h-[52px] items-center justify-center gap-2 rounded-2xl sm:rounded-xl border px-6 text-[15px] font-medium backdrop-blur-md transition-all duration-200 hover:-translate-y-0.5 disabled:opacity-60 ${
    isDark
      ? 'border-white/20 bg-white/[0.08] text-white hover:bg-white/[0.14]'
      : 'border-line-subtle bg-white/80 text-[#111318] hover:bg-white'
  } ${focusRing}`;
  const pageBg = isDark ? 'bg-[#08090c] text-white' : 'bg-[#f4f5f7] text-[#111318]';
  const sectionBorder = isDark ? 'border-white/[0.08]' : 'border-black/[0.08]';
  const eyebrowClass = `text-[11.5px] font-medium uppercase tracking-[0.14em] ${
    isDark ? 'text-white/50' : 'text-[#5c6470]'
  }`;
  const mutedCopy = isDark ? 'text-white/65' : 'text-[#434a54]';
  const subtleCopy = isDark ? 'text-white/45' : 'text-[#5c6470]';
  const glassCard = isDark
    ? 'rounded-2xl border border-white/[0.10] bg-white/[0.03] backdrop-blur-md shadow-[0_12px_40px_rgba(0,0,0,0.35)]'
    : 'rounded-2xl border border-black/[0.09] bg-white/85 backdrop-blur-md shadow-[var(--shadow-card)]';
  const glassInner = isDark
    ? 'rounded-xl border border-white/[0.08] bg-white/[0.03]'
    : 'rounded-xl border border-black/[0.07] bg-black/[0.025]';
  const iconBadgeClass = isDark
    ? 'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/[0.12] bg-white/[0.06] text-white'
    : 'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-black/[0.08] bg-black/[0.04] text-[#111318]';

  return (
    <div className={`w-full ${pageBg}`}>
      {/* SECTION 1: Full-Viewport Hero — Plasma Background Only Here, No App Navbar */}
      <section
        id="landing-hero"
        className={`relative min-h-[100svh] w-full overflow-hidden flex flex-col justify-between ${
          isDark ? 'bg-[#08090c] text-white' : 'bg-[#f4f5f7] text-[#111318]'
        }`}
      >
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0">
          <Plasma
            color={isDark ? '#c2c0d2' : '#4a5268'}
            speed={0.9}
            direction="forward"
            scale={1.85}
            twist={0.8}
            wave={1.45}
            softness={0.55}
            shine={1.15}
            brightness={isDark ? 1.08 : 0.9}
            grain={0.04}
            quality={0.75}
            mouseInteractive
            fade={0}
            opacity={isDark ? 1 : 0.55}
            lightMode={!isDark}
          />
          <div
            className={`absolute inset-x-0 bottom-0 h-20 ${
              isDark
                ? 'bg-gradient-to-t from-[#08090c] via-[#08090c]/40 to-transparent'
                : 'bg-gradient-to-t from-[#f4f5f7] via-[#f4f5f7]/40 to-transparent'
            }`}
          />
        </div>

        {/* Quiet Floating Hero Top Bar (exact same layout as scrolled landing bar; full app header stays hidden until scroll) */}
        <div className="relative z-10">
          <LandingNavBar
            isDark={isDark}
            isAuthenticated={isAuthenticated}
            clerkEnabled={auth.clerkEnabled}
          />
        </div>

        {/* Bottom-Left Editorial Hero Block (mirrors clean asymmetric React Bits layout) */}
        <div className="relative z-10 w-full px-5 sm:px-7 lg:px-10 pb-9 sm:pb-16 lg:pb-20 pt-24">
          <div className="max-w-[820px] space-y-7 text-left">
            <div className={`space-y-4 ${isDark ? 'drop-shadow-[0_2px_18px_rgba(0,0,0,0.45)]' : ''}`}>
              <h1
                className={`text-[42px] sm:text-[64px] lg:text-[76px] font-semibold tracking-[-0.035em] leading-[1.03] ${
                  isDark ? 'text-white' : 'text-[#111318]'
                }`}
              >
                Spot every brief miss{' '}
                <br className="hidden sm:inline" />
                before a cut goes live.
              </h1>
              <p
                className={`text-[15.5px] sm:text-[18px] leading-[1.55] max-w-[38ch] sm:max-w-[58ch] ${
                  isDark ? 'text-white/75' : 'text-[#434a54]'
                }`}
              >
                Retake cross-checks video frames, spoken codes, and overlays against
                <br className="hidden sm:inline" />{' '}
                your brief, turning misses into ready-to-send revision emails.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-3.5 pt-1">
              {isAuthenticated ? (
                <>
                  <Link to="/" className={heroPrimaryBtnClass}>
                    <span>Open workspace</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Link>
                  {billing ? (
                    <button
                      type="button"
                      disabled={billing.isLaunchingSample}
                      onClick={() => void billing.launchSample()}
                      className={heroSecondaryBtnClass}
                    >
                      <Sparkles className="h-4 w-4" aria-hidden="true" />
                      <span>
                        {billing.isLaunchingSample ? 'Opening sample…' : 'Try free sample'}
                      </span>
                    </button>
                  ) : null}
                </>
              ) : auth.clerkEnabled ? (
                <>
                  <div className="w-full sm:w-auto">
                    <SignUpButton mode="modal">
                      <button type="button" className={heroPrimaryBtnClass}>
                        <span>Review a cut free</span>
                        <ArrowRight className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </SignUpButton>
                  </div>
                </>
              ) : (
                <>
                  <Link to="/" className={heroPrimaryBtnClass}>
                    <span>Review a cut free</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Link>
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 2: Interactive Canonical Minto Review Workbench */}
      <section
        id="interactive-preview"
        className={`relative w-full ${pageBg} py-16 sm:py-24 scroll-mt-20 overflow-hidden`}
      >
        {isDark ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 h-[380px] w-[900px] rounded-full bg-[radial-gradient(ellipse_at_center,rgba(194,192,210,0.08)_0%,rgba(8,9,12,0)_70%)] blur-2xl"
          />
        ) : null}
        <ScrollReveal variant="blur-rise" className="relative z-10 w-full px-5 sm:px-7 lg:px-10 space-y-8">
          <div className="max-w-3xl mx-auto text-center space-y-2">
            <p className={eyebrowClass}>Interactive sample preview</p>
            <h2 className="text-[30px] sm:text-[42px] lg:text-[48px] font-semibold tracking-[-0.03em] leading-[1.1]">
              Click any requirement to inspect evidence and the creator draft
            </h2>
          </div>

          <div className="max-w-6xl mx-auto mt-6 sm:mt-8">
            <BorderGlow
              edgeSensitivity={30}
              glowColor="220 20 88"
              backgroundColor="#0c0e13"
              borderRadius={20}
              glowRadius={40}
              glowIntensity={0.9}
              coneSpread={25}
              animated={false}
              colors={['#c084fc', '#f472b6', '#38bdf8']}
              fillOpacity={0.3}
            >
              <div className="rounded-[20px] overflow-hidden">
            <div
              className={`flex flex-wrap items-center justify-between gap-2 border-b ${sectionBorder} ${
                isDark ? 'bg-white/[0.02]' : 'bg-black/[0.02]'
              } px-4 sm:px-5 py-3`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="text-[13px] font-semibold truncate">
                  Minto Beverage Launch (Sample)
                </span>
                <span
                  className={`rounded-md border px-2 py-0.5 text-[11px] font-medium tabular-nums ${
                    isDark
                      ? 'border-white/[0.10] bg-white/[0.05] text-white/70'
                      : 'border-black/[0.08] bg-white text-[#434a54]'
                  }`}
                >
                  Cut v1 · 00:30.000
                </span>
              </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setPreviewTab('findings');
                      setIsSimulating((playing) => !playing);
                    }}
                    className={`rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                      isSimulating && previewTab === 'findings'
                        ? 'border-white/25 bg-white/10 text-white'
                        : 'border-white/10 bg-white/[0.03] text-white/65 hover:text-white'
                    }`}
                  >
                    {isSimulating && previewTab === 'findings' ? 'Pause demo' : 'Play demo'}
                  </button>
                  <div
                    className={`inline-flex rounded-xl border p-0.5 text-[12px] ${
                      isDark
                        ? 'border-white/[0.10] bg-white/[0.04]'
                        : 'border-black/[0.08] bg-black/[0.04]'
                    }`}
                  >
                <button
                  type="button"
                  onClick={() => setPreviewTab('findings')}
                  aria-pressed={previewTab === 'findings'}
                  className={`rounded-[9px] px-3 py-1 font-medium transition-all ${
                    previewTab === 'findings'
                      ? isDark
                        ? 'bg-white text-[#0b0d11] shadow-sm'
                        : 'bg-[#111318] text-white shadow-sm'
                      : `${mutedCopy} ${isDark ? 'hover:text-white' : 'hover:text-[#111318]'}`
                  }`}
                >
                  Review findings
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewTab('email')}
                  aria-pressed={previewTab === 'email'}
                  className={`rounded-[9px] px-3 py-1 font-medium transition-all ${
                    previewTab === 'email'
                      ? isDark
                        ? 'bg-white text-[#0b0d11] shadow-sm'
                        : 'bg-[#111318] text-white shadow-sm'
                      : `${mutedCopy} ${isDark ? 'hover:text-white' : 'hover:text-[#111318]'}`
                  }`}
                >
                  Creator draft preview
                </button>
              </div>
                </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 lg:min-h-[480px]">
              {/* Simulated Video Well & Interactive Timeline */}
              <div
                className={`lg:col-span-6 p-4 sm:p-5 space-y-3.5 border-b lg:border-b-0 lg:border-r ${sectionBorder}`}
              >
                <div className="relative aspect-video rounded-xl bg-[#050608] text-white p-4 sm:p-5 flex flex-col justify-between border border-white/[0.10] overflow-hidden">
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_70%_20%,rgba(194,192,210,0.09)_0%,rgba(5,6,8,0)_65%)]"
                  />
                  <div className="relative z-10 flex items-center justify-between gap-2 text-[11px]">
                    <span className="inline-flex items-center gap-1.5 rounded-md bg-white/[0.10] border border-white/[0.10] px-2 py-0.5 font-mono tabular-nums text-white/90">
                      {selectedFinding.timeLabel}
                    </span>
                    <span
                      className={`rounded-md border px-2 py-0.5 font-medium ${
                        selectedFinding.verdict === 'failed'
                          ? 'border-red-400/35 bg-red-500/15 text-red-200'
                          : selectedFinding.verdict === 'uncertain'
                            ? 'border-amber-400/35 bg-amber-500/15 text-amber-100'
                            : 'border-emerald-400/35 bg-emerald-500/15 text-emerald-100'
                      }`}
                    >
                      {selectedFinding.overlayBadge}
                    </span>
                  </div>

                  <div className="relative z-10 space-y-1.5 py-2">
                    <p className="text-[11px] uppercase tracking-wider text-white/55 font-medium">
                      Observed moment
                    </p>
                    <p className="text-[15px] leading-snug text-white font-medium">
                      {selectedFinding.sceneCaption}
                    </p>
                  </div>

                  <div className="relative z-10 flex items-center justify-between text-[11px] text-white/60 border-t border-white/10 pt-2">
                    <span>Click timeline dots or checklist rows to seek</span>
                    <span className="font-mono tabular-nums">1080×1920</span>
                  </div>
                </div>

                {/* Timeline Scrubber */}
                <div className="space-y-2">
                  <div
                    className={`relative h-8 rounded-xl border px-2.5 flex items-center ${
                      isDark
                        ? 'bg-white/[0.03] border-white/[0.08]'
                        : 'bg-black/[0.03] border-black/[0.07]'
                    }`}
                  >
                    <div
                      className={`w-full h-1.5 rounded-full relative ${
                        isDark ? 'bg-white/[0.10]' : 'bg-black/[0.10]'
                      }`}
                    >
                      <div
                        className={`absolute top-0 left-0 h-full rounded-full transition-all duration-200 ${
                          isDark ? 'bg-white/85' : 'bg-[#111318]'
                        }`}
                        style={{ width: `${selectedFinding.positionPct}%` }}
                      />
                      {PREVIEW_FINDINGS.map((item) => {
                        const style = verdictStyle(item.verdict);
                        const isActive = item.id === selectedFinding.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              setIsSimulating(false);
                              setSelectedId(item.id);
                              setPreviewTab('findings');
                            }}
                            aria-label={`Jump to ${item.label} at ${item.timeLabel}`}
                            title={`${item.timeLabel} · ${item.label}`}
                            className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-3.5 w-3.5 rounded-full border-2 transition-transform ${
                              isDark ? 'border-[#08090c]' : 'border-white'
                            } ${style.dot} ${
                              isActive
                                ? isDark
                                  ? 'scale-125 ring-2 ring-white/80'
                                  : 'scale-125 ring-2 ring-[#111318]'
                                : 'hover:scale-110'
                            }`}
                            style={{ left: `${item.positionPct}%` }}
                          />
                        );
                      })}
                    </div>
                  </div>
                  <div
                    className={`flex items-center justify-between text-[11px] font-mono tabular-nums px-0.5 ${subtleCopy}`}
                  >
                    <span>00:00.000</span>
                    <span>00:14.500 (Speech vs Overlay)</span>
                    <span>00:30.000</span>
                  </div>
                </div>
              </div>

              {/* Right Interactive Evidence / Email Panel */}
              <div className="lg:col-span-6 p-4 sm:p-5 flex flex-col justify-between gap-3.5">
                {previewTab === 'findings' ? (
                  <>
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between text-[12px]">
                        <span className="font-semibold">Checklist results (sample)</span>
                        <span className={`tabular-nums ${mutedCopy}`}>
                          3 passed · 1 failed · 1 verify
                        </span>
                      </div>

                      <div className="space-y-1.5">
                        {PREVIEW_FINDINGS.map((item) => {
                          const style = verdictStyle(item.verdict);
                          const isActive = item.id === selectedFinding.id;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => {
                                setIsSimulating(false);
                                setSelectedId(item.id);
                              }}
                              className={`w-full text-left rounded-xl border px-3.5 py-2.5 transition-all ${
                                isActive
                                  ? isDark
                                    ? 'border-white/30 bg-white/[0.08]'
                                    : 'border-black/25 bg-black/[0.05]'
                                  : isDark
                                    ? 'border-white/[0.08] bg-white/[0.02] hover:bg-white/[0.05] hover:border-white/[0.14]'
                                    : 'border-black/[0.07] bg-white/70 hover:bg-white'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[13.5px] font-medium truncate">
                                  {item.label}
                                </span>
                                <span
                                  className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-medium ${style.pill}`}
                                >
                                  {style.label}
                                </span>
                              </div>
                              <p className={`mt-0.5 text-[12px] line-clamp-1 ${mutedCopy}`}>
                                {item.timeLabel} · {item.rule}
                              </p>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className={`${glassInner} p-3.5 space-y-1.5 min-h-[126px]`}>
                      <p className={`text-[11px] font-semibold uppercase tracking-wide ${mutedCopy}`}>
                        Indexed evidence · {selectedFinding.timeLabel}
                      </p>
                      {selectedFinding.sources.map((src) => (
                        <p key={src.name} className="text-[12.5px] leading-snug">
                          <span
                            className={`font-mono text-[11px] mr-1.5 ${
                              isDark ? 'text-white/75' : 'text-[#434a54]'
                            }`}
                          >
                            [{src.name}]
                          </span>
                          {src.quote}
                        </p>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="space-y-3.5">
                    <div className={`${glassInner} p-4 space-y-2.5 text-[13px]`}>
                      <div
                        className={`flex flex-wrap items-center justify-between gap-2 border-b ${sectionBorder} pb-2.5`}
                      >
                        <span className="font-semibold">
                          Subject: Minto campaign | Three edits for the next cut
                        </span>
                        <span className="rounded bg-[var(--success-subtle)] text-[var(--success-text)] border border-[var(--success-border)] px-2 py-0.5 text-[11px] font-medium">
                          Approval required
                        </span>
                      </div>
                      <p className={`leading-relaxed ${mutedCopy}`}>
                        Hi Alex, thanks for sending the first cut. Could you make these updates?
                      </p>
                      <ul className="space-y-1.5 font-mono text-[12px]">
                        <li>00:08.200  Hold the bottle label in focus a little longer.</li>
                        <li>00:14.500  Please say SAVE20 instead of SAVE10. Overlay is already correct.</li>
                        <li>Closing    End with &ldquo;Shop today&rdquo;.</li>
                      </ul>
                    </div>

                    <div className="rounded-xl border border-[var(--warning-border)] bg-[var(--warning-subtle)] p-3.5 text-[12.5px] space-y-1">
                      <div className="flex items-center gap-1.5 font-semibold text-[var(--warning-text)]">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        1 internal note excluded automatically
                      </div>
                      <p className={mutedCopy}>
                        &ldquo;Discuss revised budget with finance.&rdquo; stays in your private workspace and never enters the creator prompt or email body.
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </div>
            </div>
            </BorderGlow>
          </div>
        </ScrollReveal>
      </section>

      {/* SECTION 3: Three Core Review Questions */}
      <section
        id="why-retake"
        className={`w-full ${
          isDark ? 'bg-[#08090c]' : 'bg-[#f4f5f7]'
        } py-16 sm:py-20 scroll-mt-20`}
      >
        <ScrollReveal variant="slide-left" className="w-full px-5 sm:px-7 lg:px-10 space-y-10">
          <div className="max-w-2xl mx-auto text-center space-y-2">
            <p className={eyebrowClass}>Why teams use Retake</p>
            <h2 className="text-[30px] sm:text-[42px] lg:text-[46px] font-semibold tracking-[-0.03em] leading-[1.1]">
              Three questions every creative review answers cleanly
            </h2>
          </div>

          <div className="max-w-5xl mx-auto grid grid-cols-1 md:grid-cols-3 gap-5">
            <MagicBentoCard radius={20} spotlightRadius={300} clickEffect contentClassName="p-6 space-y-2.5">
              <h3 className="text-[16px] font-semibold">1. What was promised?</h3>
              <p className={`text-[14px] leading-relaxed ${mutedCopy}`}>
                Extract every brief rule in document order with exact promo codes, boundaries like &ldquo;under 45 seconds&rdquo;, source paragraph quotes, and flagged contradictions before review starts.
              </p>
            </MagicBentoCard>

            <MagicBentoCard radius={20} spotlightRadius={300} clickEffect contentClassName="p-6 space-y-2.5">
              <h3 className="text-[16px] font-semibold">2. Where does the cut miss it?</h3>
              <p className={`text-[14px] leading-relaxed ${mutedCopy}`}>
                Inspect visuals, readable text overlays, and independent Whisper speech transcripts on one timeline so spoken mismatches like saying{' '}
                <span className={`font-mono ${isDark ? 'text-white' : 'text-[#111318]'}`}>
                  SAVE10
                </span>{' '}
                over{' '}
                <span className={`font-mono ${isDark ? 'text-white' : 'text-[#111318]'}`}>
                  SAVE20
                </span>{' '}
                stand out immediately.
              </p>
            </MagicBentoCard>

            <MagicBentoCard radius={20} spotlightRadius={300} clickEffect contentClassName="p-6 space-y-2.5">
              <h3 className="text-[16px] font-semibold">3. What should change?</h3>
              <p className={`text-[14px] leading-relaxed ${mutedCopy}`}>
                Override any verdict with your rationale, separate internal agency notes from creator feedback, and approve a single clean email draft ready for Gmail send-only delivery or copy.
              </p>
            </MagicBentoCard>
          </div>
        </ScrollReveal>
      </section>

      {/* SECTION 4: 4-Step End-to-End Workflow */}
      <section
        id="workflow"
        className={`relative w-full ${pageBg} py-16 sm:py-24 scroll-mt-20 overflow-hidden`}
      >
        {isDark ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-1/4 -translate-y-1/2 h-[360px] w-[720px] rounded-full bg-[radial-gradient(ellipse_at_center,rgba(194,192,210,0.06)_0%,rgba(8,9,12,0)_70%)] blur-2xl"
          />
        ) : null}
        <ScrollReveal variant="blur-rise" className="relative z-10 w-full px-5 sm:px-7 lg:px-10 space-y-8">
          <div className="max-w-2xl mx-auto text-center space-y-2">
            <p className={eyebrowClass}>Workspace workflow</p>
            <h2 className="text-[30px] sm:text-[42px] lg:text-[46px] font-semibold tracking-[-0.03em] leading-[1.1]">
              From campaign brief to approved creator email
            </h2>
          </div>

          <div className="max-w-6xl mx-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {WORKFLOW_STEPS.map((item) => {
              const Icon = item.icon;
              return (
                <ReflectiveCard
                  key={item.step}
                  radius={20}
                  tiltStrength={9}
                  contentClassName="p-5 sm:p-6 justify-between gap-4"
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <span className={iconBadgeClass}>
                        <Icon className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <span className={`text-[12px] font-mono font-semibold tabular-nums ${subtleCopy}`}>
                        {item.step}
                      </span>
                    </div>
                    <h3 className="text-[15.5px] font-semibold">{item.title}</h3>
                    <p className={`text-[13.5px] leading-relaxed ${mutedCopy}`}>{item.summary}</p>
                  </div>
                  <p className={`border-t ${sectionBorder} pt-3 text-[12px] leading-relaxed ${subtleCopy}`}>
                    {item.detail}
                  </p>
                </ReflectiveCard>
              );
            })}
          </div>
        </ScrollReveal>
      </section>

      {/* SECTION 5: Control & Reliability Guarantees */}
      <section
        id="guarantees"
        className={`w-full ${pageBg} py-16 sm:py-20 scroll-mt-20`}
      >
        <ScrollReveal variant="slide-right" className="w-full px-5 sm:px-7 lg:px-10 space-y-10">
          <div className="max-w-2xl mx-auto text-center space-y-2">
            <p className={eyebrowClass}>Control &amp; reliability</p>
            <h2 className="text-[30px] sm:text-[42px] lg:text-[46px] font-semibold tracking-[-0.03em] leading-[1.1]">
              Built so AI speeds up review without taking control
            </h2>
          </div>

          <div className="max-w-4xl mx-auto">
            <ChromaGrid columns={2} gap={16} radius={280} softness={0.65} glow={0.55} borderGlow={1} cardRadius={18}>
              {GUARANTEES.map((item, idx) => {
                const Icon = item.icon;
                const accents = ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24'];
                return (
                  <ChromaCard key={item.title} accent={accents[idx % accents.length] ?? '#cbd5e1'}>
                    <div className="p-5 sm:p-6 flex items-start gap-3.5">
                      <span className={iconBadgeClass}>
                        <Icon className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <div className="space-y-1 min-w-0">
                        <h3 className="text-[15.5px] font-semibold">{item.title}</h3>
                        <p className={`text-[13.5px] leading-relaxed ${mutedCopy}`}>{item.description}</p>
                      </div>
                    </div>
                  </ChromaCard>
                );
              })}
            </ChromaGrid>
          </div>
        </ScrollReveal>
      </section>

      {/* SECTION 6: Transparent Pricing & Plans */}
      <section
        id="pricing"
        className={`relative w-full ${pageBg} py-16 sm:py-24 scroll-mt-20 overflow-hidden`}
      >
        {isDark ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 right-1/4 h-[380px] w-[720px] rounded-full bg-[radial-gradient(ellipse_at_center,rgba(194,192,210,0.07)_0%,rgba(8,9,12,0)_70%)] blur-2xl"
          />
        ) : null}
        <ScrollReveal variant="fade-up" className="relative z-10 w-full px-5 sm:px-7 lg:px-10 space-y-10">
          <div className="max-w-2xl mx-auto text-center space-y-2">
            <p className={eyebrowClass}>Workspace plans</p>
            <h2 className="text-[30px] sm:text-[42px] lg:text-[46px] font-semibold tracking-[-0.03em] leading-[1.1]">
              Start free, upgrade with Razorpay when volume grows
            </h2>
          </div>

          <div className="max-w-3xl mx-auto grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Free Tier */}
            <PixelCard
              colors={['#f8fafc', '#f1f5f9', '#cbd5e1']}
              glowColor="#cbd5e1"
              shape="square"
              origin="center"
              gap={5}
              pixelSize={2}
              speed={35}
              revealDuration={600}
              spotlight={0.5}
              glow={0.5}
              opacity={0.35}
              fade={0.7}
              trigger="hover"
              radius={20}
              clickPulse
              intro
              introDelay={0}
              theme={isDark ? 'dark' : 'light'}
              className="min-h-[430px] p-7 sm:p-9 justify-between gap-8"
            >
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[19px] font-semibold">Free</h3>
                  <span
                    className={`rounded-lg border px-2.5 py-0.5 text-[12px] font-semibold ${
                      isDark
                        ? 'border-white/[0.12] bg-white/[0.06] text-white'
                        : 'border-black/[0.08] bg-black/[0.04] text-[#111318]'
                    }`}
                  >
                    $0
                  </span>
                </div>
                <p className={`text-[14px] ${mutedCopy}`}>
                  Every new Clerk workspace starts on Free to test briefs, cuts, notes, and email drafts immediately.
                </p>
                <ul className="space-y-2.5 text-[13.5px] pt-1">
                  <li className="flex items-center gap-2.5">
                    <CheckCircle2
                      className={`h-4 w-4 shrink-0 ${isDark ? 'text-white/75' : 'text-[#434a54]'}`}
                      aria-hidden="true"
                    />
                    <span>{freeLimit} completed real video analyses per workspace</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    <CheckCircle2
                      className={`h-4 w-4 shrink-0 ${isDark ? 'text-white/75' : 'text-[#434a54]'}`}
                      aria-hidden="true"
                    />
                    <span>1 interactive Minto sample campaign outside quota</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    <CheckCircle2
                      className={`h-4 w-4 shrink-0 ${isDark ? 'text-white/75' : 'text-[#434a54]'}`}
                      aria-hidden="true"
                    />
                    <span>Saved findings, notes, and email drafts stay readable after limit</span>
                  </li>
                </ul>
              </div>

              <div>
                {isAuthenticated ? (
                  <Link to="/" className={heroSecondaryBtnClass}>
                    Go to workspace
                  </Link>
                ) : auth.clerkEnabled ? (
                  <div className="w-full sm:w-auto">
                    <SignUpButton mode="modal">
                      <button type="button" className={heroSecondaryBtnClass}>
                        Start free workspace
                      </button>
                    </SignUpButton>
                  </div>
                ) : (
                  <Link to="/" className={heroSecondaryBtnClass}>
                    Open workspace
                  </Link>
                )}
              </div>
            </PixelCard>

            {/* Pro Tier */}
            <PixelCard
              colors={['#f8fafc', '#f1f5f9', '#cbd5e1']}
              glowColor="#cbd5e1"
              shape="square"
              origin="center"
              gap={5}
              pixelSize={2}
              speed={35}
              revealDuration={600}
              spotlight={0.5}
              glow={0.5}
              opacity={0.35}
              fade={0.7}
              trigger="hover"
              radius={20}
              clickPulse
              intro
              introDelay={120}
              theme={isDark ? 'dark' : 'light'}
              className="min-h-[430px] p-7 sm:p-9 justify-between gap-8"
            >
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Crown className="h-4 w-4" aria-hidden="true" />
                    <h3 className="text-[19px] font-semibold">Pro</h3>
                  </div>
                  <span
                    className={`rounded-lg px-2.5 py-0.5 text-[12px] font-semibold tabular-nums ${
                      isDark ? 'bg-white text-[#0b0d11]' : 'bg-[#111318] text-white'
                    }`}
                  >
                    {proPriceDisplay}
                  </span>
                </div>
                <p className={`text-[14px] ${mutedCopy}`}>
                  Instant capacity unlock via verified Razorpay test checkout and webhook reconciliation.
                </p>
                <ul className="space-y-2.5 text-[13.5px] pt-1">
                  <li className="flex items-center gap-2.5">
                    <CheckCircle2
                      className={`h-4 w-4 shrink-0 ${isDark ? 'text-white' : 'text-[#111318]'}`}
                      aria-hidden="true"
                    />
                    <span>{proLimit} total real video analyses per workspace</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    <CheckCircle2
                      className={`h-4 w-4 shrink-0 ${isDark ? 'text-white' : 'text-[#111318]'}`}
                      aria-hidden="true"
                    />
                    <span>Automatic quota release on failed or cancelled runs</span>
                  </li>
                </ul>
              </div>

              <div>
                {isAuthenticated && billing ? (
                  <button
                    type="button"
                    onClick={billing.openUpgradeModal}
                    className={heroPrimaryBtnClass}
                  >
                    <Crown className="h-4 w-4" aria-hidden="true" />
                    <span>{isFree ? `Upgrade to Pro (${proPriceDisplay})` : 'Manage Pro plan'}</span>
                  </button>
                ) : auth.clerkEnabled ? (
                  <div className="w-full sm:w-auto">
                    <SignUpButton mode="modal">
                      <button type="button" className={heroPrimaryBtnClass}>
                        Create account to upgrade
                      </button>
                    </SignUpButton>
                  </div>
                ) : (
                  <Link to="/" className={heroPrimaryBtnClass}>
                    Open workspace
                  </Link>
                )}
              </div>
            </PixelCard>
          </div>
        </ScrollReveal>
      </section>

      {/* SECTION 7: Bottom Conversion Banner & Footer */}
      <section className={`w-full ${pageBg} py-14 sm:py-16`}>
        <ScrollReveal variant="zoom-in" className="w-full px-5 sm:px-7 lg:px-10 space-y-10">
          <BorderGlow
            edgeSensitivity={30}
            glowColor="220 20 88"
            backgroundColor="#0c0e13"
            borderRadius={20}
            glowRadius={40}
            glowIntensity={0.9}
            coneSpread={25}
            animated={false}
            colors={['#c084fc', '#f472b6', '#38bdf8']}
            fillOpacity={0.35}
          >
            <div className="p-6 sm:p-8 flex flex-col md:flex-row md:items-center md:justify-between gap-6">
            <div className="space-y-2 max-w-xl">
              <div className={`inline-flex items-center gap-2 text-[12px] font-medium ${mutedCopy}`}>
                <MessageSquare className="h-4 w-4" aria-hidden="true" />
                Ready to review your next creator draft?
              </div>
              <h2 className="text-[28px] sm:text-[36px] lg:text-[40px] font-semibold tracking-[-0.03em] leading-[1.1]">
                Sign in to Retake
              </h2>
              <p className={`text-[14px] leading-relaxed ${mutedCopy}`}>
                Create your isolated agency workspace in seconds, explore the interactive Minto sample cut, or upload your first brief.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-3 shrink-0">
              {isAuthenticated ? (
                <Link to="/" className={heroPrimaryBtnClass}>
                  <span>Return to campaigns</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              ) : auth.clerkEnabled ? (
                <>
                  <div className="w-full sm:w-auto">
                    <SignUpButton mode="modal">
                      <button type="button" className={heroPrimaryBtnClass}>
                        Create free account
                      </button>
                    </SignUpButton>
                  </div>
                  <div className="w-full sm:w-auto">
                    <SignInButton mode="modal">
                      <button type="button" className={heroSecondaryBtnClass}>
                        Sign in
                      </button>
                    </SignInButton>
                  </div>
                </>
              ) : null}
            </div>
            </div>
          </BorderGlow>

          <footer
            className={`border-t ${sectionBorder} pt-6 flex flex-wrap items-center justify-between gap-3 text-[12px] ${subtleCopy}`}
          >
            <span>Retake: Creative review workspace for influencer marketing teams</span>
          </footer>
        </ScrollReveal>
      </section>
    </div>
  );
}
