import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppProvider, useApp } from './context/AppContext';
import { Layout } from './components/Layout';
import { PinLockGate } from './components/PinLockGate';
import { ToastHost } from './components/ui';
import { OverviewPage } from './pages/OverviewPage';
import { BankingPage } from './pages/BankingPage';
import { AccountsPage } from './pages/AccountsPage';
import { BudgetPage } from './pages/BudgetPage';
import { TransactionsPage } from './pages/TransactionsPage';
import { InvestmentsPage } from './pages/InvestmentsPage';
import { StocksPage } from './pages/StocksPage';
import { PlannerPage } from './pages/PlannerPage';
import { SettingsPage } from './pages/SettingsPage';

function AppShell() {
  const { pinLocked, loading, currentUser, multiUserEnabled, authMode, pinEnabled } = useApp();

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

  const needsInitialProfileSetup =
    !currentUser && !multiUserEnabled && authMode === 'local' && !pinEnabled;

  if (pinLocked || needsInitialProfileSetup) {
    return <PinLockGate />;
  }

  return (
    <Layout>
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
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AppProvider>
        <AppShell />
        <ToastHost />
      </AppProvider>
    </BrowserRouter>
  );
}

export default App;
