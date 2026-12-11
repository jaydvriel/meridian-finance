import { useState, type FormEvent } from 'react';
import { Compass, Lock, Moon, ShieldCheck, Sun } from 'lucide-react';
import { ApiError, api } from '../api/client';
import { useApp } from '../context/AppContext';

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

export function PinLockGate() {
  const { authMode, authBootstrapRequired, unlockPin, refreshAll, theme, toggleTheme, notify } =
    useApp();

  const [pin, setPin] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isCloud = authMode === 'cloud';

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
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
        </button>
      </div>

      <div className="pin-card">
        <div className="pin-card-header">
          <div className="row-sm" style={{ color: 'var(--text-muted)', marginBottom: 4 }}>
            <Compass size={16} />
            <span className="micro-label" style={{ letterSpacing: '0.1em' }}>
              Meridian
            </span>
          </div>

          <div className="pin-lock-emblem" aria-hidden="true">
            {authBootstrapRequired ? (
              <ShieldCheck size={20} strokeWidth={1.8} />
            ) : (
              <Lock size={20} strokeWidth={1.8} />
            )}
          </div>

          <h1 className="font-display" style={{ fontSize: '1.5rem', lineHeight: 1.2 }}>
            {authBootstrapRequired
              ? 'Set Your Cloud Password'
              : isCloud
                ? 'Sign In to Meridian'
                : 'Local Vault Locked'}
          </h1>

          <p className="text-secondary" style={{ fontSize: '0.875rem' }}>
            {authBootstrapRequired
              ? 'Create a strong owner password (minimum 10 characters) before accessing this cloud ledger.'
              : isCloud
                ? 'Enter your owner password to decrypt and access your personal wealth ledger.'
                : 'Enter your PIN to decrypt and access your local Canadian wealth ledger.'}
          </p>
        </div>

        {authBootstrapRequired ? (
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
          </form>
        )}
      </div>
    </div>
  );
}
