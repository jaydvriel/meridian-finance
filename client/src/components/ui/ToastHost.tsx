import { Link } from 'react-router-dom';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { useApp, type ToastItem, type ToastTone } from '../../context/AppContext';

export interface ToastMessage extends ToastItem {
  actionOnClick?: () => void;
}

function ToastIcon({ tone }: { tone: ToastTone }) {
  const className = `toast-icon toast-icon--${tone}`;
  switch (tone) {
    case 'success':
      return <CheckCircle2 size={18} className={className} />;
    case 'error':
      return <AlertCircle size={18} className={className} />;
    case 'warning':
      return <AlertTriangle size={18} className={className} />;
    case 'info':
    default:
      return <Info size={18} className={className} />;
  }
}

export function ToastHost() {
  const { toasts, dismissToast } = useApp();

  if (toasts.length === 0) return null;

  return (
    <div className="toast-host" role="region" aria-label="Notifications" aria-live="polite">
      {toasts.map((rawToast) => {
        const toast = rawToast as ToastMessage;
        return (
          <div
            key={toast.id}
            className={`toast-item toast-item--${toast.tone}${toast.dismissing ? ' is-closing' : ''}`}
            role="status"
          >
            <ToastIcon tone={toast.tone} />
            <div className="toast-content">
              {toast.title ? <div className="toast-title">{toast.title}</div> : null}
              <div className="toast-message">{toast.message}</div>
              {toast.actionLabel && toast.actionTo ? (
                <Link
                  to={toast.actionTo}
                  className="toast-action-link"
                  onClick={() => {
                    toast.actionOnClick?.();
                    dismissToast(toast.id);
                  }}
                >
                  {toast.actionLabel}
                </Link>
              ) : toast.actionLabel && toast.actionOnClick ? (
                <button
                  type="button"
                  className="toast-action-link toast-action-btn"
                  onClick={() => {
                    toast.actionOnClick?.();
                    dismissToast(toast.id);
                  }}
                >
                  {toast.actionLabel}
                </button>
              ) : null}
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              onClick={() => dismissToast(toast.id)}
              aria-label="Dismiss notification"
            >
              <X size={15} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
