import { useRef, type CSSProperties, type ReactNode } from 'react';
import './ReflectiveCard.css';

export interface ReflectiveCardProps {
  children: ReactNode;
  radius?: number;
  tiltStrength?: number;
  className?: string;
  contentClassName?: string;
}

export function ReflectiveCard({
  children,
  radius = 20,
  tiltStrength = 9,
  className = '',
  contentClassName = '',
}: ReflectiveCardProps) {
  const rootRef = useRef<HTMLDivElement>(null);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = rootRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ny = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1;
    el.style.setProperty('--rc-rotate-x', `${(-ny * tiltStrength).toFixed(2)}deg`);
    el.style.setProperty('--rc-rotate-y', `${(nx * tiltStrength).toFixed(2)}deg`);
    el.style.setProperty('--rc-gx', `${((nx + 1) * 50 * 0.6 + 20).toFixed(1)}%`);
    el.style.setProperty('--rc-gy', `${((ny + 1) * 50 * 0.6 + 20).toFixed(1)}%`);
    el.style.setProperty('--rc-glare', '1');
  };

  const handlePointerLeave = () => {
    const el = rootRef.current;
    if (!el) return;
    el.style.setProperty('--rc-rotate-x', '0deg');
    el.style.setProperty('--rc-rotate-y', '0deg');
    el.style.setProperty('--rc-glare', '0');
  };

  return (
    <div
      ref={rootRef}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className={`reflective-card ${className}`.trim()}
      style={{ '--rc-radius': `${radius}px` } as CSSProperties}
    >
      <div className="reflective-card__body">
        <span className="reflective-card__grain" aria-hidden="true" />
        <span className="reflective-card__sheen" aria-hidden="true" />
        <div className={`reflective-card__content ${contentClassName}`.trim()}>{children}</div>
        <span className="reflective-card__rim" aria-hidden="true" />
      </div>
    </div>
  );
}

export default ReflectiveCard;
