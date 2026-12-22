import { SignInButton, SignUpButton, UserButton } from '@clerk/react';
import { Menu, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';

export const HERO_SECTION_LINKS = [
  { href: '#interactive-preview', label: 'Preview' },
  { href: '#workflow', label: 'Workflow' },
  { href: '#pricing', label: 'Pricing' },
] as const;

export function RetakeMark({ className = 'h-6 w-6 shrink-0' }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className={className}>
      <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.5" opacity="0.45" />
      <ellipse
        cx="12"
        cy="12"
        rx="9.5"
        ry="4.2"
        transform="rotate(-32 12 12)"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <ellipse
        cx="12"
        cy="12"
        rx="9.5"
        ry="4.2"
        transform="rotate(32 12 12)"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <circle cx="12" cy="12" r="1.6" fill="currentColor" />
    </svg>
  );
}

export function LandingNavBar({
  isDark,
  isAuthenticated,
  clerkEnabled,
  showSignInLink = false,
  trailing,
}: {
  isDark: boolean;
  isAuthenticated: boolean;
  clerkEnabled: boolean;
  showSignInLink?: boolean;
  trailing?: React.ReactNode;
}) {
  const [menuOpen, setMenuOpen] = useState(false);

  const focusRing =
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2';
  const navLinkClass = `rounded-md px-1 py-0.5 transition-colors ${
    isDark ? 'hover:text-white' : 'hover:text-[#111318]'
  } ${focusRing}`;
  const ctaClass = `inline-flex items-center justify-center rounded-xl px-4 py-2 text-[13.5px] font-semibold whitespace-nowrap transition-all shadow-sm ${
    isDark
      ? 'bg-white text-[#0b0d11] hover:bg-white/90'
      : 'bg-[#111318] text-white hover:bg-[#111318]/90'
  } ${focusRing}`;

  return (
    <div className="w-full px-5 sm:px-7 lg:px-10">
      <div className="grid grid-cols-2 md:grid-cols-3 items-center gap-4 min-h-16 sm:min-h-[72px]">
        {isAuthenticated ? (
          <Link
            to="/"
            aria-label="Retake"
            className={`justify-self-start inline-flex items-center gap-2.5 text-[16px] font-medium tracking-[-0.015em] rounded-lg px-1 py-1 ${
              isDark ? 'text-white' : 'text-[#111318]'
            } ${focusRing}`}
          >
            <RetakeMark />
            <span>Retake</span>
          </Link>
        ) : (
          <a
            href="#landing-hero"
            aria-label="Retake"
            className={`justify-self-start inline-flex items-center gap-2.5 text-[16px] font-medium tracking-[-0.015em] rounded-lg px-1 py-1 ${
              isDark ? 'text-white' : 'text-[#111318]'
            } ${focusRing}`}
          >
            <RetakeMark />
            <span>Retake</span>
          </a>
        )}

        <nav
          aria-label="Product sections"
          className={`hidden md:flex items-center justify-center gap-9 text-[14px] font-medium ${
            isDark ? 'text-white/75' : 'text-[#434a54]'
          }`}
        >
          {HERO_SECTION_LINKS.map((item) => (
            <a key={item.href} href={item.href} className={navLinkClass}>
              {item.label}
            </a>
          ))}
        </nav>

        {/* Desktop actions */}
        <div className="hidden md:flex justify-self-end items-center gap-3 shrink-0">
          {isAuthenticated ? (
            <>
              <Link to="/" className={ctaClass}>
                Open workspace
              </Link>
              {clerkEnabled ? (
                <div className="inline-flex items-center min-h-[36px]">
                  <UserButton />
                </div>
              ) : null}
            </>
          ) : clerkEnabled ? (
            <>
              {showSignInLink ? (
                <SignInButton mode="modal">
                  <button
                    type="button"
                    className={`inline-flex items-center rounded-lg px-2.5 py-1.5 text-[13.5px] font-medium transition-colors ${
                      isDark
                        ? 'text-white/75 hover:text-white'
                        : 'text-[#434a54] hover:text-[#111318]'
                    } ${focusRing}`}
                  >
                    Sign in
                  </button>
                </SignInButton>
              ) : null}
              <SignUpButton mode="modal">
                <button type="button" className={ctaClass}>
                  Get started
                </button>
              </SignUpButton>
            </>
          ) : (
            <Link to="/" className={ctaClass}>
              Get started
            </Link>
          )}
          {trailing}
        </div>

        {/* Mobile frosted hamburger toggle */}
        <div className="flex md:hidden justify-self-end items-center gap-2">
          <button
            type="button"
            aria-expanded={menuOpen}
            aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            onClick={() => setMenuOpen((open) => !open)}
            className={`inline-flex h-10 w-10 items-center justify-center rounded-xl border backdrop-blur-md transition-colors ${
              isDark
                ? 'border-white/15 bg-white/[0.10] text-white hover:bg-white/[0.16]'
                : 'border-line-subtle bg-white/80 text-[#111318] hover:bg-white'
            } ${focusRing}`}
          >
            {menuOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Mobile collapsible glass menu */}
      {menuOpen ? (
        <div
          className={`md:hidden mt-1 mb-3 rounded-2xl border p-4 backdrop-blur-xl shadow-lg space-y-3 ${
            isDark
              ? 'border-white/15 bg-[#12151c]/90 text-white'
              : 'border-line-subtle bg-white/95 text-[#111318]'
          }`}
        >
          <nav aria-label="Mobile product sections" className="flex flex-col gap-1">
            {HERO_SECTION_LINKS.map((item) => (
              <a
                key={item.href}
                href={item.href}
                onClick={() => setMenuOpen(false)}
                className={`rounded-xl px-3 py-2.5 text-[14px] font-medium transition-colors ${
                  isDark
                    ? 'text-white/85 hover:bg-white/[0.08] hover:text-white'
                    : 'text-[#434a54] hover:bg-subtle hover:text-[#111318]'
                }`}
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="pt-2 border-t border-white/10 flex flex-col gap-2">
            {isAuthenticated ? (
              <Link
                to="/"
                onClick={() => setMenuOpen(false)}
                className={`${ctaClass} w-full h-11 rounded-xl`}
              >
                Open workspace
              </Link>
            ) : clerkEnabled ? (
              <>
                <div className="w-full" onClick={() => setMenuOpen(false)}>
                  <SignUpButton mode="modal">
                    <button type="button" className={`${ctaClass} w-full h-11 rounded-xl`}>
                      Get started
                    </button>
                  </SignUpButton>
                </div>
                {showSignInLink ? (
                  <div className="w-full" onClick={() => setMenuOpen(false)}>
                    <SignInButton mode="modal">
                      <button
                        type="button"
                        className={`w-full h-10 rounded-xl border text-[13.5px] font-medium transition-colors ${
                          isDark
                            ? 'border-white/15 bg-white/[0.06] text-white/90 hover:bg-white/[0.12]'
                            : 'border-line-subtle bg-subtle text-[#111318]'
                        }`}
                      >
                        Sign in
                      </button>
                    </SignInButton>
                  </div>
                ) : null}
              </>
            ) : (
              <Link
                to="/"
                onClick={() => setMenuOpen(false)}
                className={`${ctaClass} w-full h-11 rounded-xl`}
              >
                Get started
              </Link>
            )}
            {trailing ? <div className="flex justify-end pt-1">{trailing}</div> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

