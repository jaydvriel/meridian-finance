import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ExternalLink } from 'lucide-react';
import type { InstitutionLink } from '../../utils/institutions';
import './InstitutionLinkButton.css';

export interface InstitutionLinkButtonProps {
  links: InstitutionLink[];
  fallbackLabel: string;
  size?: 'sm' | 'md';
}

export function InstitutionLinkButton({
  links,
  fallbackLabel,
  size = 'md',
}: InstitutionLinkButtonProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (links.length === 0) return null;

  const sizeClass = size === 'sm' ? ' btn-sm' : '';
  const iconSize = size === 'sm' ? 14 : 15;

  if (links.length === 1) {
    const item = links[0];
    return (
      <a
        href={item.url}
        target="_blank"
        rel="noopener noreferrer"
        className={`btn btn-secondary${sizeClass}`}
        title={`Open ${item.label} in a new tab`}
      >
        <ExternalLink size={iconSize} />
        <span>{item.shortLabel}</span>
      </a>
    );
  }

  return (
    <div ref={wrapRef} className="inst-link-wrap">
      <button
        type="button"
        className={`btn btn-secondary${sizeClass}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <ExternalLink size={iconSize} />
        <span>{fallbackLabel}</span>
        <ChevronDown size={13} />
      </button>

      {open ? (
        <div className="inst-link-menu" role="menu" aria-label={fallbackLabel}>
          {links.map((item) => (
            <a
              key={item.id}
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              role="menuitem"
              className="inst-link-option"
              onClick={() => setOpen(false)}
            >
              <span>{item.label}</span>
              <ExternalLink size={13} className="inst-link-option-icon" />
            </a>
          ))}
        </div>
      ) : null}
    </div>
  );
}
