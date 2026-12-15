import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeftRight,
  Bell,
  Building2,
  CalendarClock,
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
  Settings,
  Sun,
  TrendingUp,
  Upload,
  X,
} from 'lucide-react';
import type { AlertItem } from '@shared/types/api';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import { PwaUpdateBanner } from './PwaUpdateBanner';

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

const MOBILE_BOTTOM_TABS: NavEntry[] = [
  { to: '/', label: 'Overview', end: true, icon: LayoutDashboard },
  { to: '/budget', label: 'Budget', icon: PieChart },
  { to: '/investments', label: 'Invest', icon: TrendingUp },
  { to: '/transactions', label: 'Ledger', icon: ArrowLeftRight },
];

const TAB_SCROLL_TTL_MS = 2 * 60 * 1000;
const RESTORE_TIMEOUT_MS = 2500;

interface SavedScrollEntry {
  y: number;
  savedAt: number;
}

const tabScrollMemory = new Map<string, SavedScrollEntry>();

function saveTabScroll(pathname: string): void {
  if (typeof window === 'undefined') return;
  tabScrollMemory.set(pathname, {
    y: window.scrollY,
    savedAt: Date.now(),
  });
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
    toggleTheme,
    togglePrivacyBlur,
    logout,
  } = useApp();

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [alertsLoading, setAlertsLoading] = useState(false);
  const alertsWrapRef = useRef<HTMLDivElement | null>(null);
  const location = useLocation();
  const canLockOrSignOut = pinEnabled || authMode === 'cloud' || multiUserEnabled || demoGuest;

  const hiddenAlertsKey = `meridian:alerts:hidden:${workspace}`;
  const [hiddenAlerts, setHiddenAlerts] = useState<Record<string, number>>(() => {
    if (typeof window === 'undefined') return {};
    try {
      const raw = window.localStorage.getItem(`meridian:alerts:hidden:${workspace}`);
      return raw ? (JSON.parse(raw) as Record<string, number>) : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(hiddenAlertsKey);
      setHiddenAlerts(raw ? (JSON.parse(raw) as Record<string, number>) : {});
    } catch {
      setHiddenAlerts({});
    }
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
    const until = hiddenAlerts[alert.id];
    if (until === undefined) return true;
    if (until === -1) return false;
    return nowMs >= until;
  });
  const hiddenAlertsCount = alerts.length - visibleAlerts.length;

  const snoozeAlert = (alertId: string, durationMs = 24 * 60 * 60 * 1000) => {
    persistHiddenAlerts({ ...hiddenAlerts, [alertId]: Date.now() + durationMs });
  };

  const dismissAlert = (alertId: string) => {
    persistHiddenAlerts({ ...hiddenAlerts, [alertId]: -1 });
  };

  const dismissAllAlerts = () => {
    const next: Record<string, number> = { ...hiddenAlerts };
    for (const alert of visibleAlerts) {
      next[alert.id] = -1;
    }
    persistHiddenAlerts(next);
  };

  const restoreAlerts = () => {
    persistHiddenAlerts({});
  };

  const loadAlerts = useCallback(async () => {
    setAlertsLoading(true);
    try {
      const res = await api.system.alerts();
      setAlerts(res.alerts ?? []);
    } catch {
      // Non-blocking topbar badge
    } finally {
      setAlertsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAlerts();
  }, [loadAlerts, workspace, currentUser?.id, demoGuest]);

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

  // Save current tab scroll position continuously while scrolling
  useEffect(() => {
    const pathname = location.pathname;
    let isRestoring = false;

    const saved = tabScrollMemory.get(pathname);
    const shouldRestore =
      saved !== undefined && saved.y > 0 && Date.now() - saved.savedAt <= TAB_SCROLL_TTL_MS;

    let observer: ResizeObserver | null = null;
    let timeoutId: number | null = null;

    const stopRestoring = () => {
      if (!isRestoring) return;
      isRestoring = false;
      if (observer) {
        observer.disconnect();
        observer = null;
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
        tabScrollMemory.delete(pathname);
      }
      window.scrollTo({ top: 0, behavior: 'instant' });
    }

    const onScroll = () => {
      if (isRestoring) return;
      saveTabScroll(pathname);
    };

    window.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      // Refresh timestamp on exit if we already recorded a position for this tab
      if (!isRestoring) {
        saveTabScroll(pathname);
      }
      stopRestoring();
      window.removeEventListener('scroll', onScroll);
    };
  }, [location.pathname]);

  // Close mobile drawer and alerts popover on route navigation
  useEffect(() => {
    setMobileNavOpen(false);
    setAlertsOpen(false);
  }, [location.pathname, location.search]);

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

  return (
    <div className="app-shell">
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
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-vault-status">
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
          </div>

          {canLockOrSignOut ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm sidebar-lock-btn"
              onClick={() => {
                void logout();
              }}
            >
              {demoGuest || currentUser || authMode === 'cloud' ? (
                <LogOut size={14} />
              ) : (
                <Lock size={14} />
              )}
              <span>
                {demoGuest
                  ? 'Exit Demo / Sign In'
                  : currentUser
                    ? 'Switch User / Sign Out'
                    : authMode === 'cloud'
                      ? 'Sign Out'
                      : 'Lock Vault'}
              </span>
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
              <span className="mobile-topbar-mark" aria-hidden="true">
                <Compass size={15} strokeWidth={2} />
              </span>
              <span className="mobile-topbar-title">
                {(NAV_ITEMS.find((item) =>
                  item.end ? location.pathname === item.to : location.pathname.startsWith(item.to),
                )?.shortLabel ??
                  NAV_ITEMS.find((item) =>
                    item.end ? location.pathname === item.to : location.pathname.startsWith(item.to),
                  )?.label) ||
                  'Meridian'}
              </span>
              {demoGuest ? (
                <span className="mobile-topbar-user">Demo</span>
              ) : null}
            </div>

            <div className="topbar-workspace-context">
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
            </div>
          </div>

          <div className="topbar-right">
            <div className="fx-pill" title="Effective USD to CAD exchange rate">
              <span className="fx-pill-rate tabular-nums">1 USD = {fxDisplay} CAD</span>
            </div>

            <Link
              to="/accounts?tab=import"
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
                  alerts.length > 0 ? `Alerts (${alerts.length})` : 'Alerts (none)'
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

              {alertsOpen ? (
                <div className="topbar-alerts-popover" role="region" aria-label="Notifications">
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
                        <RefreshCw size={13} />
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
                        const Icon =
                          alert.category === 'bill'
                            ? CalendarClock
                            : alert.category === 'stock'
                              ? TrendingUp
                              : AlertTriangle;
                        return (
                          <div key={alert.id} className="topbar-alert-row">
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
                                onClick={() => snoozeAlert(alert.id)}
                                aria-label={`Snooze ${alert.title} for 24 hours`}
                                title="Snooze 24h"
                              >
                                <Clock size={13} />
                              </button>
                              <button
                                type="button"
                                className="topbar-alert-action-btn"
                                onClick={() => dismissAlert(alert.id)}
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
                aria-label={authMode === 'cloud' ? 'Sign out' : 'Lock vault'}
                title={authMode === 'cloud' ? 'Sign out' : 'Lock vault'}
              >
                {authMode === 'cloud' ? <LogOut size={16} /> : <Lock size={16} />}
              </button>
            ) : null}
          </div>
        </header>

        <main className="app-content">{children}</main>
      </div>

      <PwaUpdateBanner />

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
                <Icon size={19} strokeWidth={1.9} />
              </span>
              <span>{tab.label}</span>
            </NavLink>
          );
        })}
      </nav>
    </div>
  );
}
