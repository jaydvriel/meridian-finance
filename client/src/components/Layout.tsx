import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeftRight,
  Bell,
  Building2,
  CalendarClock,
  CandlestickChart,
  Clock,
  Compass,
  Eye,
  EyeOff,
  Landmark,
  LayoutDashboard,
  LineChart,
  Lock,
  LogOut,
  Menu,
  Monitor,
  Moon,
  PieChart,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Sun,
  TrendingUp,
  Upload,
  X,
} from 'lucide-react';
import type { AlertItem } from '@shared/types/api';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import {
  buildAccountsHref,
  buildFeaturesHref,
  buildOverviewHref,
  buildSettingsHref,
} from '../utils/navigation';
import { FeatureQuickFinder } from './features/FeatureQuickFinder';
import { PwaUpdateBanner } from './PwaUpdateBanner';
import { PullToRefresh } from './ui';

interface NavEntry {
  to: string;
  label: string;
  shortLabel?: string;
  end?: boolean;
  icon: typeof LayoutDashboard;
}

const NAV_ITEMS: NavEntry[] = [
  { to: '/', label: 'Overview', shortLabel: 'Overview', end: true, icon: LayoutDashboard },
  { to: '/banking', label: 'Banking', shortLabel: 'Banking', icon: Landmark },
  { to: '/budget', label: 'Budget', shortLabel: 'Budget', icon: PieChart },
  { to: '/investments', label: 'Investments', shortLabel: 'Invest', icon: TrendingUp },
  { to: '/stocks', label: 'Stocks', shortLabel: 'Stocks', icon: LineChart },
  { to: '/transactions', label: 'Transactions', icon: ArrowLeftRight },
  { to: '/planner', label: 'Planning Lab', shortLabel: 'Planner', icon: Compass },
  { to: '/accounts', label: 'Accounts & Sync', shortLabel: 'Accounts', icon: Building2 },
  { to: '/settings', label: 'Settings & Backup', icon: Settings },
];

const FEATURES_NAV_ITEM: NavEntry = {
  to: buildFeaturesHref(),
  label: 'Features',
  shortLabel: 'Features',
  icon: Sparkles,
};

const ALL_NAV_ITEMS: NavEntry[] = [...NAV_ITEMS, FEATURES_NAV_ITEM];

const MOBILE_BOTTOM_TABS: NavEntry[] = [
  { to: '/', label: 'Overview', end: true, icon: LayoutDashboard },
  { to: '/budget', label: 'Budget', icon: PieChart },
  { to: '/investments', label: 'Invest', icon: TrendingUp },
  { to: '/stocks', label: 'Stocks', icon: CandlestickChart },
  { to: '/transactions', label: 'Ledger', icon: ArrowLeftRight },
];

const TAB_SCROLL_TTL_MS = 2 * 60 * 1000;
const RESTORE_TIMEOUT_MS = 2500;
const ALERTS_POLL_INTERVAL_MS = 180_000;

interface SavedScrollEntry {
  y: number;
  savedAt: number;
}

const tabScrollMemory = new Map<string, SavedScrollEntry>();

function saveTabScroll(routeKey: string): void {
  if (typeof window === 'undefined') return;
  tabScrollMemory.set(routeKey, {
    y: window.scrollY,
    savedAt: Date.now(),
  });
}

function getAlertStorageKey(alert: AlertItem): string {
  if (alert.category === 'stock' || alert.id.startsWith('stock:')) {
    return `${alert.id}:${alert.triggeredAt ?? ''}`;
  }
  return alert.id;
}

function readHiddenAlerts(storageKey: string): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(storageKey);
    return raw ? (JSON.parse(raw) as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export function Layout({ children }: { children: ReactNode }) {
  const {
    workspace,
    theme,
    privacyBlur,
    fxRate,
    pinEnabled,
    authMode,
    currentUser,
    multiUserEnabled,
    demoGuest,
    refreshKey,
    toggleTheme,
    togglePrivacyBlur,
    refreshAll,
    logout,
    notify,
  } = useApp();

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [alertsRendered, setAlertsRendered] = useState(false);
  const [alertsClosing, setAlertsClosing] = useState(false);
  const [dismissingAlertKeys, setDismissingAlertKeys] = useState<Set<string>>(() => new Set());
  const [finderOpen, setFinderOpen] = useState(false);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [alertsLoading, setAlertsLoading] = useState(false);
  const alertsWrapRef = useRef<HTMLDivElement | null>(null);
  const alertDismissTimersRef = useRef<number[]>([]);
  const closeFinder = useCallback(() => {
    setFinderOpen(false);
  }, []);
  const location = useLocation();
  const canLockOrSignOut = pinEnabled || authMode === 'cloud' || multiUserEnabled || demoGuest;

  useEffect(() => {
    if (alertsOpen) {
      setAlertsRendered(true);
      setAlertsClosing(false);
      return undefined;
    }
    if (!alertsRendered) return undefined;
    setAlertsClosing(true);
    const timer = window.setTimeout(() => {
      setAlertsRendered(false);
      setAlertsClosing(false);
    }, 160);
    return () => window.clearTimeout(timer);
  }, [alertsOpen, alertsRendered]);

  useEffect(() => {
    const timers = alertDismissTimersRef.current;
    return () => {
      for (const t of timers) {
        window.clearTimeout(t);
      }
      timers.length = 0;
    };
  }, []);

  const alertScope = `${currentUser?.id ?? 'local'}:${workspace}`;
  const hiddenAlertsKey = `meridian:alerts:hidden:${alertScope}`;
  const [hiddenAlerts, setHiddenAlerts] = useState<Record<string, number>>(() =>
    readHiddenAlerts(`meridian:alerts:hidden:${currentUser?.id ?? 'local'}:${workspace}`),
  );

  useEffect(() => {
    setHiddenAlerts(readHiddenAlerts(hiddenAlertsKey));
    setDismissingAlertKeys(new Set());
  }, [hiddenAlertsKey]);

  const persistHiddenAlerts = useCallback(
    (next: Record<string, number>) => {
      setHiddenAlerts(next);
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(hiddenAlertsKey, JSON.stringify(next));
        } catch {
          // Ignore storage quota errors
        }
      }
    },
    [hiddenAlertsKey],
  );

  const nowMs = Date.now();
  const visibleAlerts = alerts.filter((alert) => {
    const until = hiddenAlerts[getAlertStorageKey(alert)];
    if (until === undefined) return true;
    if (until === -1) return false;
    return nowMs >= until;
  });
  const hiddenAlertsCount = alerts.length - visibleAlerts.length;

  const scheduleAlertHide = (keys: string[], valueForKey: number) => {
    if (keys.length === 0) return;
    setDismissingAlertKeys((prev) => {
      const next = new Set(prev);
      for (const k of keys) next.add(k);
      return next;
    });
    const timer = window.setTimeout(() => {
      setHiddenAlerts((prevHidden) => {
        const nextHidden = { ...prevHidden };
        for (const k of keys) {
          nextHidden[k] = valueForKey;
        }
        if (typeof window !== 'undefined') {
          try {
            window.localStorage.setItem(hiddenAlertsKey, JSON.stringify(nextHidden));
          } catch {
            // Ignore storage quota errors
          }
        }
        return nextHidden;
      });
      setDismissingAlertKeys((prev) => {
        const next = new Set(prev);
        for (const k of keys) next.delete(k);
        return next;
      });
    }, 160);
    alertDismissTimersRef.current.push(timer);
  };

  const snoozeAlert = (alertKey: string, durationMs = 24 * 60 * 60 * 1000) => {
    scheduleAlertHide([alertKey], Date.now() + durationMs);
  };

  const dismissAlert = (alertKey: string) => {
    scheduleAlertHide([alertKey], -1);
  };

  const dismissAllAlerts = () => {
    const keys = visibleAlerts.map((alert) => getAlertStorageKey(alert));
    scheduleAlertHide(keys, -1);
  };

  const restoreAlerts = () => {
    setDismissingAlertKeys(new Set());
    persistHiddenAlerts({});
  };

  const seenStockAlertsRef = useRef<{
    scope: string;
    seeded: boolean;
    keys: Set<string>;
  }>({
    scope: '',
    seeded: false,
    keys: new Set(),
  });
  const alertsSeqRef = useRef(0);
  const lastAlertsFetchAtRef = useRef(0);

  useEffect(() => {
    if (seenStockAlertsRef.current.scope !== alertScope) {
      seenStockAlertsRef.current = {
        scope: alertScope,
        seeded: false,
        keys: new Set(),
      };
    }
  }, [alertScope]);

  const loadAlerts = useCallback(async () => {
    const seq = ++alertsSeqRef.current;
    const reqScope = alertScope;
    setAlertsLoading(true);
    try {
      const res = await api.system.alerts();
      if (seq !== alertsSeqRef.current) return;
      lastAlertsFetchAtRef.current = Date.now();
      const nextAlerts = res.alerts ?? [];
      setAlerts(nextAlerts);

      const tracker = seenStockAlertsRef.current;
      if (tracker.scope !== reqScope) {
        tracker.scope = reqScope;
        tracker.seeded = false;
        tracker.keys.clear();
      }

      const stockAlerts = nextAlerts.filter(
        (a) => a.category === 'stock' || a.id.startsWith('stock:'),
      );
      if (!tracker.seeded) {
        for (const a of stockAlerts) {
          tracker.keys.add(getAlertStorageKey(a));
        }
        tracker.seeded = true;
      } else {
        for (const a of stockAlerts) {
          const stockKey = getAlertStorageKey(a);
          if (!tracker.keys.has(stockKey)) {
            tracker.keys.add(stockKey);
            notify({
              title: a.title,
              message: a.detail,
              tone: 'info',
              actionLabel: 'View Plan',
              actionTo: a.href,
            });
          }
        }
      }
    } catch {
      // Non-blocking topbar badge
    } finally {
      if (seq === alertsSeqRef.current) {
        setAlertsLoading(false);
      }
    }
  }, [alertScope, notify]);

  useEffect(() => {
    void loadAlerts();
  }, [loadAlerts, workspace, currentUser?.id, demoGuest, refreshKey]);

  const triggerRefresh = useCallback(async () => {
    await Promise.all([refreshAll(), loadAlerts()]);
  }, [refreshAll, loadAlerts]);

  // Poll alerts every 180s while tab is visible so newly fired stock alerts pop actionable toasts
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    let intervalId: number | null = null;

    const stopPolling = () => {
      if (intervalId !== null) {
        window.clearInterval(intervalId);
        intervalId = null;
      }
    };

    const startPolling = () => {
      stopPolling();
      if (document.visibilityState !== 'visible') return;
      intervalId = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          void loadAlerts();
        }
      }, ALERTS_POLL_INTERVAL_MS);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        if (Date.now() - lastAlertsFetchAtRef.current >= 60_000) {
          void loadAlerts();
        }
        startPolling();
      } else {
        stopPolling();
      }
    };

    startPolling();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stopPolling();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [loadAlerts]);

  useEffect(() => {
    if (!alertsOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (alertsWrapRef.current && !alertsWrapRef.current.contains(e.target as Node)) {
        setAlertsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAlertsOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [alertsOpen]);

  const prevPathnameRef = useRef<string>(location.pathname);

  // Save & restore scroll position keyed by pathname (ignore query-param-only updates), and honor #hash anchors
  useEffect(() => {
    const pathnameChanged = prevPathnameRef.current !== location.pathname;
    prevPathnameRef.current = location.pathname;
    const routeKey = location.pathname;
    const rawHash = location.hash ? location.hash.slice(1) : '';
    let decodedHashId = '';
    if (rawHash) {
      try {
        decodedHashId = decodeURIComponent(rawHash);
      } catch {
        decodedHashId = rawHash;
      }
    }

    let isRestoring = false;
    let observer: ResizeObserver | null = null;
    let mutationObserver: MutationObserver | null = null;
    let timeoutId: number | null = null;
    let flashTimerId: number | null = null;
    let flashedEl: Element | null = null;

    const stopRestoring = () => {
      if (!isRestoring) return;
      isRestoring = false;
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (mutationObserver) {
        mutationObserver.disconnect();
        mutationObserver = null;
      }
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
        timeoutId = null;
      }
      window.removeEventListener('wheel', stopRestoring);
      window.removeEventListener('touchstart', stopRestoring);
      window.removeEventListener('pointerdown', stopRestoring);
      window.removeEventListener('keydown', stopRestoring);
    };

    if (decodedHashId) {
      isRestoring = true;

      const tryScrollToHash = (): boolean => {
        const targetEl = document.getElementById(decodedHashId);
        if (!targetEl) return false;
        stopRestoring();
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        targetEl.classList.remove('highlight-flash');
        void (targetEl as HTMLElement).offsetWidth;
        targetEl.classList.add('highlight-flash');
        flashedEl = targetEl;
        flashTimerId = window.setTimeout(() => {
          targetEl.classList.remove('highlight-flash');
          if (flashedEl === targetEl) flashedEl = null;
        }, 2100);
        return true;
      };

      if (!tryScrollToHash()) {
        if (typeof MutationObserver !== 'undefined') {
          mutationObserver = new MutationObserver(() => {
            tryScrollToHash();
          });
          mutationObserver.observe(document.body, { childList: true, subtree: true });
        }
        window.addEventListener('wheel', stopRestoring, { passive: true });
        window.addEventListener('touchstart', stopRestoring, { passive: true });
        window.addEventListener('pointerdown', stopRestoring, { passive: true });
        window.addEventListener('keydown', stopRestoring);
        timeoutId = window.setTimeout(stopRestoring, RESTORE_TIMEOUT_MS);
      }
    } else if (pathnameChanged) {
      const saved = tabScrollMemory.get(routeKey);
      const shouldRestore =
        saved !== undefined && saved.y > 0 && Date.now() - saved.savedAt <= TAB_SCROLL_TTL_MS;

      if (shouldRestore && saved) {
        isRestoring = true;
        const targetY = saved.y;

        const tryScroll = () => {
          window.scrollTo({ top: targetY, behavior: 'instant' });
          const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
          if (maxScroll >= targetY - 2) {
            stopRestoring();
          }
        };

        // Try immediately on mount, and retry as async content expands page height
        tryScroll();

        if (isRestoring && typeof ResizeObserver !== 'undefined') {
          observer = new ResizeObserver(() => {
            if (isRestoring) {
              tryScroll();
            }
          });
          observer.observe(document.documentElement);
        }

        window.addEventListener('wheel', stopRestoring, { passive: true });
        window.addEventListener('touchstart', stopRestoring, { passive: true });
        window.addEventListener('pointerdown', stopRestoring, { passive: true });
        window.addEventListener('keydown', stopRestoring);
        timeoutId = window.setTimeout(stopRestoring, RESTORE_TIMEOUT_MS);
      } else {
        if (saved) {
          tabScrollMemory.delete(routeKey);
        }
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
    }

    const onScroll = () => {
      if (isRestoring) return;
      saveTabScroll(routeKey);
    };

    window.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      if (!isRestoring) {
        saveTabScroll(routeKey);
      }
      stopRestoring();
      if (flashTimerId !== null) {
        window.clearTimeout(flashTimerId);
      }
      if (flashedEl) {
        flashedEl.classList.remove('highlight-flash');
      }
      window.removeEventListener('scroll', onScroll);
    };
  }, [location.pathname, location.search, location.hash]);

  // Close mobile drawer, alerts popover, and quick finder on route navigation
  useEffect(() => {
    setMobileNavOpen(false);
    setAlertsOpen(false);
    setFinderOpen(false);
  }, [location.pathname, location.search, location.hash]);

  // Global ⌘K / Ctrl+K keyboard shortcut to toggle Smart Feature Quick Finder
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setFinderOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Dismiss open drawer or alerts popover when Quick Finder opens
  useEffect(() => {
    if (finderOpen) {
      setMobileNavOpen(false);
      setAlertsOpen(false);
    }
  }, [finderOpen]);

  // Close mobile drawer on Escape
  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileNavOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileNavOpen]);

  const fxDisplay = Number.isFinite(fxRate) ? fxRate.toFixed(3) : '1.385';
  const isSignOutAction = demoGuest || Boolean(currentUser) || authMode === 'cloud';
  const lockOrSignOutLabel = demoGuest
    ? 'Exit Demo / Sign In'
    : currentUser
      ? 'Switch User / Sign Out'
      : authMode === 'cloud'
        ? 'Sign Out'
        : 'Lock Vault';

  const currentNavEntry = ALL_NAV_ITEMS.find((item) =>
    item.end ? location.pathname === item.to : location.pathname.startsWith(item.to),
  );
  const mobileTitle = currentNavEntry?.shortLabel ?? currentNavEntry?.label ?? 'Meridian';

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-to-content">
        Skip to main content
      </a>
      <div
        className={`sidebar-backdrop ${mobileNavOpen ? 'is-open' : ''}`}
        onClick={() => setMobileNavOpen(false)}
        aria-hidden="true"
      />

      <aside className={`app-sidebar ${mobileNavOpen ? 'is-open' : ''}`} aria-label="Primary navigation">
        <div className="sidebar-brand">
          <Link to="/" className="brand-lockup" aria-label="Meridian Home">
            <span className="brand-mark" aria-hidden="true">
              <Compass size={17} strokeWidth={1.9} />
            </span>
            <span className="brand-text">
              <span className="brand-name">Meridian</span>
              <span className="brand-tag">Wealth ledger</span>
            </span>
          </Link>

          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm sidebar-close-btn"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation menu"
          >
            <X size={18} />
          </button>
        </div>

        <nav className="sidebar-nav">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
              >
                <Icon size={18} strokeWidth={1.85} className="nav-item-icon" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
          <div className="sidebar-nav-divider" aria-hidden="true" />
          <NavLink
            key={FEATURES_NAV_ITEM.to}
            to={FEATURES_NAV_ITEM.to}
            end={FEATURES_NAV_ITEM.end}
            className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
          >
            <Sparkles size={18} strokeWidth={1.85} className="nav-item-icon" />
            <span>{FEATURES_NAV_ITEM.label}</span>
          </NavLink>
        </nav>

        <div className="sidebar-footer">
          <Link
            to={buildSettingsHref({ section: 'profile' })}
            className="sidebar-vault-status"
            title="Open profile & vault settings"
          >
            <span
              className={`dot-indicator ${
                workspace === 'demo' ? 'dot-indicator--warning' : 'dot-indicator--positive'
              }`}
              aria-hidden="true"
            />
            <span>
              {demoGuest
                ? 'Demo View · Sample data'
                : currentUser
                  ? `${currentUser.displayName} · ${workspace === 'demo' ? 'Demo' : 'Personal'}`
                  : workspace === 'demo'
                    ? 'Demo dataset active'
                    : 'Local SQLite vault'}
              {!demoGuest && !currentUser && authMode === 'cloud'
                ? ' · Cloud auth'
                : !demoGuest && !currentUser && pinEnabled
                  ? ' · PIN protected'
                  : ''}
            </span>
          </Link>

          {canLockOrSignOut ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm sidebar-lock-btn"
              onClick={() => {
                void logout();
              }}
            >
              {isSignOutAction ? <LogOut size={14} /> : <Lock size={14} />}
              <span>{lockOrSignOutLabel}</span>
            </button>
          ) : null}
        </div>
      </aside>

      <div className="app-main-column">
        <header className="app-topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="btn btn-ghost btn-icon mobile-menu-btn"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu size={20} />
            </button>

            <div className="mobile-topbar-brand">
              <Link
                to={buildOverviewHref()}
                className="mobile-topbar-brand-link"
                aria-label="Go to Overview"
              >
                <span className="mobile-topbar-mark" aria-hidden="true">
                  <Compass size={15} strokeWidth={2} />
                </span>
                <span className="mobile-topbar-title">{mobileTitle}</span>
              </Link>
              {demoGuest ? (
                <Link
                  to={buildSettingsHref({ section: 'workspace' })}
                  className="mobile-topbar-user"
                  title="Manage workspace mode"
                >
                  Demo
                </Link>
              ) : null}
            </div>

            <Link
              to={buildSettingsHref({ section: 'workspace' })}
              className="topbar-workspace-context"
              title="Manage workspace mode in Settings"
            >
              <span
                className={`dot-indicator ${
                  workspace === 'demo' ? 'dot-indicator--warning' : 'dot-indicator--positive'
                }`}
                aria-hidden="true"
              />
              <span>
                {workspace === 'demo'
                  ? 'Viewing sample banking & brokerage ledger'
                  : 'Viewing live local portfolio'}
              </span>
            </Link>
          </div>

          <div className="topbar-right">
            <button
              type="button"
              className="topbar-search-trigger"
              onClick={() => setFinderOpen(true)}
              title="Search features, tickers, benchmarks & companies (⌘K)"
              aria-label="Global smart search (⌘K)"
            >
              <Search size={14} aria-hidden="true" />
              <span className="topbar-search-label">Search…</span>
              <kbd className="topbar-search-kbd">⌘K</kbd>
            </button>

            <Link
              to={buildSettingsHref({ section: 'fx' })}
              className="fx-pill"
              title="Effective USD to CAD exchange rate — manage override in Settings"
            >
              <span className="fx-pill-rate tabular-nums">1 USD = {fxDisplay} CAD</span>
            </Link>

            <Link
              to={buildAccountsHref({ tab: 'import' })}
              className="btn btn-secondary btn-sm topbar-import-btn"
              title="Import statements or sync institutions"
              aria-label="Import statements or sync institutions"
            >
              <Upload size={14} />
              <span className="topbar-import-label">Import / Sync</span>
            </Link>

            <div className="topbar-alerts-wrap" ref={alertsWrapRef}>
              <button
                type="button"
                className={`topbar-icon-btn ${alertsOpen ? 'is-active' : ''}`}
                onClick={() => {
                  const next = !alertsOpen;
                  setAlertsOpen(next);
                  if (next) void loadAlerts();
                }}
                aria-label={
                  visibleAlerts.length > 0 ? `Alerts (${visibleAlerts.length})` : 'Alerts (none)'
                }
                aria-expanded={alertsOpen}
                aria-haspopup="true"
                title={
                  visibleAlerts.length > 0
                    ? `${visibleAlerts.length} active alert(s)`
                    : 'No active alerts'
                }
              >
                <Bell size={17} />
                {visibleAlerts.length > 0 ? (
                  <span className="topbar-alerts-badge tabular-nums">
                    {visibleAlerts.length > 9 ? '9+' : visibleAlerts.length}
                  </span>
                ) : null}
              </button>

              {alertsRendered ? (
                <div
                  className={`topbar-alerts-popover${alertsClosing ? ' is-closing' : ''}`}
                  role="region"
                  aria-label="Notifications"
                >
                  <div className="topbar-alerts-header">
                    <span>Alerts {visibleAlerts.length > 0 ? `(${visibleAlerts.length})` : ''}</span>
                    <div className="topbar-alerts-header-actions">
                      {visibleAlerts.length > 0 ? (
                        <button
                          type="button"
                          className="topbar-alerts-text-btn"
                          onClick={dismissAllAlerts}
                          title="Dismiss all visible alerts"
                        >
                          Clear all
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon btn-sm"
                        onClick={() => {
                          void loadAlerts();
                        }}
                        disabled={alertsLoading}
                        aria-label="Refresh alerts"
                        title="Refresh alerts"
                      >
                        <RefreshCw
                          size={13}
                          className={alertsLoading ? 'is-spinning' : undefined}
                        />
                      </button>
                    </div>
                  </div>
                  {visibleAlerts.length === 0 ? (
                    <div className="topbar-alerts-empty">
                      {alertsLoading ? 'Checking alerts…' : 'All caught up — no alerts right now.'}
                    </div>
                  ) : (
                    <div className="topbar-alerts-list">
                      {visibleAlerts.map((alert) => {
                        const alertKey = getAlertStorageKey(alert);
                        const isDismissing = dismissingAlertKeys.has(alertKey);
                        const Icon =
                          alert.category === 'bill'
                            ? CalendarClock
                            : alert.category === 'stock'
                              ? TrendingUp
                              : AlertTriangle;
                        return (
                          <div
                            key={alertKey}
                            className={`topbar-alert-row${isDismissing ? ' is-dismissing' : ''}`}
                          >
                            <Link
                              to={alert.href}
                              className="topbar-alert-item"
                              onClick={() => setAlertsOpen(false)}
                            >
                              <Icon
                                size={15}
                                className={`topbar-alert-icon is-${alert.severity}`}
                                aria-hidden="true"
                              />
                              <div className="topbar-alert-copy">
                                <span className="topbar-alert-title">{alert.title}</span>
                                <span className="topbar-alert-detail">{alert.detail}</span>
                              </div>
                            </Link>
                            <div className="topbar-alert-actions">
                              <button
                                type="button"
                                className="topbar-alert-action-btn"
                                onClick={() => snoozeAlert(alertKey)}
                                aria-label={`Snooze ${alert.title} for 24 hours`}
                                title="Snooze 24h"
                              >
                                <Clock size={13} />
                              </button>
                              <button
                                type="button"
                                className="topbar-alert-action-btn"
                                onClick={() => dismissAlert(alertKey)}
                                aria-label={`Dismiss ${alert.title}`}
                                title="Dismiss"
                              >
                                <X size={13} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {hiddenAlertsCount > 0 ? (
                    <div className="topbar-alerts-footer">
                      <button
                        type="button"
                        className="topbar-alerts-text-btn"
                        onClick={restoreAlerts}
                      >
                        Restore snoozed / dismissed ({hiddenAlertsCount})
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>

            <button
              type="button"
              className={`topbar-icon-btn ${privacyBlur ? 'is-active' : ''}`}
              onClick={() => {
                void togglePrivacyBlur();
              }}
              aria-label={privacyBlur ? 'Show dollar amounts' : 'Hide dollar amounts'}
              aria-pressed={privacyBlur}
              title={privacyBlur ? 'Privacy Blur on: click to reveal' : 'Privacy Blur: hide amounts'}
            >
              {privacyBlur ? <EyeOff size={17} /> : <Eye size={17} />}
            </button>

            <button
              type="button"
              className="topbar-icon-btn"
              onClick={() => {
                void toggleTheme();
              }}
              aria-label={
                theme === 'light'
                  ? 'Theme: Day (click for Night)'
                  : theme === 'dark'
                    ? 'Theme: Night (click for Auto)'
                    : 'Theme: Auto / Device (click for Day)'
              }
              title={
                theme === 'light'
                  ? 'Theme: Day (click for Night)'
                  : theme === 'dark'
                    ? 'Theme: Night (click for Auto)'
                    : 'Theme: Auto / Device (click for Day)'
              }
            >
              {theme === 'light' ? (
                <Sun size={17} />
              ) : theme === 'dark' ? (
                <Moon size={17} />
              ) : (
                <Monitor size={17} />
              )}
            </button>

            {canLockOrSignOut ? (
              <button
                type="button"
                className="topbar-icon-btn"
                onClick={() => {
                  void logout();
                }}
                aria-label={lockOrSignOutLabel}
                title={lockOrSignOutLabel}
              >
                {isSignOutAction ? <LogOut size={16} /> : <Lock size={16} />}
              </button>
            ) : null}
          </div>
        </header>

        <PullToRefresh onRefresh={triggerRefresh}>
          <main id="main-content" tabIndex={-1} className="app-content">
            {children}
          </main>
        </PullToRefresh>
      </div>

      <PwaUpdateBanner />

      <FeatureQuickFinder open={finderOpen} onClose={closeFinder} />

      <nav className="mobile-bottom-nav" aria-label="Mobile quick navigation">
        {MOBILE_BOTTOM_TABS.map((tab) => {
          const Icon = tab.icon;
          return (
            <NavLink
              key={tab.to}
              to={tab.to}
              end={tab.end}
              className={({ isActive }) =>
                `mobile-bottom-nav-item ${isActive ? 'active' : ''}`
              }
            >
              <span className="mobile-bottom-nav-icon-wrap" aria-hidden="true">
                <Icon size={18} strokeWidth={1.9} />
              </span>
              <span className="mobile-bottom-nav-label">{tab.label}</span>
            </NavLink>
          );
        })}
      </nav>
    </div>
  );
}

