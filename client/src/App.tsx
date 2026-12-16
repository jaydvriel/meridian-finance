import { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { AppProvider, useApp } from './context/AppContext';
import { Layout } from './components/Layout';
import { PinLockGate } from './components/PinLockGate';
import { ErrorBoundary } from './components/ErrorBoundary';
import { RouteFallback } from './components/RouteFallback';
import { ToastHost } from './components/ui';
import { OverviewPage } from './pages/OverviewPage';

const BankingPage = lazy(() =>
  import('./pages/BankingPage').then((m) => ({ default: m.BankingPage })),
);
const AccountsPage = lazy(() =>
  import('./pages/AccountsPage').then((m) => ({ default: m.AccountsPage })),
);
const BudgetPage = lazy(() =>
  import('./pages/BudgetPage').then((m) => ({ default: m.BudgetPage })),
);
const TransactionsPage = lazy(() =>
  import('./pages/TransactionsPage').then((m) => ({ default: m.TransactionsPage })),
);
const InvestmentsPage = lazy(() =>
  import('./pages/InvestmentsPage').then((m) => ({ default: m.InvestmentsPage })),
);
const StocksPage = lazy(() =>
  import('./pages/StocksPage').then((m) => ({ default: m.StocksPage })),
);
const PlannerPage = lazy(() =>
  import('./pages/PlannerPage').then((m) => ({ default: m.PlannerPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);
const FeaturesPage = lazy(() =>
  import('./pages/FeaturesPage').then((m) => ({ default: m.FeaturesPage })),
);

function AppShell() {
  const {
    pinLocked,
    loading,
    startupError,
    retryStartup,
    currentUser,
    multiUserEnabled,
    authMode,
    pinEnabled,
  } = useApp();
  const location = useLocation();

  if (loading && !pinLocked) {
    return (
      <div className="pin-gate">
        <div className="stack-sm text-center" style={{ alignItems: 'center' }}>
          <span className="font-display" style={{ fontSize: '1.35rem' }}>
            Meridian
          </span>
          <span className="text-muted" style={{ fontSize: '0.875rem' }}>
            Loading local vault…
          </span>
        </div>
      </div>
    );
  }

  if (startupError && !pinLocked) {
    return (
      <div className="pin-gate" role="alert">
        <div className="card" style={{ maxWidth: 420, width: '100%' }}>
          <div className="card-body stack-md" style={{ textAlign: 'center', alignItems: 'center' }}>
            <div className="stack-xs">
              <span className="font-display" style={{ fontSize: '1.35rem' }}>
                Meridian
              </span>
              <h2 className="card-title" style={{ marginTop: 4 }}>
                Your server is taking a brief market halt.
              </h2>
              <p className="card-subtitle">
                Unable to reach your Meridian server right now. Check your Wi-Fi or Tailscale
                connection and try again.
              </p>
            </div>

            <div className="row-sm row-wrap" style={{ justifyContent: 'center' }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  void retryStartup();
                }}
              >
                <RefreshCw size={14} />
                <span>Retry Connection</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => window.location.reload()}
              >
                Reload App
              </button>
            </div>

            <details style={{ width: '100%', textAlign: 'left', fontSize: '0.78rem' }}>
              <summary className="text-muted" style={{ cursor: 'pointer' }}>
                Technical details
              </summary>
              <pre
                className="text-secondary"
                style={{
                  marginTop: 8,
                  padding: 10,
                  borderRadius: 'var(--radius-sm)',
                  backgroundColor: 'var(--bg-subtle)',
                  border: '1px solid var(--border-hairline)',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                {startupError}
              </pre>
            </details>
          </div>
        </div>
      </div>
    );
  }

  const needsInitialProfileSetup =
    !currentUser && !multiUserEnabled && authMode === 'local' && !pinEnabled;

  if (pinLocked || needsInitialProfileSetup) {
    return <PinLockGate />;
  }

  return (
    <Layout>
      <ErrorBoundary key={location.pathname} scope={location.pathname}>
        <Suspense fallback={<RouteFallback />}>
          <div key={location.pathname} className="page-enter">
            <Routes>
              <Route path="/" element={<OverviewPage />} />
              <Route path="/banking" element={<BankingPage />} />
              <Route path="/accounts" element={<AccountsPage />} />
              <Route path="/budget" element={<BudgetPage />} />
              <Route path="/transactions" element={<TransactionsPage />} />
              <Route path="/investments" element={<InvestmentsPage />} />
              <Route path="/stocks" element={<StocksPage />} />
              <Route path="/planner" element={<PlannerPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/features" element={<FeaturesPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </div>
        </Suspense>
      </ErrorBoundary>
    </Layout>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <ErrorBoundary scope="app">
        <AppProvider>
          <AppShell />
          <ToastHost />
        </AppProvider>
      </ErrorBoundary>
    </BrowserRouter>
  );
}

export default App;
