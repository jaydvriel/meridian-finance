import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type TouchEvent,
} from 'react';
import { ArrowDown, RefreshCw } from 'lucide-react';

export interface PullToRefreshProps {
  onRefresh: () => Promise<void> | void;
  children: ReactNode;
  disabled?: boolean;
  className?: string;
}

const MOBILE_MEDIA_QUERY = '(max-width: 959px)';
const PULL_THRESHOLD_PX = 64;
const MAX_PULL_PX = 96;
const MIN_REFRESH_MS = 450;
const INTERACTIVE_BLOCKLIST =
  'input, textarea, select, [contenteditable="true"], [role="slider"], [role="dialog"], .modal-backdrop, .topbar-alerts-popover, .recharts-wrapper, svg.recharts-surface, canvas, [data-no-pull-refresh], [data-chart-interactive]';

function isMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia(MOBILE_MEDIA_QUERY).matches;
  }
  return window.innerWidth < 960;
}

function getWindowScrollTop(): number {
  if (typeof window === 'undefined') return 0;
  return Math.max(window.scrollY ?? 0, document.documentElement?.scrollTop ?? 0);
}

export function PullToRefresh({
  onRefresh,
  children,
  disabled = false,
  className,
}: PullToRefreshProps) {
  const [pullDistance, setPullDistance] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const mountedRef = useRef(true);
  const trackingRef = useRef(false);
  const engagedRef = useRef(false);
  const startXRef = useRef(0);
  const startYRef = useRef(0);
  const pullDistanceRef = useRef(0);
  const refreshingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const resetGesture = useCallback(() => {
    trackingRef.current = false;
    engagedRef.current = false;
    pullDistanceRef.current = 0;
    if (!refreshingRef.current && mountedRef.current) {
      setPullDistance(0);
    }
  }, []);

  const handleTouchStart = useCallback(
    (e: TouchEvent<HTMLDivElement>) => {
      if (disabled || refreshingRef.current) return;
      if (!isMobileViewport()) return;
      if (e.touches.length !== 1) {
        resetGesture();
        return;
      }
      if (getWindowScrollTop() > 0) return;

      const target = e.target as HTMLElement | null;
      if (target && target.closest(INTERACTIVE_BLOCKLIST)) {
        return;
      }

      const touch = e.touches[0];
      trackingRef.current = true;
      engagedRef.current = false;
      startXRef.current = touch.clientX;
      startYRef.current = touch.clientY;
      pullDistanceRef.current = 0;
    },
    [disabled, resetGesture],
  );

  const handleTouchMove = useCallback(
    (e: TouchEvent<HTMLDivElement>) => {
      if (!trackingRef.current || refreshingRef.current || disabled) return;
      if (e.touches.length !== 1) {
        resetGesture();
        return;
      }

      const touch = e.touches[0];
      const dx = touch.clientX - startXRef.current;
      const dy = touch.clientY - startYRef.current;

      if (!engagedRef.current) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) {
          return;
        }
        // Disarm on upward scroll, horizontal swipe, or diagonal chart/carousel drag
        if (dy <= 0 || Math.abs(dx) > Math.abs(dy) * 0.8 || getWindowScrollTop() > 0) {
          trackingRef.current = false;
          engagedRef.current = false;
          return;
        }
        engagedRef.current = true;
      }

      if (dy <= 0 || getWindowScrollTop() > 0) {
        pullDistanceRef.current = 0;
        setPullDistance(0);
        return;
      }

      const damped = Math.min(MAX_PULL_PX, Math.round(MAX_PULL_PX * (1 - Math.exp(-dy / 145))));
      pullDistanceRef.current = damped;
      setPullDistance(damped);
    },
    [disabled, resetGesture],
  );

  const handleTouchEnd = useCallback(async () => {
    if (!trackingRef.current) return;
    const wasEngaged = engagedRef.current;
    const finalPull = pullDistanceRef.current;

    trackingRef.current = false;
    engagedRef.current = false;

    if (!wasEngaged || finalPull < PULL_THRESHOLD_PX || refreshingRef.current) {
      pullDistanceRef.current = 0;
      setPullDistance(0);
      return;
    }

    refreshingRef.current = true;
    setRefreshing(true);
    pullDistanceRef.current = 52;
    setPullDistance(52);

    const startedAt = Date.now();
    try {
      await Promise.resolve(onRefresh());
    } finally {
      const elapsed = Date.now() - startedAt;
      if (elapsed < MIN_REFRESH_MS) {
        await new Promise((resolve) => window.setTimeout(resolve, MIN_REFRESH_MS - elapsed));
      }
      refreshingRef.current = false;
      pullDistanceRef.current = 0;
      if (mountedRef.current) {
        setRefreshing(false);
        setPullDistance(0);
      }
    }
  }, [onRefresh]);

  const progress = Math.min(1, pullDistance / PULL_THRESHOLD_PX);
  const ready = pullDistance >= PULL_THRESHOLD_PX;
  const visible = refreshing || pullDistance > 6;

  return (
    <div
      className={`pull-to-refresh${className ? ` ${className}` : ''}`}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={() => {
        void handleTouchEnd();
      }}
      onTouchCancel={resetGesture}
    >
      <div
        className={`pull-to-refresh-indicator${visible ? ' is-visible' : ''}${ready ? ' is-ready' : ''}${refreshing ? ' is-refreshing' : ''}`}
        style={{
          transform: visible
            ? `translate(-50%, ${Math.max(8, Math.round(pullDistance * 0.55) - 8)}px)`
            : 'translate(-50%, -120%)',
          opacity: refreshing ? 1 : Math.min(1, progress * 1.15),
        }}
        aria-live={refreshing ? 'polite' : 'off'}
        aria-hidden={!visible}
      >
        <span className="pull-to-refresh-icon" aria-hidden="true">
          {refreshing ? (
            <RefreshCw size={14} strokeWidth={2.2} className="is-spinning" />
          ) : (
            <ArrowDown
              size={14}
              strokeWidth={2.2}
              style={{
                transform: `rotate(${ready ? 180 : Math.round(progress * 40)}deg)`,
                transition: 'transform 140ms ease',
              }}
            />
          )}
        </span>
        <span className="pull-to-refresh-label">
          {refreshing ? 'Refreshing…' : ready ? 'Release to refresh' : 'Pull to refresh'}
        </span>
      </div>

      <div
        className="pull-to-refresh-content"
        style={
          pullDistance > 0
            ? {
                transform: `translate3d(0, ${Math.round(pullDistance * 0.38)}px, 0)`,
                transition: refreshing ? 'transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1)' : 'none',
              }
            : {
                transform: 'translate3d(0, 0, 0)',
                transition: 'transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)',
              }
        }
      >
        {children}
      </div>
    </div>
  );
}
