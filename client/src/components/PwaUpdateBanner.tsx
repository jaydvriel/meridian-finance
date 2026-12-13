import { Download } from 'lucide-react';
import { usePwaUpdate } from '../utils/pwa';

export function PwaUpdateBanner() {
  const { updateAvailable, installingUpdate, applyUpdate, dismissUpdate } = usePwaUpdate();

  if (!updateAvailable) {
    return null;
  }

  return (
    <aside
      className="pwa-update-banner"
      role="status"
      aria-live="polite"
      aria-label="App update available"
    >
      <div className="pwa-update-banner-info">
        <span className="pwa-update-banner-icon" aria-hidden="true">
          <Download size={16} strokeWidth={2} />
        </span>
        <div className="pwa-update-banner-text">
          <div className="pwa-update-banner-title">Update available</div>
          <div className="pwa-update-banner-subtitle">
            Updates in place and keeps your Home Screen position.
          </div>
        </div>
      </div>

      <div className="pwa-update-banner-actions">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={dismissUpdate}
          disabled={installingUpdate}
        >
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => {
            void applyUpdate();
          }}
          disabled={installingUpdate}
        >
          {installingUpdate ? 'Installing…' : 'Install'}
        </button>
      </div>
    </aside>
  );
}
