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

let cachedDeferredPrompt: BeforeInstallPromptEvent | null = null;
let serviceWorkerRegistered = false;
const promptListeners = new Set<() => void>();

function notifyPromptListeners(): void {
  for (const listener of promptListeners) {
    listener();
  }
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

  const register = () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // Ignore registration failures in restricted/insecure contexts
    });
  };

  if (document.readyState === 'complete') {
    register();
  } else {
    window.addEventListener('load', register, { once: true });
  }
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
