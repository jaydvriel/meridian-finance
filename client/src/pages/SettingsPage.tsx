import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Cloud,
  Database,
  Download,
  Eye,
  EyeOff,
  Fingerprint,
  HardDrive,
  KeyRound,
  Lock,
  LockOpen,
  LogOut,
  Monitor,
  Moon,
  Pencil,
  RotateCcw,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  Upload,
  UserPlus,
  Users,
} from 'lucide-react';
import { startRegistration } from '@simplewebauthn/browser';
import type {
  AuditLogEntry,
  BackupImportResponse,
  DemoResetResponse,
  DriveBackupStatusResponse,
  HouseholdSummaryResponse,
  PasskeySummary,
} from '@shared/types/api';
import type { BackupPayload, ThemeMode, Workspace } from '@shared/types/finance';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import {
  Modal,
  MoneyText,
  SegmentedControl,
  StatusBadge,
  type SegmentedOption,
  PageBackButton,
} from '../components/ui';
import { formatDate } from '../utils/format';
import { usePwaInstall } from '../utils/pwa';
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

function formatBackupTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-CA', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

type RemoteGuideTab = 'tailscale' | 'cloud';

export function SettingsPage() {
  const {
    systemStatus,
    workspace,
    theme,
    privacyBlur,
    fxRate,
    pinEnabled,
    authMode,
    passwordManagedByEnv,
    canDisableLock,
    multiUserEnabled,
    currentUser,
    profiles,
    refreshKey,
    switchWorkspace,
    setThemeMode,
    togglePrivacyBlur,
    refreshAll,
    logout,
    notify,
  } = useApp();

  const [newProfileUsername, setNewProfileUsername] = useState('');
  const [newProfileDisplayName, setNewProfileDisplayName] = useState('');
  const [newProfilePassword, setNewProfilePassword] = useState('');
  const [newProfilePhone, setNewProfilePhone] = useState('');
  const [newProfileEmail, setNewProfileEmail] = useState('');
  const [creatingProfile, setCreatingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [deletingProfileId, setDeletingProfileId] = useState<string | null>(null);
  const [showCreateProfile, setShowCreateProfile] = useState(false);
  const [myRecoveryPhone, setMyRecoveryPhone] = useState('');
  const [myRecoveryEmail, setMyRecoveryEmail] = useState('');

  useEffect(() => {
    setMyRecoveryPhone(currentUser?.recoveryPhone ?? '');
    setMyRecoveryEmail(currentUser?.recoveryEmail ?? '');
  }, [currentUser?.id, currentUser?.recoveryPhone, currentUser?.recoveryEmail]);

  const myProfileCardRef = useRef<HTMLElement | null>(null);
  const [myUsername, setMyUsername] = useState(currentUser?.username ?? '');
  const [myDisplayName, setMyDisplayName] = useState(currentUser?.displayName ?? '');
  const [myCurrentPassword, setMyCurrentPassword] = useState('');
  const [myNewPassword, setMyNewPassword] = useState('');
  const [myConfirmPassword, setMyConfirmPassword] = useState('');
  const [savingMyProfile, setSavingMyProfile] = useState(false);
  const [myProfileError, setMyProfileError] = useState<string | null>(null);

  useEffect(() => {
    setMyUsername(currentUser?.username ?? '');
    setMyDisplayName(currentUser?.displayName ?? '');
  }, [currentUser?.username, currentUser?.displayName]);

  // Biometric Passkeys State
  const [passkeys, setPasskeys] = useState<PasskeySummary[]>([]);
  const [loadingPasskeys, setLoadingPasskeys] = useState(false);
  const [registeringPasskey, setRegisteringPasskey] = useState(false);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const supportsBiometrics =
    typeof window !== 'undefined' && typeof window.PublicKeyCredential !== 'undefined';

  useEffect(() => {
    if (!currentUser) {
      setPasskeys([]);
      return;
    }
    let cancelled = false;
    setLoadingPasskeys(true);
    api.system
      .listPasskeys()
      .then((res) => {
        if (!cancelled) setPasskeys(res.passkeys);
      })
      .catch(() => {
        // ignore
      })
      .finally(() => {
        if (!cancelled) setLoadingPasskeys(false);
      });
    return () => {
      cancelled = true;
    };
  }, [currentUser]);

  const handleRegisterPasskey = async () => {
    setRegisteringPasskey(true);
    setPasskeyError(null);
    try {
      const { options, challengeToken } = await api.system.passkeyRegisterOptions();
      const attestation = await startRegistration({
        optionsJSON: options as unknown as Parameters<typeof startRegistration>[0]['optionsJSON'],
      });
      const res = await api.system.passkeyRegisterVerify({
        challengeToken,
        response: attestation,
      });
      setPasskeys((prev) => [res.passkey, ...prev]);
      notify('Face ID / Fingerprint enabled for this device', 'success');
    } catch (err) {
      if (err instanceof Error && err.name === 'NotAllowedError') {
        setPasskeyError('Biometric enrollment was cancelled.');
      } else {
        setPasskeyError(
          err instanceof Error
            ? err.message
            : 'Unable to enable biometrics. Ensure you are using HTTPS or localhost.',
        );
      }
    } finally {
      setRegisteringPasskey(false);
    }
  };

  const handleDeletePasskey = async (id: string) => {
    try {
      await api.system.deletePasskey(id);
      setPasskeys((prev) => prev.filter((p) => p.id !== id));
      notify('Biometric device removed', 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to remove device', 'error');
    }
  };

  // Shared Household (opt-in summary across family profiles)
  const [household, setHousehold] = useState<HouseholdSummaryResponse | null>(null);
  const [loadingHousehold, setLoadingHousehold] = useState(false);
  const [togglingHousehold, setTogglingHousehold] = useState(false);

  const loadHousehold = async () => {
    if (!currentUser) {
      setHousehold(null);
      return;
    }
    setLoadingHousehold(true);
    try {
      const res = await api.system.household();
      setHousehold(res);
    } catch {
      // Non-blocking
    } finally {
      setLoadingHousehold(false);
    }
  };

  useEffect(() => {
    void loadHousehold();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.id]);

  const handleToggleHouseholdOptIn = async (nextOptIn: boolean) => {
    if (!currentUser) return;
    setTogglingHousehold(true);
    try {
      await api.system.setHouseholdOptIn(nextOptIn);
      await loadHousehold();
      notify(
        nextOptIn
          ? 'Joined shared household summary.'
          : 'Left shared household — your profile is private.',
        'success',
      );
    } catch (err) {
      notify(
        err instanceof Error ? err.message : 'Unable to update household sharing',
        'error',
      );
    } finally {
      setTogglingHousehold(false);
    }
  };

  // Admin password reset & audit trail
  const [resetTarget, setResetTarget] = useState<{ id: string; displayName: string; username: string } | null>(null);
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resettingPassword, setResettingPassword] = useState(false);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);

  const loadAuditLogs = async () => {
    if (!currentUser?.isAdmin) {
      setAuditLogs([]);
      return;
    }
    try {
      const res = await api.system.listAuditLogs(30);
      setAuditLogs(res.logs ?? []);
    } catch {
      // Non-blocking
    }
  };

  useEffect(() => {
    void loadAuditLogs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.id, currentUser?.isAdmin]);

  const handleConfirmAdminResetPassword = async () => {
    if (!resetTarget || resetNewPassword.length < 4) return;
    setResettingPassword(true);
    try {
      await api.system.adminResetPassword(resetTarget.id, resetNewPassword);
      notify(`Password reset for @${resetTarget.username}.`, 'success');
      setResetTarget(null);
      setResetNewPassword('');
      await loadAuditLogs();
    } catch (err) {
      notify(
        err instanceof Error ? err.message : 'Unable to reset password',
        'error',
      );
    } finally {
      setResettingPassword(false);
    }
  };

  const { isStandalone, isIos, isSecureContext, canPromptInstall, promptInstall } = usePwaInstall();
  const [remoteGuide, setRemoteGuide] = useState<RemoteGuideTab>(
    authMode === 'cloud' ? 'cloud' : 'tailscale',
  );
  const [installingPwa, setInstallingPwa] = useState(false);

  useEffect(() => {
    setRemoteGuide(authMode === 'cloud' ? 'cloud' : 'tailscale');
  }, [authMode]);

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

  // PIN / Cloud Password Security State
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

  // External Drive Auto-Backup (LaCie) State
  const [driveBackupStatus, setDriveBackupStatus] = useState<DriveBackupStatusResponse | null>(
    null,
  );
  const [loadingDriveBackup, setLoadingDriveBackup] = useState(true);
  const [runningDriveBackup, setRunningDriveBackup] = useState(false);

  useEffect(() => {
    let active = true;
    setLoadingDriveBackup(true);
    api.system
      .driveBackupStatus()
      .then((status) => {
        if (active) setDriveBackupStatus(status);
      })
      .catch(() => {
        // Ignore if session is locked or unavailable
      })
      .finally(() => {
        if (active) setLoadingDriveBackup(false);
      });
    return () => {
      active = false;
    };
  }, [refreshKey]);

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

  const isCloudAuth = authMode === 'cloud';
  const minCredentialLength = isCloudAuth ? 10 : 4;
  const canLockOrSignOut = pinEnabled || isCloudAuth;

  const handleInstallPwa = async () => {
    setInstallingPwa(true);
    try {
      const accepted = await promptInstall();
      if (accepted) {
        notify('Meridian installed to your home screen', 'success');
      } else {
        notify('Install dismissed: you can also install from your browser menu', 'info');
      }
    } finally {
      setInstallingPwa(false);
    }
  };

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
      notify('Cleared FX override, using automatic Bank of Canada rate', 'info');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to clear FX override', 'error');
    } finally {
      setSavingFx(false);
    }
  };

  const [savingFhsa, setSavingFhsa] = useState(false);
  const fhsaEligible = Boolean(systemStatus?.fhsaEligible);

  const handleToggleFhsaEligible = async (nextEligible: boolean) => {
    setSavingFhsa(true);
    try {
      await api.system.patchPreferences({ fhsaEligible: nextEligible });
      notify(
        nextEligible
          ? 'FHSA eligibility updated: Admissible (FHSA room & recommendations enabled)'
          : 'FHSA eligibility updated: Not admissible (FHSA hidden from recommendations)',
        'info',
      );
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to update FHSA eligibility', 'error');
    } finally {
      setSavingFhsa(false);
    }
  };

  const handleSetOrChangePin = async (e: FormEvent) => {
    e.preventDefault();
    setPinError(null);

    if (pinEnabled && !currentPinForChange.trim()) {
      setPinError(
        isCloudAuth
          ? 'Enter your current password to set a new password.'
          : 'Enter your current PIN to set a new PIN.',
      );
      return;
    }
    if (newPin.trim().length < minCredentialLength) {
      setPinError(
        isCloudAuth
          ? 'Cloud password must be at least 10 characters.'
          : 'PIN must be at least 4 characters.',
      );
      return;
    }
    if (newPin !== confirmPin) {
      setPinError(
        isCloudAuth
          ? 'New password and confirmation do not match.'
          : 'New PIN and confirmation do not match.',
      );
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
      notify(
        isCloudAuth
          ? 'Cloud owner password updated'
          : pinEnabled
            ? 'Local vault PIN updated'
            : 'Local vault PIN lock enabled',
        'success',
      );
      await refreshAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to update security credential';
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

  const handleRunDriveBackup = async () => {
    setRunningDriveBackup(true);
    try {
      const res = await api.system.runDriveBackup();
      setDriveBackupStatus(res.status);
      if (res.ok) {
        notify(
          `Saved SQLite snapshot ${res.fileName ?? ''} to external drive`,
          'success',
        );
      } else if (res.reason === 'DRIVE_NOT_MOUNTED') {
        notify('External backup drive is currently unplugged or unavailable.', 'warning');
      } else if (res.reason === 'NOT_CONFIGURED') {
        notify('MERIDIAN_BACKUP_DIR is not configured on the server.', 'info');
      } else if (res.reason === 'IN_MEMORY_DB') {
        notify('External drive backup is unavailable for in-memory databases.', 'warning');
      } else {
        notify(res.reason ? `Drive backup skipped (${res.reason})` : 'Drive backup skipped', 'warning');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to run external drive backup', 'error');
    } finally {
      setRunningDriveBackup(false);
    }
  };

  const themeOptions: SegmentedOption<ThemeMode>[] = [
    { value: 'light', label: 'Day' },
    { value: 'dark', label: 'Night' },
    { value: 'auto', label: 'Auto' },
  ];

  const remoteGuideOptions: SegmentedOption<RemoteGuideTab>[] = [
    { value: 'tailscale', label: 'Tailscale ($0/mo)' },
    { value: 'cloud', label: '24/7 Cloud (Fly / Railway)' },
  ];

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div className="page-header-copy">
          <div className="page-title-row">
            <PageBackButton />
            <h1 className="page-title">Settings &amp; Backup</h1>
          </div>
          <p className="page-subtitle">
            Workspace isolation, Phone PWA &amp; remote access, appearance, security, and portable
            backups.
          </p>
        </div>
      </div>

      <div className="grid-2">
        {/* Phone App & Remote Access Card */}
        <section className="card settings-card-wide">
          <div className="card-header">
            <div>
              <h2 className="card-title">Phone App &amp; Remote Access</h2>
              <p className="card-subtitle">
                Install Meridian as an app on iPhone or Android and access your ledger securely away
                from home
              </p>
            </div>
            <StatusBadge
              tone={isStandalone ? 'positive' : canPromptInstall ? 'benchmark' : 'neutral'}
              dot
              label={
                isStandalone
                  ? 'Installed as Phone App'
                  : canPromptInstall
                    ? 'Install Available'
                    : 'Browser Session'
              }
            />
          </div>

          <div className="card-body stack-md">
            <div className="settings-remote-status-grid">
              <div className="settings-info-tile">
                <div className="stack-xs">
                  <div className="settings-info-tile-head">
                    <span className="settings-info-tile-title">
                      <Smartphone size={15} className="text-secondary" />
                      <span>Mobile App Status</span>
                    </span>
                    <StatusBadge
                      tone={isStandalone ? 'positive' : 'neutral'}
                      dot
                      label={isStandalone ? 'Installed as Phone App' : 'Web Browser'}
                    />
                  </div>
                  <p className="settings-info-tile-desc">
                    {isStandalone
                      ? 'Running in standalone Home Screen mode with full-screen navigation and safe-area framing.'
                      : !isSecureContext
                        ? 'This page is open over plain HTTP. Chrome, Samsung Internet, and Safari only create a browser shortcut over HTTP: open your HTTPS URL (Tailscale Serve or Cloud) to install Meridian as an app.'
                        : canPromptInstall
                          ? 'Your browser supports 1-click Home Screen installation for Meridian.'
                          : 'Add Meridian to your iPhone or Android Home Screen over HTTPS for an app-like experience.'}
                  </p>
                </div>

                {isStandalone ? (
                  <div className="row-sm text-positive" style={{ fontSize: '0.8125rem', fontWeight: 600 }}>
                    <CheckCircle2 size={15} />
                    <span>Installed and active on this device</span>
                  </div>
                ) : canPromptInstall ? (
                  <div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => void handleInstallPwa()}
                      disabled={installingPwa}
                    >
                      <Download size={14} />
                      <span>{installingPwa ? 'Installing…' : 'Install App'}</span>
                    </button>
                  </div>
                ) : null}
              </div>

              <div className="settings-info-tile">
                <div className="stack-xs">
                  <div className="settings-info-tile-head">
                    <span className="settings-info-tile-title">
                      {isCloudAuth ? (
                        <Cloud size={15} className="text-secondary" />
                      ) : (
                        <ShieldCheck size={15} className="text-secondary" />
                      )}
                      <span>Remote Security Mode</span>
                    </span>
                    <StatusBadge
                      tone={isCloudAuth || pinEnabled ? 'positive' : 'warning'}
                      dot
                      label={isCloudAuth ? '24/7 Cloud Password Mode' : 'Local / Tailscale Mode'}
                    />
                  </div>
                  <p className="settings-info-tile-desc">
                    {isCloudAuth
                      ? 'Mandatory owner password + Secure HttpOnly cookie + rate limiting on every session.'
                      : pinEnabled
                        ? 'Local PIN lock is protecting your API routes across localhost, LAN, and Tailscale.'
                        : 'Local PIN lock is currently off. Set a PIN below before opening Meridian on LAN or Tailscale.'}
                  </p>
                </div>

                {canLockOrSignOut ? (
                  <div>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void logout()}
                    >
                      {isCloudAuth ? <LogOut size={14} /> : <Lock size={14} />}
                      <span>{isCloudAuth ? 'Sign Out Now' : 'Lock Vault Now'}</span>
                    </button>
                  </div>
                ) : null}
              </div>
            </div>

            {!isStandalone ? (
              <div className="settings-install-grid">
                <div className="settings-info-tile">
                  <div className="settings-info-tile-head">
                    <span className="settings-info-tile-title">iPhone / iPad (Safari)</span>
                    {isIos ? <StatusBadge tone="benchmark" label="This Device" /> : null}
                  </div>
                  <ol className="settings-steps-list">
                    <li className="settings-step-item">
                      <span className="settings-step-num">1</span>
                      <span>Open your Tailscale HTTPS or Cloud URL in Safari.</span>
                    </li>
                    <li className="settings-step-item">
                      <span className="settings-step-num">2</span>
                      <span>Tap the Share button at the bottom or top bar.</span>
                    </li>
                    <li className="settings-step-item">
                      <span className="settings-step-num">3</span>
                      <span>
                        Choose <strong>Add to Home Screen</strong> and tap <strong>Add</strong>.
                      </span>
                    </li>
                  </ol>
                </div>

                <div className="settings-info-tile">
                  <div className="settings-info-tile-head">
                    <span className="settings-info-tile-title">
                      Android (Chrome / Samsung Internet)
                    </span>
                    {!isIos && canPromptInstall ? (
                      <StatusBadge tone="benchmark" label="1-Click Ready" />
                    ) : null}
                  </div>
                  <ol className="settings-steps-list">
                    <li className="settings-step-item">
                      <span className="settings-step-num">1</span>
                      <span>
                        Open your Tailscale HTTPS (<code>https://…ts.net</code>) or Cloud URL in
                        Chrome or Samsung Internet.
                      </span>
                    </li>
                    <li className="settings-step-item">
                      <span className="settings-step-num">2</span>
                      <span>
                        Tap <strong>Install App</strong> above, or open the browser menu (
                        <strong>⋮</strong> in Chrome, <strong>≡</strong> in Samsung Internet).
                      </span>
                    </li>
                    <li className="settings-step-item">
                      <span className="settings-step-num">3</span>
                      <span>
                        Tap <strong>Install app</strong> (Chrome) or{' '}
                        <strong>Add page to → Home screen</strong> (Samsung Internet).
                      </span>
                    </li>
                  </ol>
                </div>
              </div>
            ) : null}

            <hr className="section-divider" />

            <div className="stack-sm">
              <div className="row-between row-wrap">
                <span className="micro-label">Remote Access Setup Guide</span>
                <SegmentedControl
                  size="sm"
                  ariaLabel="Remote access setup guide"
                  options={remoteGuideOptions}
                  value={remoteGuide}
                  onChange={setRemoteGuide}
                />
              </div>

              {remoteGuide === 'tailscale' ? (
                <div className="settings-guide-box">
                  <div className="row-between row-wrap">
                    <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>
                      Tailscale Private Access ($0/mo)
                    </span>
                    <span className="text-muted" style={{ fontSize: '0.78rem' }}>
                      SQLite stays on your own computer
                    </span>
                  </div>
                  <ol className="settings-steps-list">
                    <li className="settings-step-item">
                      <span className="settings-step-num">1</span>
                      <span>
                        Set a Local PIN below, then run{' '}
                        <code className="settings-inline-code">npm run start:lan</code> on your
                        computer.
                      </span>
                    </li>
                    <li className="settings-step-item">
                      <span className="settings-step-num">2</span>
                      <span>
                        Install <strong>Tailscale</strong> on your computer and on your phone,
                        signed into the same account.
                      </span>
                    </li>
                    <li className="settings-step-item">
                      <span className="settings-step-num">3</span>
                      <span>
                        Expose HTTPS via{' '}
                        <code className="settings-inline-code">
                          tailscale serve https / http://127.0.0.1:3001
                        </code>{' '}
                        and open your private{' '}
                        <code className="settings-inline-code">
                          https://&lt;machine&gt;.&lt;tailnet&gt;.ts.net
                        </code>{' '}
                        URL on your phone.
                      </span>
                    </li>
                  </ol>
                </div>
              ) : (
                <div className="settings-guide-box">
                  <div className="row-between row-wrap">
                    <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>
                      24/7 Cloud Hosting (Fly.io / Railway)
                    </span>
                    <span className="text-muted" style={{ fontSize: '0.78rem' }}>
                      Always-on HTTPS access (~$3–$7/mo)
                    </span>
                  </div>
                  <ol className="settings-steps-list">
                    <li className="settings-step-item">
                      <span className="settings-step-num">1</span>
                      <span>
                        Deploy the included <code className="settings-inline-code">Dockerfile</code>{' '}
                        using <code className="settings-inline-code">fly launch</code> (with{' '}
                        <code className="settings-inline-code">fly.toml</code> +{' '}
                        <code className="settings-inline-code">/data</code> volume) or Railway (
                        <code className="settings-inline-code">railway.json</code>).
                      </span>
                    </li>
                    <li className="settings-step-item">
                      <span className="settings-step-num">2</span>
                      <span>
                        Keep <code className="settings-inline-code">MERIDIAN_AUTH_MODE=cloud</code>{' '}
                        enabled (and optionally set{' '}
                        <code className="settings-inline-code">MERIDIAN_PASSWORD</code> or create
                        your 10+ char owner password on first visit).
                      </span>
                    </li>
                    <li className="settings-step-item">
                      <span className="settings-step-num">3</span>
                      <span>
                        Open your HTTPS cloud URL on iPhone or Android, sign in, and install
                        Meridian to your Home Screen.
                      </span>
                    </li>
                  </ol>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Workspace Mode Card */}
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Workspace Mode</h2>
              <p className="card-subtitle">
                Keep sample banking &amp; brokerage data cleanly separated from your personal ledger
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
                  12-month sample Canadian banking &amp; brokerage dataset for exploring charts, budgets, and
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
                  {theme === 'light' ? (
                    <Sun size={16} />
                  ) : theme === 'dark' ? (
                    <Moon size={16} />
                  ) : (
                    <Monitor size={16} />
                  )}
                  <SegmentedControl
                    size="sm"
                    ariaLabel="Theme selection"
                    options={themeOptions}
                    value={theme}
                    onChange={(next) => {
                      if (next !== theme) void setThemeMode(next);
                    }}
                  />
                </div>
              </div>

              <div className="settings-toggle-row">
                <div className="settings-toggle-copy">
                  <span className="settings-toggle-label">Privacy Blur Default</span>
                  <span className="settings-toggle-hint">
                    Blurs headline numbers on dashboard tiles. Hover over any tile to reveal its
                    value.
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

            <hr className="section-divider" />

            <div className="stack-sm">
              <div className="row-between row-wrap">
                <span className="micro-label">FHSA (First Home Savings Account)</span>
                <StatusBadge
                  tone={fhsaEligible ? 'positive' : 'neutral'}
                  label={fhsaEligible ? 'Admissible' : 'Not Admissible'}
                />
              </div>

              <label
                className="row-sm"
                style={{ cursor: savingFhsa ? 'wait' : 'pointer', alignItems: 'flex-start', gap: 10 }}
              >
                <input
                  type="checkbox"
                  checked={fhsaEligible}
                  disabled={savingFhsa}
                  onChange={(e) => void handleToggleFhsaEligible(e.target.checked)}
                  style={{ marginTop: 3 }}
                />
                <span className="stack-xs" style={{ gap: 2 }}>
                  <span style={{ fontSize: '0.875rem', fontWeight: 500 }}>
                    I am admissible (eligible) to open and contribute to an FHSA
                  </span>
                  <span className="field-hint">
                    By default this is unchecked (not admissible). Check this only if you are a
                    Canadian resident aged 18+ and a qualifying first-time home buyer. When
                    unchecked, FHSA room tracking and FHSA recommendations are hidden.
                  </span>
                </span>
              </label>
            </div>
          </div>
        </section>

        {/* User Profiles Card */}
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">User Profiles (Multi-User)</h2>
              <p className="card-subtitle">
                Separate logins with a simple username (no email needed). Each profile has its own
                private bank connections, accounts, and dashboard.
              </p>
            </div>
            <StatusBadge
              tone={multiUserEnabled ? 'positive' : 'neutral'}
              dot
              label={
                currentUser
                  ? `Signed in: ${currentUser.displayName}`
                  : multiUserEnabled
                    ? `${profiles.length} Profiles`
                    : 'Single-User'
              }
            />
          </div>

          <div className="card-body stack-md">
            {profiles.length > 0 ? (
              <div className="stack-sm">
                {profiles.map((p) => {
                  const isSelf = currentUser?.id === p.id;
                  const canDelete = Boolean(currentUser && (currentUser.isAdmin || isSelf));
                  return (
                    <div
                      key={p.id}
                      className="row-between"
                      style={{
                        padding: '10px 12px',
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--bg-subtle)',
                      }}
                    >
                      <div className="row-sm">
                        <Users size={16} />
                        <div>
                          <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>
                            {p.displayName}{' '}
                            <span className="text-muted" style={{ fontWeight: 400 }}>
                              (@{p.username})
                            </span>
                          </div>
                          <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                            {isSelf ? 'Current session' : 'Independent ledger & bank connections'}
                            {p.isAdmin ? ' · Admin' : ''}
                          </div>
                        </div>
                      </div>

                      <div className="row-sm" style={{ gap: 4 }}>
                        {isSelf && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                              myProfileCardRef.current?.scrollIntoView({
                                behavior: 'smooth',
                                block: 'start',
                              });
                            }}
                          >
                            <Pencil size={13} />
                            <span>Edit</span>
                          </button>
                        )}
                        {currentUser?.isAdmin && currentUser.id !== p.id && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                              setResetTarget({
                                id: p.id,
                                displayName: p.displayName,
                                username: p.username,
                              });
                              setResetNewPassword('');
                            }}
                            title={`Reset password for ${p.displayName}`}
                            aria-label={`Reset password for ${p.displayName}`}
                          >
                            <KeyRound size={13} />
                            <span>Reset</span>
                          </button>
                        )}
                        {canDelete && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={deletingProfileId === p.id}
                            onClick={async () => {
                              setDeletingProfileId(p.id);
                              try {
                                await api.system.deleteUser(p.id);
                                await refreshAll();
                                notify(`Removed profile "${p.displayName}"`, 'info');
                              } catch (err) {
                                notify(
                                  err instanceof Error ? err.message : 'Unable to remove profile',
                                  'error',
                                );
                              } finally {
                                setDeletingProfileId(null);
                              }
                            }}
                            aria-label={`Remove profile ${p.displayName}`}
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="settings-callout">
                No individual user profiles yet. Create a profile below (e.g. for yourself, your
                partner, or parents) so each person can log in with their first name and connect
                their own banks.
              </div>
            )}

            {profiles.length > 0 && !showCreateProfile ? (
              <div className="row-sm row-wrap">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setShowCreateProfile(true)}
                >
                  <UserPlus size={14} />
                  <span>Add Another Profile</span>
                </button>
                {currentUser && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => void logout()}
                  >
                    <LogOut size={14} />
                    <span>Switch User / Sign Out</span>
                  </button>
                )}
              </div>
            ) : (
            <form
              className="stack-sm"
              onSubmit={async (e: FormEvent) => {
                e.preventDefault();
                const uname = newProfileUsername.trim();
                const minLen = authMode === 'cloud' ? 6 : 4;
                if (!uname) {
                  setProfileError('Enter a username (e.g. first name).');
                  return;
                }
                if (
                  (authMode === 'cloud' || newProfilePassword.trim().length > 0) &&
                  newProfilePassword.trim().length < minLen
                ) {
                  setProfileError(`Password must be at least ${minLen} characters.`);
                  return;
                }
                setCreatingProfile(true);
                setProfileError(null);
                try {
                  const res = await api.system.registerUser({
                    username: uname,
                    displayName: newProfileDisplayName.trim() || undefined,
                    password: newProfilePassword.trim(),
                    recoveryPhone: newProfilePhone.trim() || undefined,
                    recoveryEmail: newProfileEmail.trim() || undefined,
                  });
                  setNewProfileUsername('');
                  setNewProfileDisplayName('');
                  setNewProfilePassword('');
                  setNewProfilePhone('');
                  setNewProfileEmail('');
                  await refreshAll();
                  notify(`Created profile "${res.user.displayName}" and signed in`, 'success');
                } catch (err) {
                  setProfileError(
                    err instanceof Error ? err.message : 'Unable to create profile.',
                  );
                } finally {
                  setCreatingProfile(false);
                }
              }}
            >
              <div className="grid-2">
                <div className="field">
                  <label htmlFor="settings-new-username" className="field-label">
                    Username (no email)
                  </label>
                  <input
                    id="settings-new-username"
                    type="text"
                    className="input"
                    placeholder="e.g. Sarah, Mom, Dad"
                    value={newProfileUsername}
                    onChange={(e) => {
                      setNewProfileUsername(e.target.value);
                      if (profileError) setProfileError(null);
                    }}
                    disabled={creatingProfile}
                  />
                </div>
                <div className="field">
                  <label htmlFor="settings-new-displayname" className="field-label">
                    Display Name (optional)
                  </label>
                  <input
                    id="settings-new-displayname"
                    type="text"
                    className="input"
                    placeholder="Defaults to username"
                    value={newProfileDisplayName}
                    onChange={(e) => {
                      setNewProfileDisplayName(e.target.value);
                      if (profileError) setProfileError(null);
                    }}
                    disabled={creatingProfile}
                  />
                </div>
              </div>

              <div className="field">
                <label htmlFor="settings-new-password" className="field-label">
                  {authMode === 'cloud'
                    ? 'Password / PIN (min 6 characters)'
                    : 'Password / PIN (optional)'}
                </label>
                <input
                  id="settings-new-password"
                  type="password"
                  className="input"
                  placeholder={
                    authMode === 'cloud'
                      ? 'Enter password or PIN for this profile'
                      : 'Optional: leave blank for username-only login'
                  }
                  value={newProfilePassword}
                  onChange={(e) => {
                    setNewProfilePassword(e.target.value);
                    if (profileError) setProfileError(null);
                  }}
                  disabled={creatingProfile}
                />
              <div className="form-grid-2">
                <div className="field">
                  <label htmlFor="settings-new-phone" className="field-label">
                    Recovery Phone (optional)
                  </label>
                  <input
                    id="settings-new-phone"
                    type="tel"
                    className="input"
                    placeholder="e.g. (514) 555-1234"
                    value={newProfilePhone}
                    onChange={(e) => setNewProfilePhone(e.target.value)}
                    disabled={creatingProfile}
                  />
                </div>
                <div className="field">
                  <label htmlFor="settings-new-email" className="field-label">
                    Recovery Email (optional)
                  </label>
                  <input
                    id="settings-new-email"
                    type="email"
                    className="input"
                    placeholder="e.g. jay@email.com"
                    value={newProfileEmail}
                    onChange={(e) => setNewProfileEmail(e.target.value)}
                    disabled={creatingProfile}
                  />
                </div>
              </div>

              {profileError ? (
                <span className="field-error" role="alert">
                  {profileError}
                </span>
              ) : null}
              </div>

              <div className="row-between row-wrap">
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={creatingProfile}
                >
                  <UserPlus size={14} />
                  <span>{creatingProfile ? 'Creating…' : 'Create Profile & Switch'}</span>
                </button>

                {currentUser && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      void logout();
                    }}
                  >
                    <LogOut size={14} />
                    <span>Switch User / Sign Out</span>
                  </button>
                )}
              </div>
            </form>
            )}
          </div>
        </section>

        {currentUser ? (
          <>
          <section ref={myProfileCardRef} id="my-profile-card" className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">My Profile &amp; Password</h2>
                <p className="card-subtitle">
                  Modify your username, display name, recovery info, or password/PIN for @{currentUser.username}
                </p>
              </div>
              <StatusBadge tone="positive" dot label={`@${currentUser.username}`} />
            </div>

            <div className="card-body stack-md">
              <form
                className="stack-sm"
                onSubmit={async (e: FormEvent) => {
                  e.preventDefault();
                  const trimmedUsername = myUsername.trim();
                  const trimmedDisplay = myDisplayName.trim();
                  const changingPassword =
                    myNewPassword.trim().length > 0 || myConfirmPassword.trim().length > 0;
                  const minLen = authMode === 'cloud' ? 6 : 4;

                  if (!trimmedUsername) {
                    setMyProfileError('Username cannot be empty.');
                    return;
                  }
                  if (!trimmedDisplay) {
                    setMyProfileError('Display name cannot be empty.');
                    return;
                  }
                  if (changingPassword) {
                    if (!myCurrentPassword.trim()) {
                      setMyProfileError('Enter your current password or PIN to set a new one.');
                      return;
                    }
                    if (myNewPassword.trim().length < minLen) {
                      setMyProfileError(`New password must be at least ${minLen} characters.`);
                      return;
                    }
                    if (myNewPassword !== myConfirmPassword) {
                      setMyProfileError('New passwords do not match.');
                      return;
                    }
                  }

                  setSavingMyProfile(true);
                  setMyProfileError(null);
                  try {
                    await api.system.updateMyProfile({
                      username:
                        trimmedUsername !== currentUser.username ? trimmedUsername : undefined,
                      displayName:
                        trimmedDisplay !== currentUser.displayName ? trimmedDisplay : undefined,
                      recoveryPhone: myRecoveryPhone.trim() || null,
                      recoveryEmail: myRecoveryEmail.trim() || null,
                      currentPassword: changingPassword ? myCurrentPassword : undefined,
                      newPassword: changingPassword ? myNewPassword.trim() : undefined,
                    });
                    setMyCurrentPassword('');
                    setMyNewPassword('');
                    setMyConfirmPassword('');
                    await refreshAll();
                    notify(
                      changingPassword
                        ? 'Profile and password updated'
                        : 'Profile updated',
                      'success',
                    );
                  } catch (err) {
                    setMyProfileError(
                      err instanceof Error ? err.message : 'Unable to update profile.',
                    );
                  } finally {
                    setSavingMyProfile(false);
                  }
                }}
              >
                <div className="form-grid-2">
                  <div className="field">
                    <label htmlFor="my-profile-username" className="field-label">
                      Username
                    </label>
                    <input
                      id="my-profile-username"
                      type="text"
                      maxLength={40}
                      className="input"
                      value={myUsername}
                      onChange={(e) => {
                        setMyUsername(e.target.value);
                        if (myProfileError) setMyProfileError(null);
                      }}
                      disabled={savingMyProfile}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="my-profile-displayname" className="field-label">
                      Display Name
                    </label>
                    <input
                      id="my-profile-displayname"
                      type="text"
                      maxLength={60}
                      className="input"
                      value={myDisplayName}
                      onChange={(e) => {
                        setMyDisplayName(e.target.value);
                        if (myProfileError) setMyProfileError(null);
                      }}
                      disabled={savingMyProfile}
                    />
                  </div>
                </div>

                <div className="form-grid-2">
                  <div className="field">
                    <label htmlFor="settings-my-recovery-phone" className="field-label">
                      Recovery Phone (optional)
                    </label>
                    <input
                      id="settings-my-recovery-phone"
                      type="tel"
                      className="input"
                      placeholder="e.g. (514) 555-1234"
                      value={myRecoveryPhone}
                      onChange={(e) => setMyRecoveryPhone(e.target.value)}
                      disabled={savingMyProfile}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="settings-my-recovery-email" className="field-label">
                      Recovery Email (optional)
                    </label>
                    <input
                      id="settings-my-recovery-email"
                      type="email"
                      className="input"
                      placeholder="e.g. jay@email.com"
                      value={myRecoveryEmail}
                      onChange={(e) => setMyRecoveryEmail(e.target.value)}
                      disabled={savingMyProfile}
                    />
                  </div>
                </div>

                <hr className="section-divider" />

                <div className="row-sm">
                  <Lock size={15} className="text-secondary" />
                  <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>
                    Change Password / PIN
                  </span>
                </div>

                <div className="field">
                  <label htmlFor="my-profile-current-pw" className="field-label">
                    Current Password / PIN
                  </label>
                  <input
                    id="my-profile-current-pw"
                    type="password"
                    autoComplete="current-password"
                    className="input"
                    placeholder="Required only if changing password"
                    value={myCurrentPassword}
                    onChange={(e) => {
                      setMyCurrentPassword(e.target.value);
                      if (myProfileError) setMyProfileError(null);
                    }}
                    disabled={savingMyProfile}
                  />
                </div>

                <div className="form-grid-2">
                  <div className="field">
                    <label htmlFor="my-profile-new-pw" className="field-label">
                      New Password / PIN (min {authMode === 'cloud' ? 6 : 4} chars)
                    </label>
                    <input
                      id="my-profile-new-pw"
                      type="password"
                      autoComplete="new-password"
                      className="input"
                      placeholder="Leave blank to keep current"
                      value={myNewPassword}
                      onChange={(e) => {
                        setMyNewPassword(e.target.value);
                        if (myProfileError) setMyProfileError(null);
                      }}
                      disabled={savingMyProfile}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="my-profile-confirm-pw" className="field-label">
                      Confirm New Password / PIN
                    </label>
                    <input
                      id="my-profile-confirm-pw"
                      type="password"
                      autoComplete="new-password"
                      className="input"
                      placeholder="Re-enter new password"
                      value={myConfirmPassword}
                      onChange={(e) => {
                        setMyConfirmPassword(e.target.value);
                        if (myProfileError) setMyProfileError(null);
                      }}
                      disabled={savingMyProfile}
                    />
                  </div>
                </div>

                {myProfileError ? (
                  <span className="field-error" role="alert">
                    {myProfileError}
                  </span>
                ) : null}

                <div>
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={savingMyProfile}
                  >
                    <KeyRound size={14} />
                    <span>{savingMyProfile ? 'Saving…' : 'Save Profile & Password'}</span>
                  </button>
                </div>
              </form>

              <hr className="section-divider" />

              <div className="stack-sm">
                <div className="row-between row-wrap">
                  <div>
                    <span className="micro-label">Face ID / Fingerprint Unlock</span>
                    <p className="field-hint" style={{ marginTop: 2 }}>
                      Sign in with your phone or computer&rsquo;s built-in biometrics (requires HTTPS or localhost).
                    </p>
                  </div>
                  {supportsBiometrics ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void handleRegisterPasskey()}
                      disabled={registeringPasskey}
                    >
                      <Fingerprint size={14} />
                      <span>
                        {registeringPasskey ? 'Waiting for Biometrics…' : 'Add This Device'}
                      </span>
                    </button>
                  ) : (
                    <StatusBadge tone="neutral" label="Not Supported Here" />
                  )}
                </div>

                {passkeyError ? (
                  <span className="field-error" role="alert">
                    {passkeyError}
                  </span>
                ) : null}

                {loadingPasskeys ? (
                  <span className="field-hint">Loading registered devices…</span>
                ) : passkeys.length > 0 ? (
                  <div className="stack-xs">
                    {passkeys.map((pk) => (
                      <div key={pk.id} className="settings-profile-row">
                        <div className="row-sm">
                          <Fingerprint size={15} className="text-positive" />
                          <div>
                            <div style={{ fontWeight: 500, fontSize: '0.875rem' }}>
                              {pk.label}
                            </div>
                            <div className="field-hint">
                              Added {pk.createdAt.slice(0, 10)}
                              {pk.lastUsedAt ? ` · Last used ${pk.lastUsedAt.slice(0, 10)}` : ''}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => void handleDeletePasskey(pk.id)}
                          aria-label={`Remove ${pk.label}`}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <span className="field-hint">
                    No biometric devices registered yet. Tap &ldquo;Add This Device&rdquo; to enable Face ID or fingerprint sign-in.
                  </span>
                )}
              </div>
            </div>
          </section>
          <section className="card" aria-labelledby="household-heading">
            <div className="card-header">
              <div>
                <h2 id="household-heading" className="card-title">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <Users size={16} />
                    Shared Household
                  </span>
                </h2>
                <p className="card-subtitle">
                  Opt in to combine net worth and monthly budget totals with other opted-in family profiles. Raw transactions stay private.
                </p>
              </div>
              <StatusBadge
                tone={household?.isOptedIn ? 'positive' : 'neutral'}
                dot
                label={household?.isOptedIn ? `Opted in (${household.memberCount})` : 'Private'}
              />
            </div>

            <div className="card-body stack-md">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <div className="stack-xs">
                  <strong style={{ fontSize: 'var(--text-sm)' }}>
                    Include my summary totals in Shared Household
                  </strong>
                  <span className="field-hint">
                    Only profiles that opt in contribute to or can view the combined summary.
                  </span>
                </div>
                <button
                  type="button"
                  className={household?.isOptedIn ? 'btn btn-secondary btn-sm' : 'btn btn-primary btn-sm'}
                  disabled={togglingHousehold || loadingHousehold}
                  onClick={() => void handleToggleHouseholdOptIn(!household?.isOptedIn)}
                >
                  {togglingHousehold
                    ? 'Saving…'
                    : household?.isOptedIn
                      ? 'Leave Household'
                      : 'Join Household'}
                </button>
              </div>

              {household?.isOptedIn && household.combined ? (
                <div className="stack-md">
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                      gap: 10,
                    }}
                  >
                    <div
                      style={{
                        padding: 12,
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--bg-subtle)',
                        border: '1px solid var(--border-hairline)',
                      }}
                    >
                      <div className="micro-label">Combined Net Worth</div>
                      <div className="tabular-nums" style={{ fontSize: '1.125rem', fontWeight: 700, marginTop: 4 }}>
                        <MoneyText amount={household.combined.netWorthCad} />
                      </div>
                      <div className="field-hint tabular-nums">
                        Assets <MoneyText amount={household.combined.assetsCad} /> · Debt{' '}
                        <MoneyText amount={household.combined.liabilitiesCad} />
                      </div>
                    </div>
                    <div
                      style={{
                        padding: 12,
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--bg-subtle)',
                        border: '1px solid var(--border-hairline)',
                      }}
                    >
                      <div className="micro-label">Spent ({household.month})</div>
                      <div className="tabular-nums" style={{ fontSize: '1.125rem', fontWeight: 700, marginTop: 4 }}>
                        <MoneyText amount={household.combined.monthlySpentCad} />
                      </div>
                      <div className="field-hint tabular-nums">
                        Budgeted <MoneyText amount={household.combined.monthlyBudgetLimitCad} />
                      </div>
                    </div>
                    <div
                      style={{
                        padding: 12,
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--bg-subtle)',
                        border: '1px solid var(--border-hairline)',
                      }}
                    >
                      <div className="micro-label">Monthly Income</div>
                      <div className="tabular-nums" style={{ fontSize: '1.125rem', fontWeight: 700, marginTop: 4 }}>
                        <MoneyText amount={household.combined.monthlyIncomeCad} />
                      </div>
                      <div className="field-hint tabular-nums">
                        Savings rate {household.combined.savingsRatePct.toFixed(1)}%
                      </div>
                    </div>
                  </div>

                  <div className="stack-xs">
                    <span className="micro-label">Opted-in members</span>
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                        gap: 8,
                      }}
                    >
                      {household.members.map((m) => (
                        <div
                          key={m.id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 8,
                            padding: '8px 12px',
                            borderRadius: 'var(--radius-md)',
                            border: '1px solid var(--border-hairline)',
                          }}
                        >
                          <div>
                            <div style={{ fontWeight: 600, fontSize: 'var(--text-sm)' }}>
                              {m.displayName}
                            </div>
                            <div className="field-hint">@{m.username}</div>
                          </div>
                          <div className="text-right tabular-nums">
                            <div style={{ fontWeight: 600, fontSize: 'var(--text-sm)' }}>
                              <MoneyText amount={m.netWorthCad} />
                            </div>
                            <div className="field-hint">
                              <MoneyText amount={m.monthlySpentCad} /> spent
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {household.categoryTotals.length > 0 ? (
                    <div className="stack-xs">
                      <span className="micro-label">Shared category totals ({household.month})</span>
                      <div className="stack-xs">
                        {household.categoryTotals.slice(0, 6).map((cat) => (
                          <div
                            key={cat.name}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              fontSize: 'var(--text-sm)',
                              padding: '4px 0',
                              borderBottom: '1px solid var(--border-hairline)',
                            }}
                          >
                            <span>{cat.name}</span>
                            <span className="tabular-nums text-secondary">
                              <MoneyText amount={cat.spentCad} />
                              {cat.budgetedCad > 0 ? (
                                <>
                                  {' '}/ <MoneyText amount={cat.budgetedCad} />
                                </>
                              ) : null}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </section>

          {currentUser.isAdmin ? (
            <section className="card" aria-labelledby="audit-trail-heading">
              <div className="card-header">
                <div>
                  <h2 id="audit-trail-heading" className="card-title">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <ShieldCheck size={16} />
                      Admin Audit Trail
                    </span>
                  </h2>
                  <p className="card-subtitle">
                    Recent administrative actions including password resets and profile removals.
                  </p>
                </div>
                <StatusBadge tone="neutral" label={`${auditLogs.length} events`} />
              </div>
              <div className="card-body">
                {auditLogs.length === 0 ? (
                  <span className="field-hint">No administrative events recorded yet.</span>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>When</th>
                          <th>Actor</th>
                          <th>Action</th>
                          <th>Detail</th>
                        </tr>
                      </thead>
                      <tbody>
                        {auditLogs.map((entry) => (
                          <tr key={entry.id}>
                            <td className="tabular-nums">{formatDate(entry.createdAt.slice(0, 10), 'medium')}</td>
                            <td>@{entry.actorUsername}</td>
                            <td>
                              <StatusBadge
                                tone={entry.action === 'user_deleted' ? 'negative' : 'warning'}
                                label={entry.action.replace(/_/g, ' ')}
                              />
                            </td>
                            <td>{entry.detail ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>
          ) : null}
          </>
        ) : (
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">
                {isCloudAuth ? 'Cloud Security (Password Lock)' : 'Local Security (PIN Lock)'}
              </h2>
              <p className="card-subtitle">
                {passwordManagedByEnv
                  ? 'Owner password managed via host environment variables'
                  : isCloudAuth
                    ? 'Scrypt-hashed mandatory password (min 10 chars) gating every API route via Secure HttpOnly cookie'
                    : 'Scrypt-hashed local PIN gating every API route via HttpOnly session cookie'}
              </p>
            </div>
            <StatusBadge
              tone={passwordManagedByEnv || isCloudAuth || pinEnabled ? 'positive' : 'neutral'}
              dot
              label={
                passwordManagedByEnv
                  ? 'Env-Managed'
                  : isCloudAuth
                    ? 'Cloud Mode Active'
                    : pinEnabled
                      ? 'PIN Enabled'
                      : 'PIN Disabled'
              }
            />
          </div>

          <div className="card-body stack-md">
            {passwordManagedByEnv ? (
              <div className="stack-md">
                <div className="settings-callout">
                  <strong>Environment-Managed Password:</strong> Authentication is enforced using{' '}
                  <code className="settings-inline-code">MERIDIAN_PASSWORD</code> or{' '}
                  <code className="settings-inline-code">MERIDIAN_PASSWORD_HASH</code> on the host
                  server. To rotate or remove this password, update your host environment secret or{' '}
                  <code className="settings-inline-code">.env</code> file and restart Meridian.
                </div>

                <div className="row-between row-wrap">
                  <span className="field-hint">
                    Sign out anytime to lock this browser session immediately.
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void logout()}
                  >
                    <LogOut size={14} />
                    <span>Sign Out</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                <form onSubmit={handleSetOrChangePin} className="stack-sm">
                  <div className="row-sm">
                    <Lock size={15} className="text-secondary" />
                    <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>
                      {isCloudAuth
                        ? 'Change Cloud Password'
                        : pinEnabled
                          ? 'Change Local PIN'
                          : 'Enable Local PIN Lock'}
                    </span>
                  </div>

                  {pinEnabled ? (
                    <div className="field">
                      <label htmlFor="pin-current" className="field-label">
                        {isCloudAuth ? 'Current Password' : 'Current PIN'}
                      </label>
                      <input
                        id="pin-current"
                        type="password"
                        inputMode={isCloudAuth ? 'text' : 'numeric'}
                        autoComplete="current-password"
                        className={isCloudAuth ? 'input' : 'input font-mono'}
                        value={currentPinForChange}
                        onChange={(e) => {
                          setCurrentPinForChange(e.target.value);
                          if (pinError) setPinError(null);
                        }}
                        placeholder={isCloudAuth ? 'Enter current password' : 'Enter current PIN'}
                      />
                    </div>
                  ) : null}

                  <div className="grid-2">
                    <div className="field">
                      <label htmlFor="pin-new" className="field-label">
                        {isCloudAuth
                          ? 'New Password (min 10 chars)'
                          : pinEnabled
                            ? 'New PIN'
                            : 'PIN (min 4 characters)'}
                      </label>
                      <input
                        id="pin-new"
                        type="password"
                        inputMode={isCloudAuth ? 'text' : 'numeric'}
                        autoComplete="new-password"
                        className={isCloudAuth ? 'input' : 'input font-mono'}
                        value={newPin}
                        onChange={(e) => {
                          setNewPin(e.target.value);
                          if (pinError) setPinError(null);
                        }}
                        placeholder={isCloudAuth ? 'Min 10 characters' : '••••'}
                      />
                    </div>

                    <div className="field">
                      <label htmlFor="pin-confirm" className="field-label">
                        {isCloudAuth ? 'Confirm Password' : 'Confirm PIN'}
                      </label>
                      <input
                        id="pin-confirm"
                        type="password"
                        inputMode={isCloudAuth ? 'text' : 'numeric'}
                        autoComplete="new-password"
                        className={isCloudAuth ? 'input' : 'input font-mono'}
                        value={confirmPin}
                        onChange={(e) => {
                          setConfirmPin(e.target.value);
                          if (pinError) setPinError(null);
                        }}
                        placeholder={isCloudAuth ? 'Re-enter password' : '••••'}
                      />
                    </div>
                  </div>

                  {pinError ? (
                    <span className="field-error" role="alert">
                      {pinError}
                    </span>
                  ) : null}

                  <div className="row-between row-wrap">
                    <span className="field-hint">
                      {isCloudAuth
                        ? 'Minimum 10 characters. Stored hashed via scrypt.'
                        : 'Minimum 4 characters. Stored hashed via scrypt.'}
                    </span>
                    <button type="submit" className="btn btn-primary btn-sm" disabled={savingPin}>
                      <ShieldCheck size={14} />
                      <span>
                        {savingPin
                          ? 'Saving…'
                          : isCloudAuth
                            ? 'Update Password'
                            : pinEnabled
                              ? 'Update PIN'
                              : 'Set PIN Lock'}
                      </span>
                    </button>
                  </div>
                </form>

                {pinEnabled && canDisableLock ? (
                  <>
                    <hr className="section-divider" />

                    <form onSubmit={handleDisablePin} className="stack-sm">
                      <div className="row-sm">
                        <LockOpen size={15} className="text-secondary" />
                        <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>
                          Disable PIN Lock
                        </span>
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
                ) : !canDisableLock ? (
                  <>
                    <hr className="section-divider" />
                    <div className="settings-callout">
                      <strong>Cloud Mode Lock Required:</strong> Disabling authentication is
                      unavailable while <code className="settings-inline-code">MERIDIAN_AUTH_MODE=cloud</code>{' '}
                      is active so your personal financial ledger stays protected online.
                    </div>
                  </>
                ) : null}
              </>
            )}
          </div>
        </section>
        )}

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

            <hr className="section-divider" />

            {/* External Drive Auto-Backup (LaCie) */}
            <div className="stack-sm">
              <div className="row-between row-wrap">
                <div className="row-sm">
                  <HardDrive size={15} className="text-secondary" />
                  <span className="micro-label">External Drive Auto-Backup (LaCie)</span>
                </div>
                <StatusBadge
                  tone={
                    !driveBackupStatus?.configured
                      ? 'neutral'
                      : driveBackupStatus.driveMounted
                        ? 'positive'
                        : 'warning'
                  }
                  dot
                  label={
                    !driveBackupStatus?.configured
                      ? 'Not Configured'
                      : driveBackupStatus.driveMounted
                        ? 'Drive Connected'
                        : 'Drive Unplugged'
                  }
                />
              </div>

              <div className="subtle-panel stack-sm">
                {loadingDriveBackup && !driveBackupStatus ? (
                  <span className="text-secondary" style={{ fontSize: '0.8125rem' }}>
                    Checking external drive backup status…
                  </span>
                ) : (
                  <div className="list-rows" style={{ fontSize: '0.8125rem' }}>
                    <div className="list-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                      <span className="text-secondary">Backup Directory</span>
                      {driveBackupStatus?.backupDir ? (
                        <code className="settings-inline-code">{driveBackupStatus.backupDir}</code>
                      ) : (
                        <span className="text-muted">Not configured</span>
                      )}
                    </div>
                    <div className="list-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                      <span className="text-secondary">Snapshots Stored</span>
                      <span className="tabular-nums" style={{ fontWeight: 600 }}>
                        {driveBackupStatus?.backupCount ?? 0} / {driveBackupStatus?.keepCount ?? 14}{' '}
                        kept
                      </span>
                    </div>
                    <div className="list-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                      <span className="text-secondary">Last Backup</span>
                      <span className="tabular-nums">
                        {formatBackupTimestamp(driveBackupStatus?.lastBackupAt)}
                        {driveBackupStatus?.lastBackupFile ? (
                          <span
                            className="text-muted font-mono"
                            style={{ marginLeft: 8, fontSize: '0.74rem' }}
                          >
                            ({driveBackupStatus.lastBackupFile})
                          </span>
                        ) : null}
                      </span>
                    </div>
                  </div>
                )}

                <div className="row-between row-wrap">
                  <span className="field-hint">
                    {!driveBackupStatus?.configured ? (
                      <>
                        Set <code className="settings-inline-code">MERIDIAN_BACKUP_DIR</code> or run{' '}
                        <code className="settings-inline-code">scripts/lacie/</code> to enable daily
                        atomic snapshots.
                      </>
                    ) : driveBackupStatus.driveMounted ? (
                      'Daily atomic VACUUM INTO snapshots + encrypted vault key backup active.'
                    ) : (
                      'Plug in your LaCie drive to run or resume scheduled atomic snapshots.'
                    )}
                  </span>

                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void handleRunDriveBackup()}
                    disabled={
                      runningDriveBackup ||
                      !driveBackupStatus?.configured ||
                      !driveBackupStatus.driveMounted
                    }
                  >
                    <HardDrive size={14} />
                    <span>{runningDriveBackup ? 'Backing up…' : 'Backup to Drive Now'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Reset Demo Confirmation Modal */}
      <Modal
        open={resetModalOpen}
        onClose={() => setResetModalOpen(false)}
        title="Reset Demo Data"
        subtitle="Re-seed the 12-month sample banking & brokerage ledger."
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

      <Modal
        open={resetTarget !== null}
        onClose={() => {
          if (!resettingPassword) {
            setResetTarget(null);
            setResetNewPassword('');
          }
        }}
        title={resetTarget ? `Reset Password for ${resetTarget.displayName}` : 'Reset Password'}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={resettingPassword}
              onClick={() => {
                setResetTarget(null);
                setResetNewPassword('');
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={resettingPassword || resetNewPassword.length < 4}
              onClick={() => void handleConfirmAdminResetPassword()}
            >
              {resettingPassword ? 'Resetting…' : 'Set New Password'}
            </button>
          </>
        }
      >
        <div className="stack-sm">
          <p className="field-hint" style={{ margin: 0 }}>
            Enter a temporary password (at least 4 characters) for{' '}
            <strong>@{resetTarget?.username}</strong>. This action is recorded in the Admin Audit Trail.
          </p>
          <input
            type="password"
            className="input"
            placeholder="New temporary password"
            aria-label="New temporary password"
            value={resetNewPassword}
            onChange={(e) => setResetNewPassword(e.target.value)}
            autoComplete="new-password"
          />
        </div>
      </Modal>
    </div>
  );
}

export default SettingsPage;
