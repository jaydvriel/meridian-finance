import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Database,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LockOpen,
  Moon,
  RotateCcw,
  ShieldCheck,
  Sun,
  Upload,
} from 'lucide-react';
import type { BackupImportResponse, DemoResetResponse } from '@shared/types/api';
import type { BackupPayload, ThemeMode, Workspace } from '@shared/types/finance';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import {
  Modal,
  SegmentedControl,
  StatusBadge,
  type SegmentedOption,
} from '../components/ui';
import { formatDate } from '../utils/format';
import './SettingsPage.css';

function formatFxSource(source: string | undefined): string {
  switch (source) {
    case 'manual_override':
      return 'Manual Override';
    case 'bank_of_canada':
      return 'Bank of Canada (Auto)';
    case 'seed':
      return 'Default / Cached BoC Rate';
    default:
      return source || 'Automatic';
  }
}

export function SettingsPage() {
  const {
    systemStatus,
    workspace,
    theme,
    privacyBlur,
    fxRate,
    pinEnabled,
    switchWorkspace,
    toggleTheme,
    togglePrivacyBlur,
    refreshAll,
    notify,
  } = useApp();

  // Demo Reset State
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resettingDemo, setResettingDemo] = useState(false);
  const [resetReceipt, setResetReceipt] = useState<DemoResetResponse['counts'] | null>(null);

  // FX Rate Override State
  const [fxOverrideInput, setFxOverrideInput] = useState('');
  const [savingFx, setSavingFx] = useState(false);

  useEffect(() => {
    if (systemStatus?.fxOverride !== null && systemStatus?.fxOverride !== undefined) {
      setFxOverrideInput(String(systemStatus.fxOverride));
    } else {
      setFxOverrideInput('');
    }
  }, [systemStatus?.fxOverride]);

  // PIN Security State
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [currentPinForChange, setCurrentPinForChange] = useState('');
  const [disablePinInput, setDisablePinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [savingPin, setSavingPin] = useState(false);
  const [disablingPin, setDisablingPin] = useState(false);

  // Backup Export & Restore State
  const [exportWorkspace, setExportWorkspace] = useState<Workspace>(workspace);
  const [exportingJson, setExportingJson] = useState(false);

  const backupFileRef = useRef<HTMLInputElement | null>(null);
  const [parsedBackup, setParsedBackup] = useState<BackupPayload | null>(null);
  const [backupFileName, setBackupFileName] = useState('');
  const [backupParseError, setBackupParseError] = useState<string | null>(null);
  const [restoreTargetWs, setRestoreTargetWs] = useState<Workspace>(workspace);
  const [restoreMode, setRestoreMode] = useState<'replace' | 'merge'>('replace');
  const [confirmRestoreModalOpen, setConfirmRestoreModalOpen] = useState(false);
  const [importingBackup, setImportingBackup] = useState(false);
  const [restoreReceipt, setRestoreReceipt] = useState<BackupImportResponse | null>(null);

  useEffect(() => {
    setExportWorkspace(workspace);
    setRestoreTargetWs(workspace);
  }, [workspace]);

  const handleResetDemo = async () => {
    setResettingDemo(true);
    try {
      const res = await api.system.resetDemo();
      setResetReceipt(res.counts);
      setResetModalOpen(false);
      notify(
        `Demo workspace restored (${res.counts.accounts} accounts, ${res.counts.transactions} transactions, ${res.counts.holdings} holdings)`,
        'success',
      );
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to reset demo data', 'error');
    } finally {
      setResettingDemo(false);
    }
  };

  const handleSaveFxOverride = async (e: FormEvent) => {
    e.preventDefault();
    const num = Number(fxOverrideInput);
    if (!Number.isFinite(num) || num <= 0 || num > 100) {
      notify('Enter a valid USD/CAD rate between 0.01 and 100.', 'warning');
      return;
    }
    setSavingFx(true);
    try {
      await api.system.patchPreferences({ fxOverride: num });
      notify(`USD/CAD override set to ${num.toFixed(4)}`, 'success');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to update FX override', 'error');
    } finally {
      setSavingFx(false);
    }
  };

  const handleClearFxOverride = async () => {
    setSavingFx(true);
    try {
      await api.system.patchPreferences({ fxOverride: null });
      setFxOverrideInput('');
      notify('Cleared FX override — using automatic Bank of Canada rate', 'info');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to clear FX override', 'error');
    } finally {
      setSavingFx(false);
    }
  };

  const handleSetOrChangePin = async (e: FormEvent) => {
    e.preventDefault();
    setPinError(null);

    if (pinEnabled && !currentPinForChange.trim()) {
      setPinError('Enter your current PIN to set a new PIN.');
      return;
    }
    if (newPin.trim().length < 4) {
      setPinError('PIN must be at least 4 characters.');
      return;
    }
    if (newPin !== confirmPin) {
      setPinError('New PIN and confirmation do not match.');
      return;
    }

    setSavingPin(true);
    try {
      await api.system.setPin({
        pin: newPin.trim(),
        ...(pinEnabled ? { currentPin: currentPinForChange.trim() } : {}),
      });
      setNewPin('');
      setConfirmPin('');
      setCurrentPinForChange('');
      notify(pinEnabled ? 'Local vault PIN updated' : 'Local vault PIN lock enabled', 'success');
      await refreshAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to update PIN';
      setPinError(msg);
      notify(msg, 'error');
    } finally {
      setSavingPin(false);
    }
  };

  const handleDisablePin = async (e: FormEvent) => {
    e.preventDefault();
    setPinError(null);
    if (!disablePinInput.trim()) {
      setPinError('Enter your current PIN to disable local PIN lock.');
      return;
    }

    setDisablingPin(true);
    try {
      await api.system.disablePin({ pin: disablePinInput.trim() });
      setDisablePinInput('');
      notify('Local PIN lock disabled', 'info');
      await refreshAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to disable PIN';
      setPinError(msg);
      notify(msg, 'error');
    } finally {
      setDisablingPin(false);
    }
  };

  const handleExportJson = async () => {
    setExportingJson(true);
    try {
      const payload = await api.system.exportBackup(exportWorkspace);
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `meridian-backup-${exportWorkspace}-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      notify(`Exported ${exportWorkspace} JSON backup`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to export backup', 'error');
    } finally {
      setExportingJson(false);
    }
  };

  const handleSelectBackupFile = async (file: File) => {
    setBackupParseError(null);
    setRestoreReceipt(null);
    try {
      const text = await file.text();
      const raw = JSON.parse(text) as Partial<BackupPayload>;
      if (
        !raw ||
        raw.version !== 1 ||
        (raw.workspace !== 'demo' && raw.workspace !== 'live') ||
        !Array.isArray(raw.accounts)
      ) {
        setParsedBackup(null);
        setBackupFileName(file.name);
        setBackupParseError('Invalid Meridian backup file (expected version 1 JSON schema).');
        return;
      }
      setParsedBackup(raw as BackupPayload);
      setBackupFileName(file.name);
    } catch {
      setParsedBackup(null);
      setBackupFileName(file.name);
      setBackupParseError('Could not parse JSON backup file.');
    }
  };

  const executeBackupRestore = async () => {
    if (!parsedBackup) return;
    setImportingBackup(true);
    try {
      const res = await api.system.importBackup({
        payload: parsedBackup,
        targetWorkspace: restoreTargetWs,
        mode: restoreMode,
      });
      setRestoreReceipt(res);
      setConfirmRestoreModalOpen(false);
      notify(
        `Restored into ${res.workspace}: ${res.imported.accounts} accounts, ${res.imported.transactions} transactions, ${res.imported.holdings} holdings`,
        'success',
      );
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Backup restore failed', 'error');
    } finally {
      setImportingBackup(false);
    }
  };

  const handleRestoreClick = () => {
    if (!parsedBackup) return;
    if (restoreMode === 'replace') {
      setConfirmRestoreModalOpen(true);
    } else {
      void executeBackupRestore();
    }
  };

  const themeOptions: SegmentedOption<ThemeMode>[] = [
    { value: 'light', label: 'Light Editorial' },
    { value: 'dark', label: 'Dark Slate' },
  ];

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div className="page-header-copy">
          <h1 className="page-title">Settings &amp; Backup</h1>
          <p className="page-subtitle">
            Workspace isolation, appearance, USD/CAD FX override, local PIN lock, and portable
            backups.
          </p>
        </div>
      </div>

      <div className="grid-2">
        {/* Workspace Mode Card */}
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Workspace Mode</h2>
              <p className="card-subtitle">
                Keep sample NBC &amp; NBDB data cleanly separated from your personal ledger
              </p>
            </div>
            <StatusBadge
              tone={workspace === 'demo' ? 'warning' : 'positive'}
              dot
              label={workspace === 'demo' ? 'Demo Mode' : 'My Real Data'}
            />
          </div>

          <div className="card-body stack-md">
            <div className="settings-workspace-grid">
              <button
                type="button"
                className={`settings-workspace-card ${workspace === 'demo' ? 'is-active' : ''}`}
                onClick={() => void switchWorkspace('demo')}
              >
                <div className="row-between" style={{ width: '100%' }}>
                  <span className="settings-workspace-title">Demo Mode</span>
                  <span className="dot-indicator dot-indicator--warning" />
                </div>
                <span className="settings-workspace-desc">
                  12-month sample Canadian NBC &amp; NBDB dataset for exploring charts, budgets, and
                  rebalancing.
                </span>
              </button>

              <button
                type="button"
                className={`settings-workspace-card ${workspace === 'live' ? 'is-active' : ''}`}
                onClick={() => void switchWorkspace('live')}
              >
                <div className="row-between" style={{ width: '100%' }}>
                  <span className="settings-workspace-title">My Real Data</span>
                  <span className="dot-indicator dot-indicator--positive" />
                </div>
                <span className="settings-workspace-desc">
                  Clean personal workspace with 2026 CRA registered room defaults and Canadian
                  categorization rules.
                </span>
              </button>
            </div>

            <hr className="section-divider" />

            <div className="row-between row-wrap">
              <div className="stack-xs">
                <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>Reset Demo Workspace</span>
                <span className="text-secondary" style={{ fontSize: '0.8rem' }}>
                  Restores the 12-month sample dataset without touching My Real Data.
                </span>
              </div>

              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setResetModalOpen(true)}
              >
                <RotateCcw size={14} />
                <span>Reset Demo Data</span>
              </button>
            </div>

            {resetReceipt ? (
              <div className="settings-receipt-box">
                Demo dataset restored: <strong className="tabular-nums">{resetReceipt.accounts}</strong>{' '}
                accounts, <strong className="tabular-nums">{resetReceipt.transactions}</strong>{' '}
                transactions, and{' '}
                <strong className="tabular-nums">{resetReceipt.holdings}</strong> holdings.
              </div>
            ) : null}
          </div>
        </section>

        {/* Appearance, Privacy & FX Rate Card */}
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Appearance, Privacy &amp; FX</h2>
              <p className="card-subtitle">
                Theme preference, Privacy Blur default, and USD/CAD conversion rate
              </p>
            </div>
          </div>

          <div className="card-body stack-md">
            <div>
              <div className="settings-toggle-row">
                <div className="settings-toggle-copy">
                  <span className="settings-toggle-label">Color Theme</span>
                  <span className="settings-toggle-hint">
                    Persists across sessions in SQLite and pre-paint local cache.
                  </span>
                </div>
                <div className="row-sm">
                  {theme === 'dark' ? <Moon size={16} /> : <Sun size={16} />}
                  <SegmentedControl
                    size="sm"
                    ariaLabel="Theme selection"
                    options={themeOptions}
                    value={theme}
                    onChange={(next) => {
                      if (next !== theme) void toggleTheme();
                    }}
                  />
                </div>
              </div>

              <div className="settings-toggle-row">
                <div className="settings-toggle-copy">
                  <span className="settings-toggle-label">Privacy Blur Default</span>
                  <span className="settings-toggle-hint">
                    Blurs all dollar amounts across dashboards, tables, and charts.
                  </span>
                </div>
                <button
                  type="button"
                  className={`btn btn-sm ${privacyBlur ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => void togglePrivacyBlur()}
                  aria-pressed={privacyBlur}
                >
                  {privacyBlur ? <EyeOff size={14} /> : <Eye size={14} />}
                  <span>{privacyBlur ? 'Blur Active' : 'Amounts Visible'}</span>
                </button>
              </div>
            </div>

            <hr className="section-divider" />

            <form onSubmit={handleSaveFxOverride} className="stack-sm">
              <div className="row-between row-wrap">
                <span className="micro-label">USD / CAD FX Rate Override</span>
                <StatusBadge
                  tone={systemStatus?.fxOverride ? 'warning' : 'benchmark'}
                  label={`Active: ${fxRate.toFixed(4)} (${formatFxSource(systemStatus?.fxSource)})`}
                />
              </div>

              <div className="row row-wrap">
                <div className="input-group" style={{ flex: 1, minWidth: 200 }}>
                  <span className="input-group-addon">1 USD =</span>
                  <input
                    type="number"
                    step="0.0001"
                    min="0.01"
                    max="100"
                    className="input tabular-nums"
                    value={fxOverrideInput}
                    onChange={(e) => setFxOverrideInput(e.target.value)}
                    placeholder={`Auto (${fxRate.toFixed(4)})`}
                    aria-label="USD to CAD override rate"
                  />
                  <span className="input-group-addon">CAD</span>
                </div>

                <button type="submit" className="btn btn-primary btn-sm" disabled={savingFx}>
                  {savingFx ? 'Saving…' : 'Save Override'}
                </button>

                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void handleClearFxOverride()}
                  disabled={savingFx || systemStatus?.fxOverride === null}
                >
                  Use Auto BoC Rate
                </button>
              </div>

              <span className="field-hint">
                Leave empty or click &ldquo;Use Auto BoC Rate&rdquo; to track the automatic Bank of
                Canada daily exchange rate.
              </span>
            </form>
          </div>
        </section>

        {/* Local Security (PIN Lock) Card */}
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Local Security (PIN Lock)</h2>
              <p className="card-subtitle">
                Scrypt-hashed local PIN gating every API route via HttpOnly session cookie
              </p>
            </div>
            <StatusBadge
              tone={pinEnabled ? 'positive' : 'neutral'}
              dot
              label={pinEnabled ? 'PIN Enabled' : 'PIN Disabled'}
            />
          </div>

          <div className="card-body stack-md">
            <form onSubmit={handleSetOrChangePin} className="stack-sm">
              <div className="row-sm">
                <Lock size={15} className="text-secondary" />
                <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>
                  {pinEnabled ? 'Change Local PIN' : 'Enable Local PIN Lock'}
                </span>
              </div>

              {pinEnabled ? (
                <div className="field">
                  <label htmlFor="pin-current" className="field-label">
                    Current PIN
                  </label>
                  <input
                    id="pin-current"
                    type="password"
                    inputMode="numeric"
                    autoComplete="current-password"
                    className="input font-mono"
                    value={currentPinForChange}
                    onChange={(e) => {
                      setCurrentPinForChange(e.target.value);
                      if (pinError) setPinError(null);
                    }}
                    placeholder="Enter current PIN"
                  />
                </div>
              ) : null}

              <div className="grid-2">
                <div className="field">
                  <label htmlFor="pin-new" className="field-label">
                    {pinEnabled ? 'New PIN' : 'PIN (min 4 characters)'}
                  </label>
                  <input
                    id="pin-new"
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    className="input font-mono"
                    value={newPin}
                    onChange={(e) => {
                      setNewPin(e.target.value);
                      if (pinError) setPinError(null);
                    }}
                    placeholder="••••"
                  />
                </div>

                <div className="field">
                  <label htmlFor="pin-confirm" className="field-label">
                    Confirm PIN
                  </label>
                  <input
                    id="pin-confirm"
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    className="input font-mono"
                    value={confirmPin}
                    onChange={(e) => {
                      setConfirmPin(e.target.value);
                      if (pinError) setPinError(null);
                    }}
                    placeholder="••••"
                  />
                </div>
              </div>

              {pinError ? (
                <span className="field-error" role="alert">
                  {pinError}
                </span>
              ) : null}

              <div className="row-between row-wrap">
                <span className="field-hint">Minimum 4 characters. Stored hashed via scrypt.</span>
                <button type="submit" className="btn btn-primary btn-sm" disabled={savingPin}>
                  <ShieldCheck size={14} />
                  <span>
                    {savingPin ? 'Saving…' : pinEnabled ? 'Update PIN' : 'Set PIN Lock'}
                  </span>
                </button>
              </div>
            </form>

            {pinEnabled ? (
              <>
                <hr className="section-divider" />

                <form onSubmit={handleDisablePin} className="stack-sm">
                  <div className="row-sm">
                    <LockOpen size={15} className="text-secondary" />
                    <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>Disable PIN Lock</span>
                  </div>

                  <div className="row row-wrap">
                    <input
                      type="password"
                      inputMode="numeric"
                      className="input input-sm font-mono"
                      style={{ flex: 1, minWidth: 160 }}
                      value={disablePinInput}
                      onChange={(e) => {
                        setDisablePinInput(e.target.value);
                        if (pinError) setPinError(null);
                      }}
                      placeholder="Current PIN to disable"
                      aria-label="Current PIN to disable lock"
                    />
                    <button
                      type="submit"
                      className="btn btn-danger btn-sm"
                      disabled={disablingPin}
                    >
                      <KeyRound size={14} />
                      <span>{disablingPin ? 'Disabling…' : 'Disable PIN'}</span>
                    </button>
                  </div>
                </form>
              </>
            ) : null}
          </div>
        </section>

        {/* Backups & Portability Card */}
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Backups &amp; Portability</h2>
              <p className="card-subtitle">
                JSON export/restore and consistent SQLite database snapshots
              </p>
            </div>
          </div>

          <div className="card-body stack-md">
            {/* JSON Export + Raw SQLite */}
            <div className="stack-sm">
              <span className="micro-label">Export Local Ledger</span>
              <div className="row row-wrap">
                <select
                  aria-label="Workspace to export"
                  className="select select-sm"
                  style={{ width: 170 }}
                  value={exportWorkspace}
                  onChange={(e) => setExportWorkspace(e.target.value as Workspace)}
                >
                  <option value="live">My Real Data (live)</option>
                  <option value="demo">Demo Mode (demo)</option>
                </select>

                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void handleExportJson()}
                  disabled={exportingJson}
                >
                  <Download size={14} />
                  <span>{exportingJson ? 'Exporting…' : 'Export JSON Backup'}</span>
                </button>

                <a
                  href={api.system.sqliteBackupUrl()}
                  download="meridian-backup.sqlite"
                  className="btn btn-secondary btn-sm"
                >
                  <Database size={14} />
                  <span>Download Raw SQLite</span>
                </a>
              </div>
            </div>

            <hr className="section-divider" />

            {/* JSON Restore */}
            <div className="stack-sm">
              <span className="micro-label">Restore from JSON Backup</span>

              <input
                ref={backupFileRef}
                type="file"
                accept=".json,application/json"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleSelectBackupFile(file);
                }}
              />

              <div className="row row-wrap">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => backupFileRef.current?.click()}
                >
                  <Upload size={14} />
                  <span>{backupFileName ? 'Choose Different JSON…' : 'Upload JSON Backup…'}</span>
                </button>
                {backupFileName ? (
                  <span className="text-secondary font-mono" style={{ fontSize: '0.78rem' }}>
                    {backupFileName}
                  </span>
                ) : null}
              </div>

              {backupParseError ? (
                <span className="field-error" role="alert">
                  {backupParseError}
                </span>
              ) : null}

              {parsedBackup ? (
                <div className="settings-backup-summary stack-sm">
                  <div className="row-between row-wrap">
                    <span style={{ fontWeight: 600 }}>
                      Backup from {parsedBackup.workspace === 'live' ? 'My Real Data' : 'Demo Mode'}
                    </span>
                    <span className="text-muted" style={{ fontSize: '0.75rem' }}>
                      Exported {formatDate(parsedBackup.exportedAt, 'medium')}
                    </span>
                  </div>

                  <div className="text-secondary tabular-nums" style={{ fontSize: '0.8rem' }}>
                    {parsedBackup.accounts.length} accounts · {parsedBackup.transactions.length}{' '}
                    transactions · {parsedBackup.holdings.length} holdings
                  </div>

                  <div className="grid-2">
                    <div className="field">
                      <label htmlFor="restore-target-ws" className="field-label">
                        Target Workspace
                      </label>
                      <select
                        id="restore-target-ws"
                        className="select select-sm"
                        value={restoreTargetWs}
                        onChange={(e) => setRestoreTargetWs(e.target.value as Workspace)}
                      >
                        <option value="live">My Real Data (live)</option>
                        <option value="demo">Demo Mode (demo)</option>
                      </select>
                    </div>

                    <div className="field">
                      <label htmlFor="restore-mode" className="field-label">
                        Import Mode
                      </label>
                      <select
                        id="restore-mode"
                        className="select select-sm"
                        value={restoreMode}
                        onChange={(e) => setRestoreMode(e.target.value as 'replace' | 'merge')}
                      >
                        <option value="replace">Replace target workspace</option>
                        <option value="merge">Merge / upsert rows</option>
                      </select>
                    </div>
                  </div>

                  <div className="row-between row-wrap">
                    <span className="field-hint">
                      {restoreMode === 'replace'
                        ? 'Clears existing target workspace data before restoring.'
                        : 'Preserves existing rows and merges matching records.'}
                    </span>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={handleRestoreClick}
                      disabled={importingBackup}
                    >
                      {importingBackup ? 'Restoring…' : 'Restore Backup'}
                    </button>
                  </div>
                </div>
              ) : null}

              {restoreReceipt ? (
                <div className="settings-receipt-box">
                  Restored into <strong>{restoreReceipt.workspace}</strong>:{' '}
                  <strong className="tabular-nums">{restoreReceipt.imported.accounts}</strong>{' '}
                  accounts,{' '}
                  <strong className="tabular-nums">{restoreReceipt.imported.transactions}</strong>{' '}
                  transactions,{' '}
                  <strong className="tabular-nums">{restoreReceipt.imported.holdings}</strong>{' '}
                  holdings.
                </div>
              ) : null}
            </div>
          </div>
        </section>
      </div>

      {/* Reset Demo Confirmation Modal */}
      <Modal
        open={resetModalOpen}
        onClose={() => setResetModalOpen(false)}
        title="Reset Demo Data"
        subtitle="Re-seed the 12-month sample National Bank & NBDB ledger."
        size="sm"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setResetModalOpen(false)}
              disabled={resettingDemo}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => void handleResetDemo()}
              disabled={resettingDemo}
            >
              {resettingDemo ? 'Resetting…' : 'Reset Demo Workspace'}
            </button>
          </>
        }
      >
        <p className="text-secondary" style={{ fontSize: '0.9rem' }}>
          This resets all accounts, transactions, budgets, holdings, and scenarios in the{' '}
          <strong>Demo Mode</strong> workspace back to factory sample state. Your{' '}
          <strong>My Real Data</strong> workspace is not affected.
        </p>
      </Modal>

      {/* Replace Backup Confirmation Modal */}
      <Modal
        open={confirmRestoreModalOpen}
        onClose={() => setConfirmRestoreModalOpen(false)}
        title="Confirm Backup Replace"
        subtitle={`This will overwrite all existing records in ${restoreTargetWs === 'live' ? 'My Real Data' : 'Demo Mode'}.`}
        size="sm"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setConfirmRestoreModalOpen(false)}
              disabled={importingBackup}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => void executeBackupRestore()}
              disabled={importingBackup}
            >
              {importingBackup ? 'Restoring…' : 'Replace & Restore'}
            </button>
          </>
        }
      >
        <p className="text-secondary" style={{ fontSize: '0.9rem' }}>
          Restore <strong>{parsedBackup?.accounts.length ?? 0}</strong> accounts,{' '}
          <strong>{parsedBackup?.transactions.length ?? 0}</strong> transactions, and{' '}
          <strong>{parsedBackup?.holdings.length ?? 0}</strong> holdings into{' '}
          <strong>{restoreTargetWs}</strong>?
        </p>
      </Modal>
    </div>
  );
}

export default SettingsPage;
