import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { startAuthentication } from '@simplewebauthn/browser';
import type { SystemStatusResponse, UserProfile } from '@shared/types/api';
import type { ThemeMode, Workspace } from '@shared/types/finance';
import { ApiError, api, onPinLocked } from '../api/client';

export type ToastTone = 'success' | 'error' | 'warning' | 'info';

export interface ToastItem {
  id: string;
  title?: string;
  message: string;
  tone: ToastTone;
  actionLabel?: string;
  actionTo?: string;
}

export type NotifyInput =
  | string
  | {
      title?: string;
      message: string;
      tone?: ToastTone;
      durationMs?: number;
      actionLabel?: string;
      actionTo?: string;
    };

export interface AppContextValue {
  systemStatus: SystemStatusResponse | null;
  workspace: Workspace;
  theme: ThemeMode;
  resolvedTheme: 'light' | 'dark';
  privacyBlur: boolean;
  fxRate: number;
  fhsaEligible: boolean;
  pinEnabled: boolean;
  pinLocked: boolean;
  authMode: 'local' | 'cloud';
  authBootstrapRequired: boolean;
  passwordManagedByEnv: boolean;
  canDisableLock: boolean;
  multiUserEnabled: boolean;
  demoGuest: boolean;
  currentUser: UserProfile | null;
  profiles: UserProfile[];
  loading: boolean;
  startupError: string | null;
  refreshKey: number;
  toasts: ToastItem[];
  switchWorkspace: (workspace: Workspace) => Promise<void>;
  setThemeMode: (nextTheme: ThemeMode) => Promise<void>;
  toggleTheme: () => Promise<void>;
  togglePrivacyBlur: () => Promise<void>;
  refreshAll: () => Promise<void>;
  retryStartup: () => Promise<void>;
  unlockPin: (pin: string) => Promise<boolean>;
  loginUser: (username: string, password: string) => Promise<boolean>;
  loginWithPasskey: (username?: string) => Promise<void>;
  registerUser: (
    username: string,
    password: string,
    displayName?: string,
    recoveryPhone?: string,
    recoveryEmail?: string,
  ) => Promise<void>;
  enterDemo: () => Promise<void>;
  logout: () => Promise<void>;
  notify: (input: NotifyInput, tone?: ToastTone) => string;
  dismissToast: (id: string) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

const THEME_STORAGE_KEY = 'meridian-theme';
const BLUR_STORAGE_KEY = 'meridian-privacy-blur';

function readInitialTheme(): ThemeMode {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'dark' || stored === 'light' || stored === 'auto') return stored;
  } catch {
    // Ignore storage errors
  }
  return 'light';
}

function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function readInitialPrivacyBlur(): boolean {
  try {
    return localStorage.getItem(BLUR_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [systemStatus, setSystemStatus] = useState<SystemStatusResponse | null>(null);
  const [workspace, setWorkspace] = useState<Workspace>('demo');
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(getSystemPrefersDark);
  const resolvedTheme: 'light' | 'dark' =
    theme === 'auto' ? (systemPrefersDark ? 'dark' : 'light') : theme;
  const [privacyBlur, setPrivacyBlur] = useState<boolean>(readInitialPrivacyBlur);
  const [fxRate, setFxRate] = useState<number>(1.385);
  const [pinEnabled, setPinEnabled] = useState<boolean>(false);
  const [pinLocked, setPinLocked] = useState<boolean>(false);
  const [authMode, setAuthMode] = useState<'local' | 'cloud'>('local');
  const [authBootstrapRequired, setAuthBootstrapRequired] = useState<boolean>(false);
  const [passwordManagedByEnv, setPasswordManagedByEnv] = useState<boolean>(false);
  const [canDisableLock, setCanDisableLock] = useState<boolean>(true);
  const [multiUserEnabled, setMultiUserEnabled] = useState<boolean>(false);
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [profiles, setProfiles] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [startupError, setStartupError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState<number>(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastTimersRef = useRef<Map<string, number>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const notify = useCallback(
    (input: NotifyInput, fallbackTone: ToastTone = 'info'): string => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const item: ToastItem =
        typeof input === 'string'
          ? { id, message: input, tone: fallbackTone }
          : {
              id,
              title: input.title,
              message: input.message,
              tone: input.tone ?? fallbackTone,
              actionLabel: input.actionLabel,
              actionTo: input.actionTo,
            };
      const durationMs =
        typeof input === 'object' && input.durationMs !== undefined ? input.durationMs : 4200;

      setToasts((prev) => [...prev.slice(-4), item]);

      if (durationMs > 0) {
        const timer = window.setTimeout(() => {
          toastTimersRef.current.delete(id);
          setToasts((prev) => prev.filter((t) => t.id !== id));
        }, durationMs);
        toastTimersRef.current.set(id, timer);
      }

      return id;
    },
    [],
  );

  const applyStatus = useCallback((status: SystemStatusResponse) => {
    setSystemStatus(status);
    setWorkspace(status.activeWorkspace);
    setTheme(status.theme);
    setPrivacyBlur(status.privacyBlur);
    setFxRate(status.fxRate || 1.385);
    setPinEnabled(status.pinEnabled);
    setPinLocked(status.pinLocked);
    setAuthMode(status.authMode);
    setAuthBootstrapRequired(status.authBootstrapRequired);
    setPasswordManagedByEnv(status.passwordManagedByEnv);
    setCanDisableLock(status.canDisableLock);
    setMultiUserEnabled(status.multiUserEnabled);
    setCurrentUser(status.currentUser);
    setProfiles(status.profiles ?? []);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, status.theme);
      localStorage.setItem(BLUR_STORAGE_KEY, String(status.privacyBlur));
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => {
      setSystemPrefersDark(e.matches);
    };
    setSystemPrefersDark(mq.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  // Sync resolved theme attribute and browser theme-color meta tag
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', resolvedTheme);
    const metaTheme = document.getElementById('meridian-theme-color');
    if (metaTheme) {
      metaTheme.setAttribute('content', resolvedTheme === 'dark' ? '#121214' : '#FAF8F5');
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage errors
    }
  }, [theme, resolvedTheme]);

  // Sync privacy blur class to <html> and auto-hide revealed numbers after 6s
  useEffect(() => {
    document.documentElement.classList.toggle('privacy-blur-active', privacyBlur);
    try {
      localStorage.setItem(BLUR_STORAGE_KEY, String(privacyBlur));
    } catch {
      // Ignore storage errors
    }

    if (!privacyBlur) {
      return;
    }

    const PRIVACY_REVEAL_MS = 6000;
    const PRIVACY_TARGET_SELECTOR =
      '.kpi-card, .privacy-tile, .overview-hero-primary, .banking-row-amount-wrap, .banking-row-amount';
    const revealTimers = new Map<Element, number>();

    const clearRevealed = (el: Element) => {
      const existing = revealTimers.get(el);
      if (existing !== undefined) {
        window.clearTimeout(existing);
        revealTimers.delete(el);
      }
      el.classList.remove('privacy-revealed');
    };

    const onDocumentClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const card = target.closest(PRIVACY_TARGET_SELECTOR);
      if (!card) return;

      const existing = revealTimers.get(card);
      if (existing !== undefined) {
        window.clearTimeout(existing);
      }

      card.classList.add('privacy-revealed');
      const timer = window.setTimeout(() => {
        clearRevealed(card);
      }, PRIVACY_REVEAL_MS);
      revealTimers.set(card, timer);
    };

    document.addEventListener('click', onDocumentClick);

    return () => {
      document.removeEventListener('click', onDocumentClick);
      for (const el of Array.from(revealTimers.keys())) {
        clearRevealed(el);
      }
    };
  }, [privacyBlur]);

  // Subscribe to global 401 PIN_LOCKED API events
  useEffect(() => {
    return onPinLocked(() => {
      setPinLocked(true);
      void api.system
        .status()
        .then(applyStatus)
        .catch(() => {
          setPinEnabled(true);
        });
    });
  }, [applyStatus]);

  // Cleanup toast timers on unmount
  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const syncInFlightRef = useRef(false);
  const lastHiddenAtRef = useRef<number | null>(null);

  const triggerBackgroundAutoSync = useCallback(
    async (status: SystemStatusResponse) => {
      if (
        syncInFlightRef.current ||
        status.pinLocked ||
        status.activeWorkspace !== 'live'
      ) {
        return;
      }
      if (status.multiUserEnabled && !status.currentUser) {
        return;
      }

      syncInFlightRef.current = true;
      try {
        const res = await api.connections.runAutoSyncNow();
        if (res.skipped) return;
        if (res.syncedConnections > 0 || res.quotesRefreshed) {
          setRefreshKey((k) => k + 1);
        }
        if (res.needsReauth > 0 || res.failedConnections > 0) {
          const connList = await api.connections.list().catch(() => null);
          const brokenConn = connList?.connections.find(
            (c) => c.status === 'error' || c.status === 'needs_reauth',
          );
          const parts: string[] = [];
          if (res.needsReauth > 0) {
            parts.push(
              `${res.needsReauth} connection${res.needsReauth === 1 ? '' : 's'} need 2FA re-auth`,
            );
          }
          if (res.failedConnections > 0) {
            parts.push(`${res.failedConnections} failed to sync`);
          }
          notify({
            title: brokenConn
              ? `${brokenConn.institutionName} sync needs attention`
              : 'Account sync issue',
            message: parts.join(' · '),
            tone: res.failedConnections > 0 ? 'error' : 'warning',
            actionLabel: 'Open Account Sync',
            actionTo: brokenConn
              ? `/accounts?tab=sync&connectionId=${encodeURIComponent(brokenConn.id)}`
              : '/accounts?tab=sync',
          });
        }
      } catch {
        // Silent background sync failure; user can still inspect status in Accounts & Sync
      } finally {
        syncInFlightRef.current = false;
      }
    },
    [notify],
  );

  const refreshAll = useCallback(async () => {
    try {
      const status = await api.system.status();
      applyStatus(status);
      setRefreshKey((k) => k + 1);
      void triggerBackgroundAutoSync(status);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PIN_LOCKED') {
        setPinLocked(true);
      } else {
        setRefreshKey((k) => k + 1);
      }
    }
  }, [applyStatus, triggerBackgroundAutoSync]);

  const retryStartup = useCallback(async () => {
    setLoading(true);
    setStartupError(null);
    try {
      const status = await api.system.status();
      applyStatus(status);
      setStartupError(null);
      void triggerBackgroundAutoSync(status);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PIN_LOCKED') {
        setPinLocked(true);
        setPinEnabled(true);
        setStartupError(null);
      } else {
        setStartupError(
          err instanceof Error ? err.message : 'Unable to reach your Meridian server.',
        );
      }
    } finally {
      setLoading(false);
    }
  }, [applyStatus, triggerBackgroundAutoSync]);

  // Initial status fetch + auto-sync on app open / browser refresh
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const status = await api.system.status();
        if (active) {
          applyStatus(status);
          setStartupError(null);
          void triggerBackgroundAutoSync(status);
        }
      } catch (err) {
        if (!active) return;
        if (err instanceof ApiError && err.code === 'PIN_LOCKED') {
          setPinLocked(true);
          setPinEnabled(true);
          setStartupError(null);
        } else {
          setStartupError(
            err instanceof Error ? err.message : 'Unable to reach your Meridian server.',
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [applyStatus, triggerBackgroundAutoSync]);

  // Auto-sync when reopening a backgrounded PWA / tab
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        lastHiddenAtRef.current = Date.now();
        return;
      }
      if (document.visibilityState === 'visible') {
        const hiddenForMs =
          lastHiddenAtRef.current !== null ? Date.now() - lastHiddenAtRef.current : 0;
        lastHiddenAtRef.current = null;
        if (hiddenForMs >= 60_000) {
          void api.system
            .status()
            .then((status) => {
              applyStatus(status);
              void triggerBackgroundAutoSync(status);
            })
            .catch(() => {
              // Ignore if locked or offline
            });
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [applyStatus, triggerBackgroundAutoSync]);

  const switchWorkspace = useCallback(
    async (nextWorkspace: Workspace) => {
      if (nextWorkspace === workspace) return;
      try {
        const status = await api.system.switchWorkspace({ workspace: nextWorkspace });
        applyStatus(status);
        setRefreshKey((k) => k + 1);
        notify(
          nextWorkspace === 'demo'
            ? 'Switched to Demo Mode (sample banking & brokerage data)'
            : 'Switched to My Real Data',
          'info',
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unable to switch workspace';
        notify(message, 'error');
      }
    },
    [applyStatus, notify, workspace],
  );

  const setThemeMode = useCallback(
    async (nextTheme: ThemeMode) => {
      setTheme(nextTheme);
      if (pinLocked) return;
      try {
        const status = await api.system.patchPreferences({ theme: nextTheme });
        applyStatus(status);
      } catch {
        // Keep optimistic theme locally even if offline/locked
      }
    },
    [applyStatus, pinLocked],
  );

  const toggleTheme = useCallback(async () => {
    const nextTheme: ThemeMode =
      theme === 'light' ? 'dark' : theme === 'dark' ? 'auto' : 'light';
    await setThemeMode(nextTheme);
  }, [setThemeMode, theme]);

  const togglePrivacyBlur = useCallback(async () => {
    const nextBlur = !privacyBlur;
    setPrivacyBlur(nextBlur);
    if (pinLocked) return;
    try {
      const status = await api.system.patchPreferences({ privacyBlur: nextBlur });
      applyStatus(status);
    } catch {
      // Keep optimistic blur locally
    }
  }, [applyStatus, pinLocked, privacyBlur]);

  const unlockPin = useCallback(
    async (pin: string): Promise<boolean> => {
      try {
        const res = await api.system.unlockPin({ pin });
        applyStatus(res.status);
        setPinLocked(false);
        setRefreshKey((k) => k + 1);
        return true;
      } catch (err) {
        if (
          err instanceof ApiError &&
          (err.status === 401 || err.status === 403 || err.status === 400)
        ) {
          return false;
        }
        throw err;
      }
    },
    [applyStatus],
  );

  const loginUser = useCallback(
    async (username: string, password: string): Promise<boolean> => {
      try {
        const res = await api.system.loginUser({ username, password });
        applyStatus(res.status);
        setPinLocked(false);
        setRefreshKey((k) => k + 1);
        return true;
      } catch (err) {
        if (
          err instanceof ApiError &&
          (err.status === 401 || err.status === 403 || err.status === 400)
        ) {
          return false;
        }
        throw err;
      }
    },
    [applyStatus],
  );

  const loginWithPasskey = useCallback(
    async (username?: string): Promise<void> => {
      const { options, challengeToken } = await api.system.passkeyLoginOptions(
        username?.trim() || undefined,
      );
      const assertion = await startAuthentication({
        optionsJSON: options as unknown as Parameters<typeof startAuthentication>[0]['optionsJSON'],
      });
      const res = await api.system.passkeyLoginVerify({
        challengeToken,
        response: assertion,
      });
      applyStatus(res.status);
      setPinLocked(false);
      setRefreshKey((k) => k + 1);
    },
    [applyStatus],
  );

  const registerUser = useCallback(
    async (
      username: string,
      password: string,
      displayName?: string,
      recoveryPhone?: string,
      recoveryEmail?: string,
    ): Promise<void> => {
      const res = await api.system.registerUser({
        username,
        password,
        displayName,
        recoveryPhone,
        recoveryEmail,
      });
      applyStatus(res.status);
      setPinLocked(false);
      setRefreshKey((k) => k + 1);
    },
    [applyStatus],
  );

  const enterDemo = useCallback(async () => {
    const res = await api.system.enterDemo();
    applyStatus(res.status);
    setPinLocked(false);
    setRefreshKey((k) => k + 1);
  }, [applyStatus]);

  const logout = useCallback(async () => {
    try {
      const wasDemo = Boolean(systemStatus?.demoGuest);
      const res = await api.system.logout();
      applyStatus(res.status);
      setRefreshKey((k) => k + 1);
      notify(
        wasDemo
          ? 'Exited Demo View'
          : res.status.multiUserEnabled || res.status.authMode === 'cloud'
            ? 'Signed out of Meridian'
            : 'Local vault locked',
        'info',
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to lock session';
      notify(message, 'error');
    }
  }, [applyStatus, notify, systemStatus?.demoGuest]);

  const fhsaEligible = Boolean(systemStatus?.fhsaEligible);
  const demoGuest = Boolean(systemStatus?.demoGuest);

  const value = useMemo<AppContextValue>(
    () => ({
      systemStatus,
      workspace,
      theme,
      resolvedTheme,
      privacyBlur,
      fxRate,
      fhsaEligible,
      pinEnabled,
      pinLocked,
      authMode,
      authBootstrapRequired,
      passwordManagedByEnv,
      canDisableLock,
      multiUserEnabled,
      demoGuest,
      currentUser,
      profiles,
      loading,
      startupError,
      refreshKey,
      toasts,
      switchWorkspace,
      setThemeMode,
      toggleTheme,
      togglePrivacyBlur,
      refreshAll,
      retryStartup,
      unlockPin,
      loginUser,
      loginWithPasskey,
      registerUser,
      enterDemo,
      logout,
      notify,
      dismissToast,
    }),
    [
      systemStatus,
      workspace,
      theme,
      resolvedTheme,
      privacyBlur,
      fxRate,
      fhsaEligible,
      pinEnabled,
      pinLocked,
      authMode,
      authBootstrapRequired,
      passwordManagedByEnv,
      canDisableLock,
      multiUserEnabled,
      demoGuest,
      currentUser,
      profiles,
      loading,
      startupError,
      refreshKey,
      toasts,
      switchWorkspace,
      setThemeMode,
      toggleTheme,
      togglePrivacyBlur,
      refreshAll,
      retryStartup,
      unlockPin,
      loginUser,
      loginWithPasskey,
      registerUser,
      enterDemo,
      logout,
      notify,
      dismissToast,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useApp must be used inside <AppProvider>');
  }
  return ctx;
}
