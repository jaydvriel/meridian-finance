import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  Bell,
  CheckCircle2,
  EyeOff,
  Pause,
  Play,
  RotateCcw,
  Search,
  TrendingUp,
  Upload,
} from 'lucide-react';
import './FeatureMiniDemos.css';

export const FEATURE_DEMO_IDS = [
  'privacy-blur',
  'alerts-bell',
  'paired-transfer',
  'cut-audit-budget',
  'budget-six-month',
  'allocation-crossfilter',
  'rebalance-inline',
  'stock-plan-alert',
  'stock-benchmark-overlay',
  'planner-sync',
  'import-sync-flow',
  'command-palette',
  'province-tax-sync',
] as const;

export type FeatureDemoId = (typeof FEATURE_DEMO_IDS)[number];

export type FeatureMiniDemoProps = {
  demoId: FeatureDemoId;
  title?: string;
  compact?: boolean;
  autoPlay?: boolean;
};

const DEFAULT_DEMO_LABELS: Record<FeatureDemoId, string> = {
  'privacy-blur': 'Two-Tap Privacy Blur',
  'alerts-bell': 'Global Alerts Bell and Stock Alert Navigation',
  'paired-transfer': 'Paired Transfer Popover and Matching Leg Highlight',
  'cut-audit-budget': 'Next-Month Cut Audit to Budget Simulator',
  'budget-six-month': 'Interactive 6-Month Spending Trend Chart',
  'allocation-crossfilter': 'Multi-Angle Allocation Donut Cross-Filter',
  'rebalance-inline': 'Inline Target Weights and Use Cash Rebalancer',
  'stock-plan-alert': 'Target Buy Reference Line and Price Alert',
  'stock-benchmark-overlay': 'Inline S&P 500 and TSX Benchmark Chart Lines',
  'planner-sync': 'Retirement to Post-Retirement Live Sync',
  'import-sync-flow': 'CSV Import Receipt to Filtered Ledger',
  'command-palette': 'Global Command Palette Smart Search',
  'province-tax-sync': 'Canadian Province Tax and CPP/QPP Sync',
};

function DemoCursor({ className }: { className: string }) {
  return (
    <div className={`demo-cursor ${className}`} aria-hidden="true">
      <svg className="demo-cursor-svg" width="18" height="20" viewBox="0 0 20 22" fill="none">
        <path
          d="M3 2.2L16.8 11.4L10.3 12.6L13.4 18.7L11.1 19.8L8.0 13.7L3.4 17.5V2.2Z"
          fill="var(--text-primary)"
          stroke="var(--bg-surface)"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

interface MiniDemoStageProps {
  demoId: FeatureDemoId;
  label: string;
  compact: boolean;
  autoPlay: boolean;
  children: ReactNode;
}

function MiniDemoStage({
  demoId,
  label,
  compact,
  autoPlay,
  children,
}: MiniDemoStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(true);
  const [userPaused, setUserPaused] = useState(!autoPlay);
  const [cycleKey, setCycleKey] = useState(0);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    setUserPaused(!autoPlay);
  }, [autoPlay]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setPrefersReducedMotion(mq.matches);
    const onChange = (event: MediaQueryListEvent) => {
      setPrefersReducedMotion(event.matches);
    };
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setInView(entry.isIntersecting);
        }
      },
      { threshold: 0.2 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const isPlaying = !userPaused && inView && !prefersReducedMotion;
  const stageClassName = [
    'demo-stage',
    compact ? 'is-compact' : '',
    !isPlaying ? 'is-paused' : '',
    prefersReducedMotion ? 'is-reduced-motion' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={stageRef}
      className={stageClassName}
      role="region"
      aria-label={label}
      data-demo-id={demoId}
      data-reduced-motion={prefersReducedMotion ? 'true' : 'false'}
    >
      <div className="demo-controls">
        <button
          type="button"
          className="demo-ctrl-btn"
          onClick={() => setUserPaused((prev) => !prev)}
          aria-label={userPaused ? `Play ${label}` : `Pause ${label}`}
          aria-pressed={!userPaused}
          title={userPaused ? 'Play preview' : 'Pause preview'}
        >
          {userPaused ? <Play size={11} aria-hidden="true" /> : <Pause size={11} aria-hidden="true" />}
        </button>
        <button
          type="button"
          className="demo-ctrl-btn"
          onClick={() => {
            setUserPaused(false);
            setCycleKey((prev) => prev + 1);
          }}
          aria-label={`Replay ${label}`}
          title="Replay from start"
        >
          <RotateCcw size={11} aria-hidden="true" />
        </button>
      </div>

      <div key={cycleKey} className="demo-canvas" aria-hidden="true">
        {children}
      </div>
    </div>
  );
}

/* 1. Two-Tap Privacy Blur */
function PrivacyBlurScene() {
  return (
    <div className="demo-scene">
      <div className="demo-window">
        <div className="demo-topbar">
          <span className="demo-brand-dot">
            <span className="demo-dot" />
            <span>Overview</span>
          </span>
          <span className="demo-pill demo-pill--benchmark">
            <EyeOff size={10} />
            <span>Privacy On</span>
          </span>
        </div>

        <div className="demo-pv-grid">
          <div className="demo-mini-card demo-pv-card-1">
            <span className="demo-click-ring demo-click-ring--19" />
            <span className="demo-click-ring demo-click-ring--46" />
            <span className="demo-mini-label">Banking &amp; Cash</span>
            <span className="demo-mini-val demo-pv-amount-1">$140,795</span>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
              <span className="demo-mini-label">2 accounts</span>
              <span className="demo-pv-hint">Tap #2 → Banking</span>
            </div>
          </div>

          <div className="demo-mini-card">
            <span className="demo-mini-label">Net Worth</span>
            <span className="demo-mini-val demo-pv-amount-2">$312,480</span>
            <span className="demo-mini-label">CAD total</span>
          </div>
        </div>

        <div className="demo-pv-dest">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span className="demo-pill demo-pill--positive">Banking · /banking</span>
            <span className="demo-mini-val demo-num" style={{ fontSize: '0.78rem' }}>
              $140,795
            </span>
          </div>
          <div className="demo-pv-dest-row">
            <span>Desjardins Chequing</span>
            <strong className="demo-num">$14,295</strong>
          </div>
          <div className="demo-pv-dest-row">
            <span>EQ Bank HISA</span>
            <strong className="demo-num">$126,500</strong>
          </div>
        </div>
      </div>
      <DemoCursor className="demo-cursor--privacy" />
    </div>
  );
}

/* 2. Global Alerts Bell */
function AlertsBellScene() {
  return (
    <div className="demo-scene">
      <div className="demo-window">
        <div className="demo-topbar demo-topbar--bare">
          <div className="demo-alerts-topbar-inner">
            <span className="demo-brand-dot">
              <span className="demo-dot" />
              <span>Portfolio</span>
            </span>
            <div className="demo-bell-btn">
              <Bell size={11} />
              <span className="demo-bell-badge demo-num">3</span>
              <span className="demo-click-ring demo-click-ring--19" />
            </div>
          </div>
        </div>

        <div className="demo-alerts-backdrop">
          <div className="demo-mini-card">
            <span className="demo-mini-label">Net Worth</span>
            <span className="demo-mini-val">$312,480</span>
            <span className="demo-mini-label">+2.4% 30d</span>
          </div>
          <div className="demo-mini-card">
            <span className="demo-mini-label">Watchlist</span>
            <span className="demo-mini-val">6 stocks</span>
            <span className="demo-mini-label">1 triggered</span>
          </div>
        </div>

        <div className="demo-alerts-popover">
          <div style={{ fontSize: '0.6rem', fontWeight: 700, color: 'var(--text-muted)', padding: '0 2px' }}>
            Alerts (3)
          </div>
          <div className="demo-alert-row demo-alert-row--aapl">
            <span className="demo-click-ring demo-click-ring--47" />
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 600 }}>
              <TrendingUp size={10} style={{ color: 'var(--positive)' }} />
              <span>AAPL ≤ $172</span>
            </span>
            <span className="demo-pill demo-pill--positive">Target hit</span>
          </div>
          <div className="demo-alert-row">
            <span style={{ color: 'var(--text-secondary)' }}>Hydro-Québec</span>
            <span className="demo-mini-label">Due 2d</span>
          </div>
        </div>

        <div className="demo-alerts-dest">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontWeight: 700, fontSize: '0.72rem' }}>Stocks · My Plan</span>
            <span className="demo-pill demo-pill--benchmark demo-num">AAPL $171.40</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 6px', borderRadius: 'var(--radius-sm)', backgroundColor: 'var(--bg-subtle)' }}>
            <span style={{ fontSize: '0.66rem', color: 'var(--text-secondary)' }}>Target Buy $172.00</span>
            <span className="demo-pill demo-pill--positive">Alert Triggered</span>
          </div>
          <div className="demo-alerts-toast">
            <CheckCircle2 size={11} />
            <span>Opened AAPL · My Plan</span>
          </div>
        </div>
      </div>
      <DemoCursor className="demo-cursor--alerts" />
    </div>
  );
}

/* 3. Paired Transfer Popover */
function PairedTransferScene() {
  return (
    <div className="demo-scene">
      <div className="demo-window">
        <div className="demo-topbar">
          <span className="demo-brand-dot">
            <span className="demo-dot" />
            <span>Transactions</span>
          </span>
          <span className="demo-pill">Ledger · 3 rows</span>
        </div>

        <div className="demo-tx-rows">
          <div className="demo-tx-row">
            <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              Transfer to EQ
            </span>
            <span className="demo-pill demo-pill--benchmark demo-paired-pill">
              <ArrowLeftRight size={9} />
              <span>Paired</span>
              <span className="demo-click-ring demo-click-ring--19" />
            </span>
            <span className="demo-num" style={{ textAlign: 'right', fontWeight: 600 }}>
              -$2,500
            </span>
          </div>

          <div className="demo-tx-row">
            <span style={{ color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              Metro Plus #214
            </span>
            <span className="demo-mini-label" style={{ textAlign: 'center' }}>Groceries</span>
            <span className="demo-num" style={{ textAlign: 'right' }}>-$94.30</span>
          </div>

          <div className="demo-tx-row demo-tx-row--target">
            <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              From Chequing
            </span>
            <span className="demo-pill demo-pill--positive demo-matched-pill">Matched</span>
            <span className="demo-num" style={{ textAlign: 'right', fontWeight: 600, color: 'var(--positive)' }}>
              +$2,500
            </span>
          </div>
        </div>

        <div className="demo-pair-popover">
          <div className="demo-pair-menu-item demo-pair-menu-item--view">
            <span className="demo-click-ring demo-click-ring--46" />
            <ArrowLeftRight size={10} />
            <span>View paired leg</span>
          </div>
          <div className="demo-pair-menu-item demo-pair-menu-item--danger">
            <span>Unmark transfer</span>
          </div>
        </div>
      </div>
      <DemoCursor className="demo-cursor--paired" />
    </div>
  );
}

/* 4. Next-Month Cut Audit -> Budget Simulator */
function CutAuditBudgetScene() {
  return (
    <div className="demo-scene">
      <div className="demo-window">
        <div className="demo-topbar">
          <span className="demo-brand-dot">
            <span className="demo-dot" />
            <span>Cut Audit</span>
          </span>
          <span className="demo-pill demo-pill--negative demo-num">Remove $184/mo</span>
        </div>

        <div className="demo-audit-layer-a">
          <div className="demo-audit-banner">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
              <span style={{ fontSize: '0.625rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                Next-Month Cut Audit
              </span>
              <span className="demo-num" style={{ fontSize: '0.6rem', color: 'var(--negative)', fontWeight: 600 }}>
                3 items · $184/mo
              </span>
            </div>
            <div className="demo-btn demo-audit-cta">
              <span className="demo-click-ring demo-click-ring--22" />
              <span>Simulate in Budget</span>
              <ArrowRight size={10} />
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div className="demo-import-ledger-row">
              <span>Dining &amp; Takeout</span>
              <span className="demo-pill demo-pill--negative demo-num">Remove · -$160</span>
            </div>
            <div className="demo-import-ledger-row">
              <span>StreamPlus Monthly</span>
              <span className="demo-pill demo-pill--negative demo-num">Remove · -$24</span>
            </div>
          </div>
        </div>

        <div className="demo-audit-layer-b">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontWeight: 700, fontSize: '0.7rem' }}>Budget Categories</span>
            <span className="demo-pill demo-pill--positive demo-num">Simulated -$184/mo</span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.64rem' }}>
              <span>Dining</span>
              <span className="demo-num" style={{ fontWeight: 600 }}>$252 / $350</span>
            </div>
            <div className="demo-budget-bar-track">
              <div className="demo-budget-bar-fill--dining" />
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.64rem' }}>
              <span>Subscriptions</span>
              <span className="demo-num" style={{ fontWeight: 600, color: 'var(--positive)' }}>$32 / $60</span>
            </div>
            <div className="demo-budget-bar-track">
              <div className="demo-budget-bar-fill--subs" />
            </div>
          </div>
        </div>
      </div>
      <DemoCursor className="demo-cursor--audit" />
    </div>
  );
}

/* 5. Budget 6-Month Chart */
const SIX_MONTH_BARS = [
  { label: 'Jul', bud: 68, spent: 56, over: false },
  { label: 'Aug', bud: 68, spent: 64, over: false },
  { label: 'Sep', bud: 68, spent: 60, over: false },
  { label: 'Oct', bud: 68, spent: 52, over: false },
  { label: 'Nov', bud: 68, spent: 76, over: true },
  { label: 'Dec', bud: 68, spent: 66, over: false },
] as const;

function BudgetSixMonthScene() {
  return (
    <div className="demo-scene">
      <div className="demo-window">
        <div className="demo-topbar">
          <span className="demo-brand-dot">
            <span className="demo-dot" />
            <span>6-Month Trend</span>
          </span>
          <div style={{ position: 'relative', display: 'inline-flex', justifyContent: 'flex-end', minWidth: 92 }}>
            <span className="demo-pill demo-num demo-6m-kpi-dec">Dec · $3,180</span>
            <span className="demo-pill demo-pill--positive demo-num demo-6m-kpi-oct">Oct · $2,640</span>
          </div>
        </div>

        <div className="demo-6m-chart">
          {SIX_MONTH_BARS.map((m) => {
            const isOct = m.label === 'Oct';
            const isDec = m.label === 'Dec';
            return (
              <div key={m.label} className="demo-6m-col">
                <div className="demo-6m-bars">
                  <div className="demo-6m-bar-bud" style={{ height: `${m.bud}%` }} />
                  <div
                    className={[
                      'demo-6m-bar-spent',
                      m.over ? 'demo-6m-bar-spent--over' : '',
                      isOct ? 'demo-6m-bar-spent--oct' : '',
                      isDec ? 'demo-6m-bar-spent--dec' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    style={{ height: `${m.spent}%`, position: 'relative' }}
                  >
                    {isOct ? <span className="demo-click-ring demo-click-ring--22" /> : null}
                  </div>
                </div>
                <span
                  className={[
                    'demo-6m-pill',
                    isOct ? 'demo-6m-pill--oct' : '',
                    isDec ? 'demo-6m-pill--dec' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  {m.label}
                </span>
              </div>
            );
          })}
        </div>
      </div>
      <DemoCursor className="demo-cursor--sixmonth" />
    </div>
  );
}

/* 6. Allocation Donut Cross-Filter */
function AllocationCrossfilterScene() {
  return (
    <div className="demo-scene">
      <div className="demo-window">
        <div className="demo-topbar">
          <span className="demo-brand-dot">
            <span className="demo-dot" />
            <span>Allocation</span>
          </span>
          <span className="demo-pill demo-pill--positive demo-alloc-filter-badge">
            US Equity (2)
          </span>
        </div>

        <div className="demo-alloc-grid">
          <div className="demo-alloc-donut-wrap">
            <svg className="demo-alloc-svg" viewBox="0 0 110 110">
              <g className="demo-alloc-wedge-other">
                <circle
                  cx="55"
                  cy="55"
                  r="34"
                  fill="none"
                  stroke="var(--chart-2)"
                  strokeWidth="15"
                  strokeDasharray="57.82 155.81"
                  strokeDashoffset="-94"
                  transform="rotate(-90 55 55)"
                />
                <circle
                  cx="55"
                  cy="55"
                  r="34"
                  fill="none"
                  stroke="var(--chart-3)"
                  strokeWidth="15"
                  strokeDasharray="36.45 177.18"
                  strokeDashoffset="-153.82"
                  transform="rotate(-90 55 55)"
                />
                <circle
                  cx="55"
                  cy="55"
                  r="34"
                  fill="none"
                  stroke="var(--chart-4)"
                  strokeWidth="15"
                  strokeDasharray="19.36 194.27"
                  strokeDashoffset="-192.27"
                  transform="rotate(-90 55 55)"
                />
              </g>
              <g className="demo-alloc-wedge-us">
                <circle
                  cx="55"
                  cy="55"
                  r="34"
                  fill="none"
                  stroke="var(--chart-1)"
                  strokeWidth="15"
                  strokeDasharray="92 121.63"
                  strokeDashoffset="0"
                  transform="rotate(-90 55 55)"
                />
              </g>
            </svg>
            <span className="demo-alloc-ring-anchor">
              <span className="demo-click-ring demo-click-ring--22" />
            </span>
            <div className="demo-alloc-center">
              <div className="demo-alloc-center-total">
                <div style={{ fontSize: '0.5625rem', color: 'var(--text-muted)' }}>Total</div>
                <div className="demo-num" style={{ fontSize: '0.7rem', fontWeight: 700 }}>$124k</div>
              </div>
              <div className="demo-alloc-center-us">
                <div style={{ fontSize: '0.5625rem', color: 'var(--accent-primary)', fontWeight: 600 }}>US Eq</div>
                <div className="demo-num" style={{ fontSize: '0.7rem', fontWeight: 700 }}>44%</div>
              </div>
            </div>
          </div>

          <div className="demo-alloc-holdings">
            <div className="demo-alloc-row demo-alloc-row--us">
              <span style={{ fontWeight: 700 }}>VFV.TO</span>
              <span className="demo-num" style={{ fontWeight: 600 }}>$38.4k</span>
            </div>
            <div className="demo-alloc-row demo-alloc-row--other">
              <span>XIC.TO</span>
              <span className="demo-num">$24.1k</span>
            </div>
            <div className="demo-alloc-row demo-alloc-row--us">
              <span style={{ fontWeight: 700 }}>AAPL</span>
              <span className="demo-num" style={{ fontWeight: 600 }}>$16.2k</span>
            </div>
            <div className="demo-alloc-row demo-alloc-row--other">
              <span>ZAG.TO</span>
              <span className="demo-num">$19.8k</span>
            </div>
          </div>
        </div>
      </div>
      <DemoCursor className="demo-cursor--alloc" />
    </div>
  );
}

/* 7. Inline Target Weights & Use Cash Rebalancer */
function RebalanceInlineScene() {
  return (
    <div className="demo-scene">
      <div className="demo-window">
        <div className="demo-topbar">
          <span className="demo-brand-dot">
            <span className="demo-dot" />
            <span>Rebalance</span>
          </span>
          <span className="demo-pill">Target 100%</span>
        </div>

        <div className="demo-reb-toolbar">
          <div className="demo-reb-input">
            <span style={{ color: 'var(--text-muted)' }}>Cash</span>
            <span className="demo-swap-wrap demo-num">
              <span className="demo-swap-a demo-swap-a--27">$1,000</span>
              <span className="demo-swap-b demo-swap-b--27" style={{ color: 'var(--accent-primary)' }}>
                $2,450
              </span>
            </span>
          </div>

          <div className="demo-btn demo-reb-cash-btn">
            <span className="demo-click-ring demo-click-ring--22" />
            <span className="demo-num">Use Cash ($2,450)</span>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div className="demo-reb-row">
            <span style={{ fontWeight: 700 }}>VFV.TO</span>
            <span className="demo-num" style={{ color: 'var(--text-muted)' }}>35%</span>
            <span className="demo-reb-target-box demo-num">
              <span className="demo-swap-wrap">
                <span className="demo-swap-a demo-swap-a--14">35%</span>
                <span className="demo-swap-b demo-swap-b--14" style={{ color: 'var(--accent-primary)' }}>
                  40%
                </span>
              </span>
            </span>
            <span className="demo-pill demo-pill--positive demo-reb-buy-pill demo-num">
              +4 BUY VFV.TO
            </span>
          </div>

          <div className="demo-reb-row">
            <span style={{ fontWeight: 600 }}>XIC.TO</span>
            <span className="demo-num" style={{ color: 'var(--text-muted)' }}>30%</span>
            <span className="demo-reb-target-box demo-num">30%</span>
            <span className="demo-mini-label" style={{ textAlign: 'right' }}>On target</span>
          </div>
        </div>
      </div>
      <DemoCursor className="demo-cursor--rebalance" />
    </div>
  );
}

/* 8. Stock Plan Target Buy & 1-Click Alert */
function StockPlanAlertScene() {
  return (
    <div className="demo-scene">
      <div className="demo-window">
        <div className="demo-topbar">
          <span className="demo-brand-dot">
            <span className="demo-dot" />
            <span>Stocks · AAPL</span>
          </span>
          <span className="demo-pill demo-num">$178.40</span>
        </div>

        <div className="demo-stock-bar">
          <span className="demo-pill demo-pill--benchmark demo-num" style={{ justifyContent: 'center' }}>
            Target Buy $172
          </span>
          <div className="demo-btn demo-stock-create-btn">
            <span className="demo-click-ring demo-click-ring--22" />
            <Bell size={10} />
            <span className="demo-swap-wrap">
              <span className="demo-swap-a demo-swap-a--27">Create Alert</span>
              <span className="demo-swap-b demo-swap-b--27">Alert On</span>
            </span>
          </div>
        </div>

        <div className="demo-stock-chart-box">
          <svg className="demo-stock-svg" viewBox="0 0 320 80" preserveAspectRatio="none">
            <line x1="0" y1="20" x2="320" y2="20" stroke="var(--chart-grid)" strokeWidth="1" />
            <line x1="0" y1="42" x2="320" y2="42" stroke="var(--chart-grid)" strokeWidth="1" />
            <line x1="0" y1="64" x2="320" y2="64" stroke="var(--chart-grid)" strokeWidth="1" />
            <path
              d="M6 28 L58 22 L108 33 L158 52 L208 42 L262 29 L314 23"
              fill="none"
              stroke="var(--chart-2)"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <line
              className="demo-stock-target-line"
              x1="6"
              y1="57"
              x2="314"
              y2="57"
              stroke="var(--positive)"
              strokeWidth="1.8"
              strokeDasharray="5 4"
            />
          </svg>
          <span className="demo-pill demo-pill--positive demo-stock-target-tag demo-num">
            <Bell size={9} />
            <span>Target Buy $172</span>
          </span>
        </div>
      </div>
      <DemoCursor className="demo-cursor--stock" />
    </div>
  );
}

/* 8b. Inline Benchmark Lines Overlay (S&P 500 + TSX) */
function StockBenchmarkOverlayScene() {
  return (
    <div className="demo-scene">
      <div className="demo-window">
        <div className="demo-topbar">
          <span className="demo-brand-dot">
            <span className="demo-dot" />
            <span>Stocks · AAPL</span>
          </span>
          <span className="demo-pill demo-pill--positive demo-num">+14.2% · 1Y</span>
        </div>

        <div className="demo-bench-bar">
          <div className="demo-bench-pill demo-bench-pill--sp500">
            <span className="demo-click-ring demo-click-ring--22" />
            <span className="demo-bench-dot demo-bench-dot--sp500" />
            <span>S&amp;P 500</span>
            <span className="demo-bench-pct demo-bench-pct--sp500 demo-num">+9.4%</span>
          </div>
          <div className="demo-bench-pill demo-bench-pill--tsx">
            <span className="demo-click-ring demo-click-ring--46" />
            <span className="demo-bench-dot demo-bench-dot--tsx" />
            <span>TSX</span>
            <span className="demo-bench-pct demo-bench-pct--tsx demo-num">+11.8%</span>
          </div>
          <div className="demo-bench-pill demo-bench-pill--idle">
            <span className="demo-bench-dot demo-bench-dot--nasdaq" />
            <span>Nasdaq</span>
          </div>
        </div>

        <div className="demo-stock-chart-box">
          <svg className="demo-stock-svg" viewBox="0 0 320 80" preserveAspectRatio="none">
            <line x1="0" y1="20" x2="320" y2="20" stroke="var(--chart-grid)" strokeWidth="1" />
            <line x1="0" y1="42" x2="320" y2="42" stroke="var(--chart-grid)" strokeWidth="1" />
            <line x1="0" y1="64" x2="320" y2="64" stroke="var(--chart-grid)" strokeWidth="1" />
            <path
              d="M6 58 L58 50 L108 55 L158 38 L208 32 L262 24 L314 16"
              fill="none"
              stroke="var(--chart-1)"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              className="demo-bench-line demo-bench-line--sp500"
              d="M6 58 L58 54 L108 51 L158 46 L208 42 L262 36 L314 31"
              fill="none"
              stroke="var(--chart-2)"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              className="demo-bench-line demo-bench-line--tsx"
              d="M6 58 L58 52 L108 48 L158 44 L208 36 L262 32 L314 25"
              fill="none"
              stroke="var(--chart-3)"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
      </div>
      <DemoCursor className="demo-cursor--bench" />
    </div>
  );
}

/* 9. Retirement -> Post-Retirement Live Sync */
function PlannerSyncScene() {
  return (
    <div className="demo-scene">
      <div className="demo-window">
        <div className="demo-topbar demo-topbar--bare">
          <div className="demo-plan-seg">
            <div className="demo-plan-tab demo-plan-tab--ret">Retirement</div>
            <div className="demo-plan-tab demo-plan-tab--post">
              <span className="demo-click-ring demo-click-ring--45" />
              <span>Post-Retirement</span>
            </div>
          </div>
        </div>

        <div className="demo-plan-layer-a">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.66rem' }}>
              <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>Monthly Savings</span>
              <span className="demo-swap-wrap demo-num" style={{ fontWeight: 700 }}>
                <span className="demo-swap-a demo-swap-a--20">$1,800/mo</span>
                <span className="demo-swap-b demo-swap-b--20" style={{ color: 'var(--accent-primary)' }}>
                  $2,400/mo
                </span>
              </span>
            </div>
            <div className="demo-plan-slider-wrap">
              <div className="demo-plan-slider-track">
                <div className="demo-plan-slider-fill" />
              </div>
              <div className="demo-plan-slider-thumb" />
            </div>
          </div>

          <div className="demo-mini-card" style={{ flexDirection: 'row', alignItems: 'center' }}>
            <span className="demo-mini-label">Nest Egg at Age 62</span>
            <span className="demo-swap-wrap demo-num" style={{ fontWeight: 700, fontSize: '0.84rem' }}>
              <span className="demo-swap-a demo-swap-a--20">$1.18M</span>
              <span className="demo-swap-b demo-swap-b--20" style={{ color: 'var(--positive)' }}>
                $1.34M
              </span>
            </span>
          </div>
        </div>

        <div className="demo-plan-layer-b">
          <div className="demo-plan-buckets">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 6px', borderRadius: 'var(--radius-sm)', backgroundColor: 'var(--bg-subtle)', fontSize: '0.64rem' }}>
              <span>TFSA</span>
              <strong className="demo-num">$285k</strong>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 6px', borderRadius: 'var(--radius-sm)', backgroundColor: 'var(--bg-subtle)', fontSize: '0.64rem' }}>
              <span>RRSP</span>
              <strong className="demo-num">$640k</strong>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.625rem' }}>
            <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>Portfolio Runway</span>
            <span className="demo-pill demo-pill--positive">Age 95+ · Synced</span>
          </div>

          <div className="demo-plan-runway">
            <div className="demo-plan-runway-bar" style={{ height: '94%' }} />
            <div className="demo-plan-runway-bar" style={{ height: '86%' }} />
            <div className="demo-plan-runway-bar" style={{ height: '76%' }} />
            <div className="demo-plan-runway-bar" style={{ height: '64%' }} />
            <div className="demo-plan-runway-bar" style={{ height: '52%' }} />
          </div>
        </div>
      </div>
      <DemoCursor className="demo-cursor--planner" />
    </div>
  );
}

/* 10. CSV Import Receipt -> Filtered Ledger */
function ImportSyncFlowScene() {
  return (
    <div className="demo-scene">
      <div className="demo-window">
        <div className="demo-topbar">
          <span className="demo-brand-dot">
            <span className="demo-dot" />
            <span>Accounts · Import</span>
          </span>
          <span className="demo-pill">
            <Upload size={9} />
            <span>Import CSV</span>
          </span>
        </div>

        <div className="demo-import-layer-a">
          <div className="demo-import-receipt">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span className="demo-pill demo-pill--positive">Import Complete</span>
              <span className="demo-num" style={{ fontSize: '0.66rem', fontWeight: 700, color: 'var(--positive)' }}>
                42 rows
              </span>
            </div>
            <div style={{ fontSize: '0.65rem', color: 'var(--text-secondary)' }}>
              NBDB Chequing · 42 imported, 2 dupes skipped.
            </div>
            <div className="demo-import-actions">
              <div className="demo-btn demo-btn--primary demo-import-view-btn">
                <span className="demo-click-ring demo-click-ring--22" />
                <span>View Imported</span>
                <ArrowRight size={10} />
              </div>
              <span className="demo-mini-label" style={{ textAlign: 'right' }}>Batch #42</span>
            </div>
          </div>
        </div>

        <div className="demo-import-layer-b">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontWeight: 700, fontSize: '0.68rem' }}>Transactions · Filtered</span>
            <span className="demo-pill demo-pill--positive demo-num">Batch #42 · 42 rows</span>
          </div>
          <div className="demo-import-ledger-row">
            <span style={{ fontWeight: 600 }}>VFV.TO · Buy 10</span>
            <span className="demo-num">-$1,420.00</span>
          </div>
          <div className="demo-import-ledger-row">
            <span style={{ fontWeight: 600 }}>XEQT.TO · Dividend</span>
            <span className="demo-num" style={{ color: 'var(--positive)' }}>+$88.40</span>
          </div>
          <div className="demo-import-ledger-row">
            <span style={{ fontWeight: 600 }}>Payroll Deposit</span>
            <span className="demo-num" style={{ color: 'var(--positive)' }}>+$3,240.00</span>
          </div>
        </div>
      </div>
      <DemoCursor className="demo-cursor--import" />
    </div>
  );
}

/* 11. Global Command Palette (⌘K) */
function CommandPaletteScene() {
  return (
    <div className="demo-scene">
      <div className="demo-window">
        <div className="demo-topbar demo-topbar--bare">
          <div className="demo-cmd-topbar">
            <span className="demo-brand-dot">
              <span className="demo-dot" />
              <span>Meridian</span>
            </span>
            <div className="demo-cmd-search-pill">
              <span className="demo-click-ring demo-click-ring--18" />
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <Search size={9} />
                <span>Search…</span>
              </span>
              <span className="demo-cmd-kbd">⌘K</span>
            </div>
            <span />
          </div>
        </div>

        <div className="demo-alerts-backdrop">
          <div className="demo-mini-card">
            <span className="demo-mini-label">Net Worth</span>
            <span className="demo-mini-val">$312,480</span>
          </div>
          <div className="demo-mini-card">
            <span className="demo-mini-label">Savings</span>
            <span className="demo-mini-val">28.4%</span>
          </div>
        </div>

        <div className="demo-cmd-modal">
          <div className="demo-cmd-input-row">
            <Search size={10} style={{ color: 'var(--accent-primary)', flexShrink: 0 }} />
            <span className="demo-cmd-typed">hide my balances</span>
          </div>
          <div className="demo-cmd-result demo-cmd-result--top">
            <span className="demo-click-ring demo-click-ring--49" />
            <span style={{ fontWeight: 700 }}>Two-Tap Privacy Blur</span>
            <span className="demo-pill demo-pill--positive">Overview</span>
          </div>
          <div className="demo-cmd-result">
            <span style={{ color: 'var(--text-secondary)' }}>Privacy Blur Default</span>
            <span className="demo-pill">Settings</span>
          </div>
        </div>

        <div className="demo-cmd-dest">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span className="demo-pill demo-pill--positive">
              <EyeOff size={10} />
              <span>Two-Tap Privacy Blur</span>
            </span>
            <span className="demo-mini-label">Opened via ⌘K</span>
          </div>
          <div className="demo-mini-card">
            <span className="demo-mini-label">Banking &amp; Cash</span>
            <span className="demo-mini-val">$140,795</span>
          </div>
        </div>
      </div>
      <DemoCursor className="demo-cursor--cmd" />
    </div>
  );
}

/* 12. 13-Province Tax & CPP/QPP Sync */
function ProvinceTaxSyncScene() {
  return (
    <div className="demo-scene">
      <div className="demo-window">
        <div className="demo-topbar">
          <span className="demo-brand-dot">
            <span className="demo-dot" />
            <span>Settings · Tax</span>
          </span>
          <span className="demo-pill demo-pill--positive">2026 Engine</span>
        </div>

        <div className="demo-tax-bar">
          <span style={{ fontSize: '0.66rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
            Province
          </span>
          <div className="demo-tax-pills">
            <span className="demo-tax-pill demo-tax-pill--qc">QC</span>
            <span className="demo-tax-pill demo-tax-pill--on">
              <span className="demo-click-ring demo-click-ring--22" />
              <span>ON</span>
            </span>
            <span className="demo-tax-pill">BC</span>
          </div>
        </div>

        <div className="demo-tax-cards">
          <div className="demo-mini-card demo-tax-card-sync">
            <span className="demo-mini-label">Statutory Pension</span>
            <div className="demo-tax-swap-wrap">
              <div className="demo-tax-qc-state">
                <div className="demo-mini-val" style={{ fontSize: '0.82rem' }}>QPP (RRQ)</div>
                <div className="demo-mini-label demo-num">6.40% · + QPIP</div>
              </div>
              <div className="demo-tax-on-state">
                <div className="demo-mini-val" style={{ fontSize: '0.82rem', color: 'var(--accent-primary)' }}>
                  CPP
                </div>
                <div className="demo-mini-label demo-num">5.95% · EI only</div>
              </div>
            </div>
          </div>

          <div className="demo-mini-card demo-tax-card-sync">
            <span className="demo-mini-label">Marginal Bracket</span>
            <div className="demo-tax-swap-wrap">
              <div className="demo-tax-qc-state">
                <div className="demo-mini-val demo-num" style={{ fontSize: '0.82rem' }}>QC · 37.1%</div>
                <div className="demo-mini-label">Fed + Revenu QC</div>
              </div>
              <div className="demo-tax-on-state">
                <div className="demo-mini-val demo-num" style={{ fontSize: '0.82rem', color: 'var(--positive)' }}>
                  ON · 29.6%
                </div>
                <div className="demo-mini-label">Ontario synced</div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <DemoCursor className="demo-cursor--tax" />
    </div>
  );
}

const DEMO_RENDERERS: Record<FeatureDemoId, () => ReactNode> = {
  'privacy-blur': () => <PrivacyBlurScene />,
  'alerts-bell': () => <AlertsBellScene />,
  'paired-transfer': () => <PairedTransferScene />,
  'cut-audit-budget': () => <CutAuditBudgetScene />,
  'budget-six-month': () => <BudgetSixMonthScene />,
  'allocation-crossfilter': () => <AllocationCrossfilterScene />,
  'rebalance-inline': () => <RebalanceInlineScene />,
  'stock-plan-alert': () => <StockPlanAlertScene />,
  'stock-benchmark-overlay': () => <StockBenchmarkOverlayScene />,
  'planner-sync': () => <PlannerSyncScene />,
  'import-sync-flow': () => <ImportSyncFlowScene />,
  'command-palette': () => <CommandPaletteScene />,
  'province-tax-sync': () => <ProvinceTaxSyncScene />,
};

export function FeatureMiniDemo({
  demoId,
  title,
  compact = false,
  autoPlay = true,
}: FeatureMiniDemoProps) {
  const label = title ? `${title} preview` : DEFAULT_DEMO_LABELS[demoId];
  const renderScene = DEMO_RENDERERS[demoId];

  return (
    <MiniDemoStage demoId={demoId} label={label} compact={compact} autoPlay={autoPlay}>
      {renderScene()}
    </MiniDemoStage>
  );
}
