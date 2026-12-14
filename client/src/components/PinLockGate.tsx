import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Fingerprint, Monitor, Moon, Sun } from 'lucide-react';
import { ApiError, api } from '../api/client';
import { useApp } from '../context/AppContext';
import { SegmentedControl } from './ui';

function formatRateLimitError(err: ApiError): string {
  const details =
    err.details && typeof err.details === 'object'
      ? (err.details as Record<string, unknown>)
      : null;
  const retryAfter =
    details && typeof details.retryAfterSeconds === 'number' && details.retryAfterSeconds > 0
      ? Math.ceil(details.retryAfterSeconds)
      : null;

  if (retryAfter !== null) {
    if (retryAfter >= 60) {
      const minutes = Math.ceil(retryAfter / 60);
      return `Too many failed sign-in attempts. Please wait ${minutes} ${
        minutes === 1 ? 'minute' : 'minutes'
      } before trying again.`;
    }
    return `Too many failed sign-in attempts. Please wait ${retryAfter} seconds before trying again.`;
  }

  return err.message || 'Too many failed attempts. Please wait a few minutes before trying again.';
}

type GateMode = 'login' | 'register' | 'recover' | 'legacy';

export function PinLockGate() {
  const {
    systemStatus,
    authMode,
    authBootstrapRequired,
    multiUserEnabled,
    profiles,
    unlockPin,
    loginUser,
    loginWithPasskey,
    registerUser,
    enterDemo,
    refreshAll,
    theme,
    toggleTheme,
    notify,
  } = useApp();

  const isCloud = authMode === 'cloud';
  const [gateMode, setGateMode] = useState<GateMode>(() =>
    multiUserEnabled ? 'login' : !authBootstrapRequired ? 'register' : 'legacy',
  );
  const effectiveMode: GateMode =
    multiUserEnabled && gateMode === 'legacy' ? 'login' : gateMode;

  const [username, setUsername] = useState(() => {
    try {
      return localStorage.getItem('meridian_last_username') ?? '';
    } catch {
      return '';
    }
  });
  const [displayName, setDisplayName] = useState('');
  const [recoveryPhone, setRecoveryPhone] = useState('');
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [recoverIdentifier, setRecoverIdentifier] = useState('');
  const [recoveredMatches, setRecoveredMatches] = useState<
    Array<{ username: string; displayName: string }>
  >([]);
  const [pin, setPin] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [biometricSubmitting, setBiometricSubmitting] = useState(false);
  const [demoSubmitting, setDemoSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleEnterDemo = async () => {
    setDemoSubmitting(true);
    setError(null);
    try {
      await enterDemo();
      notify('Exploring Demo View (sample banking & brokerage data)', 'info');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to enter demo mode right now.');
    } finally {
      setDemoSubmitting(false);
    }
  };

  const supportsBiometrics =
    typeof window !== 'undefined' && typeof window.PublicKeyCredential !== 'undefined';

  const trustedUserIds = useMemo(
    () => new Set(systemStatus?.trustedUserIds ?? []),
    [systemStatus?.trustedUserIds],
  );

  const matchedProfile = useMemo(() => {
    const trimmed = username.trim().toLowerCase();
    if (!trimmed) return undefined;
    return profiles.find((p) => p.username.toLowerCase() === trimmed);
  }, [profiles, username]);

  const isProfileTrusted = Boolean(matchedProfile && trustedUserIds.has(matchedProfile.id));
  const hasAnyTrustedPasskeyProfile = useMemo(
    () => profiles.some((p) => p.hasPasskey && trustedUserIds.has(p.id)),
    [profiles, trustedUserIds],
  );
  const canShowBiometricButton =
    supportsBiometrics &&
    (matchedProfile ? Boolean(matchedProfile.hasPasskey && isProfileTrusted) : hasAnyTrustedPasskeyProfile);

  const autoPromptedRef = useRef<boolean>(false);

  const handleBiometricSignIn = useCallback(
    async (overrideUsername?: string, options?: { silent?: boolean }) => {
      const targetUser = (overrideUsername ?? username).trim() || undefined;
      setBiometricSubmitting(true);
      if (!options?.silent) setError(null);
      try {
        await loginWithPasskey(targetUser);
        if (targetUser) {
          try {
            localStorage.setItem('meridian_last_username', targetUser);
          } catch {
            // ignore
          }
        }
        notify('Signed in with biometrics', 'success');
      } catch (err) {
        if (options?.silent) {
          // Silently ignore cancellation or browser gesture blocks on automatic prompt
          return;
        }
        if (err instanceof Error && err.name === 'NotAllowedError') {
          setError('Biometric verification was cancelled.');
        } else if (err instanceof ApiError && err.status === 429) {
          setError(formatRateLimitError(err));
        } else {
          setError(
            err instanceof Error
              ? err.message
              : 'Unable to sign in with Face ID or fingerprint.',
          );
        }
      } finally {
        setBiometricSubmitting(false);
      }
    },
    [loginWithPasskey, notify, username],
  );

  useEffect(() => {
    if (autoPromptedRef.current) return;
    if (effectiveMode !== 'login' || !supportsBiometrics) return;
    if (!matchedProfile?.hasPasskey || !isProfileTrusted) return;
    autoPromptedRef.current = true;
    void handleBiometricSignIn(matchedProfile.username, { silent: true });
  }, [effectiveMode, handleBiometricSignIn, isProfileTrusted, matchedProfile, supportsBiometrics]);

  const minUserPasswordLen = isCloud ? 6 : 4;

  const handleBootstrapSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = pin.trim();
    if (trimmed.length < 10) {
      setError('Password must be at least 10 characters.');
      return;
    }
    if (pin !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      await api.system.setPin({ pin: trimmed });
      setPin('');
      setConfirmPassword('');
      await refreshAll();
      notify('Cloud password saved and vault unlocked', 'success');
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setError(formatRateLimitError(err));
      } else {
        setError(err instanceof Error ? err.message : 'Unable to save password right now.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnlockSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = pin.trim();
    if (!trimmed) {
      setError(isCloud ? 'Enter your password.' : 'Enter your local vault PIN.');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const unlocked = await unlockPin(trimmed);
      if (!unlocked) {
        setError(
          isCloud ? 'Incorrect password. Please try again.' : 'Incorrect PIN. Please try again.',
        );
        setPin('');
      } else {
        notify(isCloud ? 'Signed in to Meridian' : 'Vault unlocked', 'success');
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setError(formatRateLimitError(err));
      } else {
        setError(
          err instanceof Error
            ? err.message
            : isCloud
              ? 'Unable to sign in right now.'
              : 'Unable to verify PIN right now.',
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleUserLoginSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedUsername = username.trim();
    const trimmedPassword = pin.trim();
    if (!trimmedUsername) {
      setError('Enter your username or first name.');
      return;
    }
    if (isCloud && !trimmedPassword) {
      setError('Enter your password or PIN.');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const ok = await loginUser(trimmedUsername, trimmedPassword);
      if (!ok) {
        setError('Incorrect username or password. Please try again.');
        setPin('');
      } else {
        try {
          localStorage.setItem('meridian_last_username', trimmedUsername);
        } catch {
          // ignore
        }
        notify(`Welcome back, ${trimmedUsername}`, 'success');
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setError(formatRateLimitError(err));
      } else {
        setError(err instanceof Error ? err.message : 'Unable to sign in right now.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegisterSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedUsername = username.trim();
    const trimmedPassword = pin.trim();
    if (!trimmedUsername) {
      setError('Enter a username (e.g. your first name).');
      return;
    }
    if (isCloud || trimmedPassword.length > 0) {
      if (trimmedPassword.length < minUserPasswordLen) {
        setError(`Password must be at least ${minUserPasswordLen} characters.`);
        return;
      }
      if (pin !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    }

    setSubmitting(true);
    setError(null);

    try {
      await registerUser(
        trimmedUsername,
        trimmedPassword,
        displayName.trim() || undefined,
        recoveryPhone.trim() || undefined,
        recoveryEmail.trim() || undefined,
      );
      try {
        localStorage.setItem('meridian_last_username', trimmedUsername);
      } catch {
        // ignore
      }
      setPin('');
      setConfirmPassword('');
      setRecoveryPhone('');
      setRecoveryEmail('');
      notify(`Profile "${displayName.trim() || trimmedUsername}" created`, 'success');
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setError(formatRateLimitError(err));
      } else {
        setError(err instanceof Error ? err.message : 'Unable to create profile right now.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecoverUsernameSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = recoverIdentifier.trim();
    if (!trimmed) {
      setError('Enter your phone number or email address.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setRecoveredMatches([]);

    try {
      const res = await api.system.recoverUsername({ identifier: trimmed });
      setRecoveredMatches(res.matches);
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setError(formatRateLimitError(err));
      } else {
        setError(
          err instanceof Error
            ? err.message
            : 'No profile matched that phone number or email address.',
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const switchMode = (next: GateMode) => {
    setGateMode(next);
    setError(null);
    setPin('');
    setConfirmPassword('');
    setRecoveredMatches([]);
  };

  return (
    <div className="pin-gate">
      <div
        style={{
          position: 'fixed',
          top: 'calc(18px + env(safe-area-inset-top, 0px))',
          right: 'calc(20px + env(safe-area-inset-right, 0px))',
        }}
      >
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
      </div>

      <div className="pin-card">
        <div className="pin-card-header">
          <h1 className="font-display" style={{ fontSize: '1.625rem', lineHeight: 1.15 }}>
            {effectiveMode === 'register'
              ? 'Create your Meridian profile'
              : effectiveMode === 'login'
                ? 'Sign in to Meridian'
                : authBootstrapRequired
                  ? 'Set your cloud password'
                  : isCloud
                    ? 'Sign in to Meridian'
                    : 'Unlock Meridian'}
          </h1>

          <p className="text-secondary" style={{ fontSize: '0.875rem' }}>
            {effectiveMode === 'register'
              ? 'Pick a simple username (like your first name), no email required. Your bank connections and dashboard stay private to you.'
              : effectiveMode === 'login'
                ? 'Sign in with your username to access your personal accounts, bank connections, and dashboard.'
                : authBootstrapRequired
                  ? 'Create a strong owner password (minimum 10 characters) before accessing this cloud ledger.'
                  : isCloud
                    ? 'Enter your owner password to decrypt and access your personal wealth ledger.'
                    : 'Enter your PIN to decrypt and access your local Canadian wealth ledger.'}
          </p>
        </div>

        {(multiUserEnabled || effectiveMode === 'register') && (
          <div style={{ marginBottom: 16 }}>
            <SegmentedControl
              ariaLabel="Authentication mode"
              value={effectiveMode === 'register' ? 'register' : 'login'}
              onChange={(val) => {
                if (!submitting) switchMode(val);
              }}
              options={[
                { value: 'login', label: 'Sign In' },
                { value: 'register', label: 'Create Profile' },
              ]}
            />
          </div>
        )}

        {effectiveMode === 'login' ? (
          <form onSubmit={handleUserLoginSubmit} className="stack-md">
            {profiles.length > 0 && (
              <div className="field">
                <span className="field-label">Profiles</span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {profiles.map((p) => {
                    const selected = username.trim().toLowerCase() === p.username.toLowerCase();
                    const chipBiometricReady = Boolean(
                      p.hasPasskey && supportsBiometrics && trustedUserIds.has(p.id),
                    );
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={`btn btn-sm ${selected ? 'btn-primary' : 'btn-secondary'}`}
                        style={{ gap: 5 }}
                        onClick={() => {
                          setUsername(p.username);
                          if (error) setError(null);
                          if (chipBiometricReady) {
                            void handleBiometricSignIn(p.username);
                          }
                        }}
                        disabled={submitting || biometricSubmitting}
                      >
                        {chipBiometricReady ? <Fingerprint size={13} /> : null}
                        <span>{p.displayName}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="field">
              <label htmlFor="meridian-login-username" className="field-label">
                Username
              </label>
              <input
                id="meridian-login-username"
                type="text"
                autoComplete="username"
                autoFocus
                className="input"
                placeholder="e.g. Jay, Sarah, Mom"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  if (error) setError(null);
                }}
                disabled={submitting}
              />
            </div>

            <div className="field">
              <label htmlFor="meridian-login-password" className="field-label">
                {isCloud || !isProfileTrusted ? 'Password / PIN' : 'Password / PIN (leave blank if none)'}
              </label>
              <input
                id="meridian-login-password"
                type="password"
                autoComplete="current-password"
                className="input"
                placeholder={
                  isCloud || !isProfileTrusted
                    ? 'Enter your password or PIN'
                    : 'Optional: leave blank for username-only'
                }
                value={pin}
                onChange={(e) => {
                  setPin(e.target.value);
                  if (error) setError(null);
                }}
                disabled={submitting}
              />
              {!isProfileTrusted && matchedProfile?.hasPasskey ? (
                <span className="field-hint">
                  First sign-in on a new device requires your password.
                </span>
              ) : null}
              {error ? (
                <span className="field-error" role="alert">
                  {error}
                </span>
              ) : null}
            </div>

            <button
              type="submit"
              className="btn btn-primary btn-lg"
              style={{ width: '100%' }}
              disabled={submitting || biometricSubmitting}
            >
              {submitting ? 'Signing in…' : 'Sign In'}
            </button>

            {canShowBiometricButton && (
              <button
                type="button"
                className="btn btn-secondary btn-lg"
                style={{ width: '100%', gap: 8 }}
                onClick={() => void handleBiometricSignIn()}
                disabled={submitting || biometricSubmitting}
              >
                <Fingerprint size={18} />
                <span>
                  {biometricSubmitting
                    ? 'Waiting for Face ID / Fingerprint…'
                    : 'Sign in with Face ID / Fingerprint'}
                </span>
              </button>
            )}

            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ width: '100%' }}
              onClick={() => switchMode('recover')}
              disabled={submitting}
            >
              Forgot username? Look up by phone or email
            </button>
          </form>
        ) : effectiveMode === 'register' ? (
          <form onSubmit={handleRegisterSubmit} className="stack-md">
            <div className="field">
              <label htmlFor="meridian-register-username" className="field-label">
                Username (no email needed)
              </label>
              <input
                id="meridian-register-username"
                type="text"
                autoComplete="username"
                autoFocus
                maxLength={40}
                className="input"
                placeholder="e.g. Sarah"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  if (error) setError(null);
                }}
                disabled={submitting}
              />
            </div>

            <div className="field">
              <label htmlFor="meridian-register-displayname" className="field-label">
                Display Name (optional)
              </label>
              <input
                id="meridian-register-displayname"
                type="text"
                maxLength={60}
                className="input"
                placeholder="Defaults to your username"
                value={displayName}
                onChange={(e) => {
                  setDisplayName(e.target.value);
                  if (error) setError(null);
                }}
                disabled={submitting}
              />
            </div>

            <div className="field">
              <label htmlFor="meridian-register-password" className="field-label">
                {isCloud
                  ? `Password / PIN (min ${minUserPasswordLen} characters)`
                  : 'Password / PIN (optional)'}
              </label>
              <input
                id="meridian-register-password"
                type="password"
                autoComplete="new-password"
                minLength={isCloud ? minUserPasswordLen : undefined}
                className="input"
                placeholder={
                  isCloud
                    ? `At least ${minUserPasswordLen} characters`
                    : 'Optional: leave blank to sign in with just username'
                }
                value={pin}
                onChange={(e) => {
                  setPin(e.target.value);
                  if (error) setError(null);
                }}
                disabled={submitting}
              />
            </div>

            {(isCloud || pin.length > 0) && (
              <div className="field">
                <label htmlFor="meridian-register-confirm" className="field-label">
                  Confirm Password / PIN
                </label>
                <input
                  id="meridian-register-confirm"
                  type="password"
                  autoComplete="new-password"
                  minLength={isCloud ? minUserPasswordLen : undefined}
                  className="input"
                  placeholder="Re-enter password"
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    if (error) setError(null);
                  }}
                  disabled={submitting}
                />
              </div>
            )}
            <div className="field">
              <label htmlFor="meridian-register-phone" className="field-label">
                Recovery Phone (optional, for username lookup)
              </label>
              <input
                id="meridian-register-phone"
                type="tel"
                autoComplete="tel"
                className="input"
                placeholder="e.g. (514) 555-1234"
                value={recoveryPhone}
                onChange={(e) => {
                  setRecoveryPhone(e.target.value);
                  if (error) setError(null);
                }}
                disabled={submitting}
              />
            </div>

            <div className="field">
              <label htmlFor="meridian-register-email" className="field-label">
                Recovery Email (optional, for username lookup)
              </label>
              <input
                id="meridian-register-email"
                type="email"
                autoComplete="email"
                className="input"
                placeholder="e.g. jay@email.com"
                value={recoveryEmail}
                onChange={(e) => {
                  setRecoveryEmail(e.target.value);
                  if (error) setError(null);
                }}
                disabled={submitting}
              />
            </div>

            {error ? (
              <span className="field-error" role="alert">
                {error}
              </span>
            ) : null}

            <button
              type="submit"
              className="btn btn-primary btn-lg"
              style={{ width: '100%' }}
              disabled={submitting}
            >
              {submitting ? 'Creating Profile…' : 'Create Profile & Sign In'}
            </button>

            {!multiUserEnabled && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ width: '100%' }}
                onClick={() => switchMode('legacy')}
                disabled={submitting}
              >
                Back to single-user unlock
              </button>
            )}
          </form>
        ) : effectiveMode === 'recover' ? (
          <form onSubmit={handleRecoverUsernameSubmit} className="stack-md">
            <div className="field">
              <label htmlFor="meridian-recover-identifier" className="field-label">
                Phone Number or Email Address
              </label>
              <input
                id="meridian-recover-identifier"
                type="text"
                autoFocus
                className="input"
                placeholder="e.g. (514) 555-1234 or jay@email.com"
                value={recoverIdentifier}
                onChange={(e) => {
                  setRecoverIdentifier(e.target.value);
                  if (error) setError(null);
                }}
                disabled={submitting}
              />
              {error ? (
                <span className="field-error" role="alert">
                  {error}
                </span>
              ) : null}
            </div>

            {recoveredMatches.length > 0 && (
              <div
                className="stack-sm"
                style={{
                  padding: '12px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-subtle)',
                  border: '1px solid var(--border-hairline)',
                }}
              >
                <span className="field-label">Matching Profile{recoveredMatches.length > 1 ? 's' : ''}</span>
                {recoveredMatches.map((m) => (
                  <div key={m.username} className="row-between">
                    <div>
                      <div style={{ fontWeight: 600 }}>{m.username}</div>
                      {m.displayName !== m.username && (
                        <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                          {m.displayName}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setUsername(m.username);
                        try {
                          localStorage.setItem('meridian_last_username', m.username);
                        } catch {
                          // ignore
                        }
                        switchMode('login');
                      }}
                    >
                      Use This Username
                    </button>
                  </div>
                ))}
              </div>
            )}

            <button
              type="submit"
              className="btn btn-primary btn-lg"
              style={{ width: '100%' }}
              disabled={submitting}
            >
              {submitting ? 'Looking up…' : 'Find My Username'}
            </button>

            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ width: '100%' }}
              onClick={() => switchMode('login')}
              disabled={submitting}
            >
              Back to Sign In
            </button>
          </form>
        ) : authBootstrapRequired ? (
          <form onSubmit={handleBootstrapSubmit} className="stack-md">
            <div className="field">
              <label htmlFor="meridian-bootstrap-password" className="field-label">
                Owner Password (min 10 characters)
              </label>
              <input
                id="meridian-bootstrap-password"
                type="password"
                inputMode="text"
                autoComplete="new-password"
                autoFocus
                minLength={10}
                className="input"
                placeholder="At least 10 characters"
                value={pin}
                onChange={(e) => {
                  setPin(e.target.value);
                  if (error) setError(null);
                }}
                disabled={submitting}
              />
            </div>

            <div className="field">
              <label htmlFor="meridian-bootstrap-confirm" className="field-label">
                Confirm Password
              </label>
              <input
                id="meridian-bootstrap-confirm"
                type="password"
                inputMode="text"
                autoComplete="new-password"
                minLength={10}
                className="input"
                placeholder="Re-enter password"
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (error) setError(null);
                }}
                disabled={submitting}
              />
              {error ? (
                <span className="field-error" role="alert">
                  {error}
                </span>
              ) : (
                <span className="field-hint">
                  Stored hashed via scrypt. Gates all API routes via Secure HttpOnly cookie.
                </span>
              )}
            </div>

            <button
              type="submit"
              className="btn btn-primary btn-lg"
              style={{ width: '100%' }}
              disabled={submitting}
            >
              {submitting ? 'Saving Password…' : 'Set Password & Unlock'}
            </button>

            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ width: '100%' }}
              onClick={() => switchMode('register')}
              disabled={submitting}
            >
              Or create individual user profiles instead
            </button>
          </form>
        ) : (
          <form onSubmit={handleUnlockSubmit} className="stack-md">
            <div className="field">
              <label htmlFor="meridian-pin-input" className="field-label">
                {isCloud ? 'Password' : 'Vault PIN'}
              </label>
              <input
                id="meridian-pin-input"
                type="password"
                inputMode={isCloud ? 'text' : 'numeric'}
                autoComplete="current-password"
                autoFocus
                className={isCloud ? 'input' : 'input pin-input'}
                placeholder={isCloud ? 'Enter your password' : '••••'}
                value={pin}
                onChange={(e) => {
                  setPin(e.target.value);
                  if (error) setError(null);
                }}
                disabled={submitting}
              />
              {error ? (
                <span className="field-error" role="alert">
                  {error}
                </span>
              ) : null}
            </div>

            <button
              type="submit"
              className="btn btn-primary btn-lg"
              style={{ width: '100%' }}
              disabled={submitting}
            >
              {submitting
                ? isCloud
                  ? 'Signing in…'
                  : 'Verifying…'
                : isCloud
                  ? 'Sign In'
                  : 'Unlock Meridian'}
            </button>

            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ width: '100%' }}
              onClick={() => switchMode('register')}
              disabled={submitting}
            >
              Create a user profile (multi-user)
            </button>
          </form>
        )}

        <div
          style={{
            marginTop: 18,
            paddingTop: 14,
            borderTop: '1px solid var(--border-hairline)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            textAlign: 'center',
          }}
        >
          <span className="text-muted" style={{ fontSize: '0.78125rem' }}>
            Want to look around first without signing in?
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            style={{ width: '100%' }}
            onClick={() => {
              void handleEnterDemo();
            }}
            disabled={submitting || biometricSubmitting || demoSubmitting}
          >
            {demoSubmitting ? 'Opening Demo View…' : 'Try Demo View'}
          </button>
        </div>
      </div>
    </div>
  );
}
