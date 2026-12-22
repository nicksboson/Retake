import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import './MagicBento.css';

export interface MagicBentoCardProps {
  children: ReactNode;
  radius?: number;
  spotlightRadius?: number;
  glowRgb?: string;
  clickEffect?: boolean;
  className?: string;
  contentClassName?: string;
}

export function MagicBentoCard({
  children,
  radius = 20,
  spotlightRadius = 320,
  glowRgb = '244, 244, 245',
  clickEffect = true,
  className = '',
  contentClassName = '',
}: MagicBentoCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const card = cardRef.current;
    if (!card) return undefined;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    const state = {
      tx: -999,
      ty: -999,
      lx: -999,
      ly: -999,
      hot: 0,
      near: 0,
      inside: false,
      waveX: 0,
      waveY: 0,
      waveT: -1,
      waveReach: 700,
    };
    let raf = 0;
    let last = 0;

    const frame = (now: number) => {
      raf = 0;
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
      last = now;
      let busy = false;

      const follow = reduce ? 1 : 1 - Math.exp(-dt / 0.05);
      state.lx += (state.tx - state.lx) * follow;
      state.ly += (state.ty - state.ly) * follow;

      const target = state.inside ? 1 : 0;
      const fade = reduce ? 1 : 1 - Math.exp(-dt / (target > state.hot ? 0.14 : 0.35));
      state.hot += (target - state.hot) * fade;
      state.near += (target - state.near) * fade;

      if (Math.abs(target - state.hot) < 0.002) {
        state.hot = target;
        state.near = target;
      } else {
        busy = true;
      }

      if (Math.abs(state.tx - state.lx) + Math.abs(state.ty - state.ly) > 0.3) {
        busy = true;
      }

      let waveRadius = 0;
      let waveAlpha = 0;
      if (state.waveT >= 0) {
        state.waveT += dt;
        const progress = Math.min(1, state.waveT / 0.9);
        waveRadius = state.waveReach * (1 - Math.pow(1 - progress, 2.2));
        waveAlpha = Math.pow(1 - progress, 1.3);
        if (progress >= 1) {
          state.waveT = -1;
          waveAlpha = 0;
        } else {
          busy = true;
        }
      }

      card.style.setProperty('--mb-x', `${state.lx.toFixed(1)}px`);
      card.style.setProperty('--mb-y', `${state.ly.toFixed(1)}px`);
      card.style.setProperty('--mb-hot', state.hot.toFixed(3));
      card.style.setProperty('--mb-near', state.near.toFixed(3));
      card.style.setProperty('--mb-wx', `${state.waveX.toFixed(1)}px`);
      card.style.setProperty('--mb-wy', `${state.waveY.toFixed(1)}px`);
      card.style.setProperty('--mb-wr', `${waveRadius.toFixed(1)}px`);
      card.style.setProperty('--mb-wa', waveAlpha.toFixed(3));

      if (busy) raf = requestAnimationFrame(frame);
      else last = 0;
    };

    const wake = () => {
      if (!raf) raf = requestAnimationFrame(frame);
    };

    const onMove = (e: PointerEvent) => {
      const rect = card.getBoundingClientRect();
      state.tx = e.clientX - rect.left;
      state.ty = e.clientY - rect.top;
      if (!state.inside) {
        state.lx = state.tx;
        state.ly = state.ty;
      }
      state.inside = true;
      wake();
    };

    const onLeave = () => {
      state.inside = false;
      wake();
    };

    const onDown = (e: PointerEvent) => {
      if (!clickEffect || reduce) return;
      const rect = card.getBoundingClientRect();
      state.waveX = e.clientX - rect.left;
      state.waveY = e.clientY - rect.top;
      state.waveT = 0;
      state.waveReach = Math.hypot(rect.width, rect.height) + 120;
      wake();
    };

    card.addEventListener('pointermove', onMove);
    card.addEventListener('pointerleave', onLeave);
    card.addEventListener('pointerdown', onDown);

    return () => {
      cancelAnimationFrame(raf);
      card.removeEventListener('pointermove', onMove);
      card.removeEventListener('pointerleave', onLeave);
      card.removeEventListener('pointerdown', onDown);
    };
  }, [clickEffect]);

  return (
    <div
      ref={cardRef}
      className={`magic-bento-card ${className}`.trim()}
      style={
        {
          '--mb-radius': `${radius}px`,
          '--mb-spot-size': `${spotlightRadius}px`,
          '--mb-border-size': `${Math.round(spotlightRadius * 0.75)}px`,
          '--mb-glow-rgb': glowRgb,
        } as CSSProperties
      }
    >
      <span className="magic-bento-card__light" aria-hidden="true" />
      <div className={`magic-bento-card__content ${contentClassName}`.trim()}>{children}</div>
      <span className="magic-bento-card__rim" aria-hidden="true" />
      <span className="magic-bento-card__border" aria-hidden="true" />
    </div>
  );
}

export default MagicBentoCard;
