import { useState, type FormEvent } from 'react';
import { Compass, Lock, Moon, Sun } from 'lucide-react';
import { useApp } from '../context/AppContext';

export function PinLockGate() {
  const { unlockPin, theme, toggleTheme, notify } = useApp();
  const [pin, setPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = pin.trim();
    if (!trimmed) {
      setError('Enter your local vault PIN.');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const unlocked = await unlockPin(trimmed);
      if (!unlocked) {
        setError('Incorrect PIN. Please try again.');
        setPin('');
      } else {
        notify('Vault unlocked', 'success');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify PIN right now.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="pin-gate">
      <div style={{ position: 'fixed', top: 18, right: 20 }}>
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
            <Lock size={20} strokeWidth={1.8} />
          </div>

          <h1 className="font-display" style={{ fontSize: '1.5rem', lineHeight: 1.2 }}>
            Local Vault Locked
          </h1>

          <p className="text-secondary" style={{ fontSize: '0.875rem' }}>
            Enter your PIN to decrypt and access your local Canadian wealth ledger.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="stack-md">
          <div className="field">
            <label htmlFor="meridian-pin-input" className="field-label">
              Vault PIN
            </label>
            <input
              id="meridian-pin-input"
              type="password"
              inputMode="numeric"
              autoComplete="current-password"
              autoFocus
              className="input pin-input"
              placeholder="••••"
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
            {submitting ? 'Verifying…' : 'Unlock Meridian'}
          </button>
        </form>
      </div>
    </div>
  );
}
