import { useCallback, useEffect, useState } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

export interface PwaInstallState {
  isStandalone: boolean;
  isIos: boolean;
  isSecureContext: boolean;
  canPromptInstall: boolean;
  promptInstall: () => Promise<boolean>;
}

export interface PwaUpdateState {
  updateAvailable: boolean;
  installingUpdate: boolean;
  applyUpdate: () => Promise<void>;
  dismissUpdate: () => void;
}

const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;

let cachedDeferredPrompt: BeforeInstallPromptEvent | null = null;
let serviceWorkerRegistered = false;
let activeRegistration: ServiceWorkerRegistration | null = null;
let waitingWorker: ServiceWorker | null = null;
let updateDismissed = false;
let isInstallingUpdate = false;
let reloadingForUpdate = false;
let reloadFallbackTimer: number | null = null;

const promptListeners = new Set<() => void>();
const updateListeners = new Set<() => void>();

function notifyPromptListeners(): void {
  for (const listener of promptListeners) {
    listener();
  }
}

function notifyUpdateListeners(): void {
  for (const listener of updateListeners) {
    listener();
  }
}

function setWaitingWorker(worker: ServiceWorker | null): void {
  const changed = waitingWorker !== worker;
  waitingWorker = worker;
  if (worker && changed) {
    updateDismissed = false;
  }
  notifyUpdateListeners();
}

function triggerReloadOnce(): void {
  if (reloadingForUpdate) return;
  reloadingForUpdate = true;
  if (reloadFallbackTimer !== null) {
    window.clearTimeout(reloadFallbackTimer);
    reloadFallbackTimer = null;
  }
  window.location.reload();
}

function watchInstallingWorker(worker: ServiceWorker | null): void {
  if (!worker) return;
  worker.addEventListener('statechange', () => {
    if (worker.state === 'installed' && navigator.serviceWorker.controller) {
      setWaitingWorker(worker);
    }
  });
}

function checkForServiceWorkerUpdate(): void {
  if (!activeRegistration) return;
  activeRegistration.update().catch(() => {
    // Ignore transient network errors while checking for updates
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    cachedDeferredPrompt = event as BeforeInstallPromptEvent;
    notifyPromptListeners();
  });

  window.addEventListener('appinstalled', () => {
    cachedDeferredPrompt = null;
    notifyPromptListeners();
  });
}

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  const byDisplayMode =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;
  const byIosStandalone = nav.standalone === true;
  const byAndroidReferrer =
    typeof document !== 'undefined' && document.referrer.startsWith('android-app://');
  return Boolean(byDisplayMode || byIosStandalone || byAndroidReferrer);
}

function detectIos(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator;
  const ua = nav.userAgent || '';
  const hasMsStream = Boolean((window as Window & { MSStream?: unknown }).MSStream);
  if (hasMsStream) return false;
  const isAppleDevice = /(iPad|iPhone|iPod)/i.test(ua);
  const isIpadOsDesktopUa = nav.platform === 'MacIntel' && nav.maxTouchPoints > 1;
  return isAppleDevice || isIpadOsDesktopUa;
}

export function registerServiceWorker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || serviceWorkerRegistered) {
    return;
  }
  serviceWorkerRegistered = true;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (isInstallingUpdate) {
      triggerReloadOnce();
    }
  });

  const register = () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((registration) => {
        activeRegistration = registration;

        if (registration.waiting && navigator.serviceWorker.controller) {
          setWaitingWorker(registration.waiting);
        }

        if (registration.installing) {
          watchInstallingWorker(registration.installing);
        }

        registration.addEventListener('updatefound', () => {
          watchInstallingWorker(registration.installing);
        });

        checkForServiceWorkerUpdate();

        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            checkForServiceWorkerUpdate();
          }
        });
        window.addEventListener('online', checkForServiceWorkerUpdate);
        window.setInterval(checkForServiceWorkerUpdate, UPDATE_CHECK_INTERVAL_MS);
      })
      .catch(() => {
        // Ignore registration failures in restricted/insecure contexts
      });
  };

  if (document.readyState === 'complete') {
    register();
  } else {
    window.addEventListener('load', register, { once: true });
  }
}

async function clearMeridianStaticCaches(): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  try {
    const keys = await window.caches.keys();
    await Promise.all(
      keys.filter((key) => key.startsWith('meridian-static-')).map((key) => window.caches.delete(key)),
    );
  } catch {
    // Ignore cache clear failures
  }
}

export function usePwaUpdate(): PwaUpdateState {
  const [snapshot, setSnapshot] = useState(() => ({
    updateAvailable: waitingWorker !== null && !updateDismissed,
    installingUpdate: isInstallingUpdate,
  }));

  useEffect(() => {
    const sync = () => {
      setSnapshot({
        updateAvailable: waitingWorker !== null && !updateDismissed,
        installingUpdate: isInstallingUpdate,
      });
    };
    updateListeners.add(sync);
    sync();
    return () => {
      updateListeners.delete(sync);
    };
  }, []);

  const applyUpdate = useCallback(async () => {
    if (isInstallingUpdate) return;
    isInstallingUpdate = true;
    notifyUpdateListeners();

    await clearMeridianStaticCaches();

    const worker = waitingWorker ?? activeRegistration?.waiting ?? null;
    if (worker) {
      worker.postMessage({ type: 'SKIP_WAITING' });
      reloadFallbackTimer = window.setTimeout(() => {
        triggerReloadOnce();
      }, 2500);
      return;
    }

    triggerReloadOnce();
  }, []);

  const dismissUpdate = useCallback(() => {
    if (isInstallingUpdate) return;
    updateDismissed = true;
    notifyUpdateListeners();
  }, []);

  return {
    updateAvailable: snapshot.updateAvailable,
    installingUpdate: snapshot.installingUpdate,
    applyUpdate,
    dismissUpdate,
  };
}

export function usePwaInstall(): PwaInstallState {
  const [isStandalone, setIsStandalone] = useState<boolean>(() => detectStandalone());
  const [isIos] = useState<boolean>(() => detectIos());
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(
    () => cachedDeferredPrompt,
  );

  useEffect(() => {
    const syncPrompt = () => {
      setDeferredPrompt(cachedDeferredPrompt);
    };
    promptListeners.add(syncPrompt);

    const onInstalled = () => {
      setIsStandalone(true);
      setDeferredPrompt(null);
    };
    window.addEventListener('appinstalled', onInstalled);

    const mediaQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(display-mode: standalone)')
        : null;
    const onDisplayModeChange = () => {
      setIsStandalone(detectStandalone());
    };

    if (mediaQuery) {
      if (typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', onDisplayModeChange);
      } else if (typeof mediaQuery.addListener === 'function') {
        mediaQuery.addListener(onDisplayModeChange);
      }
    }

    return () => {
      promptListeners.delete(syncPrompt);
      window.removeEventListener('appinstalled', onInstalled);
      if (mediaQuery) {
        if (typeof mediaQuery.removeEventListener === 'function') {
          mediaQuery.removeEventListener('change', onDisplayModeChange);
        } else if (typeof mediaQuery.removeListener === 'function') {
          mediaQuery.removeListener(onDisplayModeChange);
        }
      }
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<boolean> => {
    const activePrompt = cachedDeferredPrompt ?? deferredPrompt;
    if (!activePrompt) {
      return false;
    }

    try {
      await activePrompt.prompt();
      const choice = await activePrompt.userChoice;
      cachedDeferredPrompt = null;
      setDeferredPrompt(null);
      if (choice.outcome === 'accepted') {
        setIsStandalone(true);
        return true;
      }
      return false;
    } catch {
      cachedDeferredPrompt = null;
      setDeferredPrompt(null);
      return false;
    }
  }, [deferredPrompt]);

  const isSecureContext =
    typeof window === 'undefined' ? true : Boolean(window.isSecureContext);

  return {
    isStandalone,
    isIos,
    isSecureContext,
    canPromptInstall: !isStandalone && deferredPrompt !== null,
    promptInstall,
  };
}
