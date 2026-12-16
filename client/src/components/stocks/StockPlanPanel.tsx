import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell, Check, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { api, type StockAlertDto, type StockAlertKind, type StockPlanDto } from '../../api/client';
import { useOptionalApp } from '../../context/AppContext';
import { formatCurrency, formatNumber } from '../../utils/format';
import { buildInvestmentsHref } from '../../utils/navigation';

const KIND_LABELS: Record<StockAlertKind, string> = {
  above: 'Price above',
  below: 'Price below',
  move_pct: 'Daily move over %',
  near_52w_high: 'Near 52-week high',
  near_52w_low: 'Near 52-week low',
};
const PRESET_TAGS = ['Core', 'Dividend', 'Speculative'];

function formatAlertPrice(val: number, currency?: string): string {
  const code = (currency || 'USD').toUpperCase();
  if (code === 'CAD' || code === 'USD') {
    return formatCurrency(val, code);
  }
  return `${formatNumber(val, 2)} ${code}`;
}

function alertText(a: StockAlertDto, currency?: string): string {
  if (a.kind === 'near_52w_high' || a.kind === 'near_52w_low') return KIND_LABELS[a.kind];
  if (a.kind === 'move_pct') return `Daily move over ${a.threshold}%`;
  return `${KIND_LABELS[a.kind]} ${formatAlertPrice(a.threshold, currency)}`;
}

export interface StockPlanPanelProps {
  symbol: string;
  price: number | null;
  currency?: string;
  securityName?: string;
  sector?: string | null;
  isOwned?: boolean;
  onPlanChange?: (plan: StockPlanDto) => void;
  onAlertsChange?: (alerts: StockAlertDto[]) => void;
}

export function StockPlanPanel({
  symbol,
  price,
  currency,
  securityName,
  sector,
  isOwned = false,
  onPlanChange,
  onAlertsChange,
}: StockPlanPanelProps) {
  const app = useOptionalApp();
  const workspace = app?.workspace ?? 'demo';
  const refreshKey = app?.refreshKey ?? 0;

  const [plan, setPlan] = useState<StockPlanDto | null>(null);
  const [buy, setBuy] = useState('');
  const [sell, setSell] = useState('');
  const [thesis, setThesis] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [alerts, setAlerts] = useState<StockAlertDto[]>([]);
  const [kind, setKind] = useState<StockAlertKind>('above');
  const [threshold, setThreshold] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [justArmedId, setJustArmedId] = useState<string | null>(null);
  const [justArmedKind, setJustArmedKind] = useState<'buy' | 'sell' | null>(null);
  const loadSeqRef = useRef(0);
  const armedTimerRef = useRef<number | null>(null);

  const flashArmedState = useCallback((id: string | null, quickKind: 'buy' | 'sell' | null = null) => {
    if (armedTimerRef.current !== null) {
      window.clearTimeout(armedTimerRef.current);
    }
    setJustArmedId(id);
    setJustArmedKind(quickKind);
    armedTimerRef.current = window.setTimeout(() => {
      setJustArmedId(null);
      setJustArmedKind(null);
      armedTimerRef.current = null;
    }, 1800);
  }, []);

  useEffect(() => {
    return () => {
      if (armedTimerRef.current !== null) {
        window.clearTimeout(armedTimerRef.current);
      }
    };
  }, []);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      const [p, a] = await Promise.all([api.stocks.plan(symbol), api.stocks.alerts(symbol)]);
      if (seq !== loadSeqRef.current) return;
      setPlan(p);
      setBuy(p.targetBuy != null ? String(p.targetBuy) : '');
      setSell(p.targetSell != null ? String(p.targetSell) : '');
      setThesis(p.thesis);
      setTags(p.tags);
      setAlerts(a.alerts);
      onPlanChange?.(p);
      onAlertsChange?.(a.alerts);
    } catch {
      if (seq === loadSeqRef.current) {
        setMsg('Could not load plan.');
      }
    }
  }, [symbol, workspace, refreshKey, onPlanChange, onAlertsChange]);

  useEffect(() => {
    setMsg(null);
    void load();
  }, [load]);

  const num = (s: string) => (s.trim() === '' ? null : Number(s));

  const save = async () => {
    const tb = num(buy);
    const ts = num(sell);
    if ((tb !== null && !(tb > 0)) || (ts !== null && !(ts > 0))) {
      setMsg('Targets must be positive numbers.');
      return;
    }
    try {
      const saved = await api.stocks.savePlan(symbol, { targetBuy: tb, targetSell: ts, thesis, tags });
      setPlan(saved);
      onPlanChange?.(saved);
      app?.bumpRefresh();
      setMsg('Saved.');
    } catch {
      setMsg('Save failed.');
    }
  };

  const addTag = (t: string) => {
    const v = t.trim().slice(0, 24);
    if (!v || tags.includes(v) || tags.length >= 8) return;
    setTags([...tags, v]);
    setTagInput('');
  };

  const addAlert = async () => {
    const is52 = kind === 'near_52w_high' || kind === 'near_52w_low';
    const t = is52 ? 1 : Number(threshold);
    if (!(t > 0)) {
      setMsg('Enter a positive threshold.');
      return;
    }
    try {
      const created = await api.stocks.createAlert({ symbol, kind, threshold: t });
      setThreshold('');
      setMsg(null);
      await load();
      flashArmedState(created.id, null);
      app?.bumpRefresh();
    } catch {
      setMsg('Could not create alert.');
    }
  };

  const createTargetAlert = async (targetKind: 'below' | 'above', rawVal: string) => {
    const t = num(rawVal);
    if (t === null || !(t > 0)) {
      setMsg(
        targetKind === 'below'
          ? 'Enter a positive Target buy price first.'
          : 'Enter a positive Target sell price first.',
      );
      return;
    }
    const existing = alerts.find(
      (a) => !a.triggeredAt && a.kind === targetKind && Math.abs(a.threshold - t) < 0.001,
    );
    if (existing) {
      flashArmedState(existing.id, targetKind === 'below' ? 'buy' : 'sell');
      setMsg(`Active alert armed at ${formatAlertPrice(t, currency)}.`);
      return;
    }
    try {
      const created = await api.stocks.createAlert({ symbol, kind: targetKind, threshold: t });
      setMsg(
        `Created ${targetKind === 'below' ? 'buy' : 'sell'} alert at ${formatAlertPrice(t, currency)}.`,
      );
      await load();
      flashArmedState(created.id, targetKind === 'below' ? 'buy' : 'sell');
      app?.bumpRefresh();
      app?.notify(
        `Alert set: ${symbol} ${targetKind === 'below' ? 'below' : 'above'} ${formatAlertPrice(t, currency)}`,
        'success',
      );
    } catch {
      setMsg('Could not create alert.');
    }
  };

  const handleRearmAlert = async (id: string) => {
    try {
      await api.stocks.rearmAlert(id);
      await load();
      flashArmedState(id, null);
      app?.bumpRefresh();
    } catch {
      setMsg('Could not re-arm alert.');
    }
  };

  const handleDeleteAlert = async (id: string) => {
    try {
      await api.stocks.deleteAlert(id);
      await load();
      app?.bumpRefresh();
    } catch {
      setMsg('Could not delete alert.');
    }
  };

  const buyTargetVal = num(buy);
  const sellTargetVal = num(sell);
  const hasBuyAlert =
    buyTargetVal !== null &&
    buyTargetVal > 0 &&
    alerts.some((a) => !a.triggeredAt && a.kind === 'below' && Math.abs(a.threshold - buyTargetVal) < 0.001);
  const hasSellAlert =
    sellTargetVal !== null &&
    sellTargetVal > 0 &&
    alerts.some((a) => !a.triggeredAt && a.kind === 'above' && Math.abs(a.threshold - sellTargetVal) < 0.001);

  const addHoldingHref = buildInvestmentsHref({
    action: 'add',
    symbol,
    name: securityName,
    currency,
    price: price ?? undefined,
    sector: sector ?? undefined,
  });

  return (
    <div className="stocks-plan">
      <div className="stocks-plan-grid">
        <div className="stocks-plan-field">
          <label htmlFor={`plan-buy-${symbol}`} className="stocks-plan-label">
            Target buy {currency ? `(${currency})` : ''}
          </label>
          <div className="stocks-plan-target-row">
            <input
              id={`plan-buy-${symbol}`}
              className="input"
              inputMode="decimal"
              value={buy}
              onChange={(e) => setBuy(e.target.value)}
              placeholder={price ? price.toFixed(2) : ''}
            />
            <button
              type="button"
              className={`btn btn-sm stocks-plan-alert-quick ${
                hasBuyAlert ? 'is-armed' : 'btn-ghost'
              }${justArmedKind === 'buy' ? ' is-fresh' : ''}`}
              disabled={!(buyTargetVal !== null && buyTargetVal > 0)}
              aria-pressed={hasBuyAlert}
              onClick={() => void createTargetAlert('below', buy)}
              title={
                hasBuyAlert
                  ? 'Buy price alert is armed'
                  : 'Create price-below alert at Target Buy'
              }
            >
              {hasBuyAlert ? (
                <Check size={12} aria-hidden="true" />
              ) : (
                <Bell size={12} aria-hidden="true" />
              )}
              <span>{hasBuyAlert ? 'Alert On' : 'Create Alert'}</span>
            </button>
          </div>
          {hasBuyAlert && buyTargetVal !== null ? (
            <div
              className={`stocks-plan-armed-pill${
                justArmedKind === 'buy' ? ' is-fresh' : ''
              }`}
              role="status"
            >
              <Check size={11} aria-hidden="true" />
              <span>Armed below {formatAlertPrice(buyTargetVal, currency)}</span>
            </div>
          ) : null}
        </div>
        <div className="stocks-plan-field">
          <label htmlFor={`plan-sell-${symbol}`} className="stocks-plan-label">
            Target sell {currency ? `(${currency})` : ''}
          </label>
          <div className="stocks-plan-target-row">
            <input
              id={`plan-sell-${symbol}`}
              className="input"
              inputMode="decimal"
              value={sell}
              onChange={(e) => setSell(e.target.value)}
            />
            <button
              type="button"
              className={`btn btn-sm stocks-plan-alert-quick ${
                hasSellAlert ? 'is-armed' : 'btn-ghost'
              }${justArmedKind === 'sell' ? ' is-fresh' : ''}`}
              disabled={!(sellTargetVal !== null && sellTargetVal > 0)}
              aria-pressed={hasSellAlert}
              onClick={() => void createTargetAlert('above', sell)}
              title={
                hasSellAlert
                  ? 'Sell price alert is armed'
                  : 'Create price-above alert at Target Sell'
              }
            >
              {hasSellAlert ? (
                <Check size={12} aria-hidden="true" />
              ) : (
                <Bell size={12} aria-hidden="true" />
              )}
              <span>{hasSellAlert ? 'Alert On' : 'Create Alert'}</span>
            </button>
          </div>
          {hasSellAlert && sellTargetVal !== null ? (
            <div
              className={`stocks-plan-armed-pill${
                justArmedKind === 'sell' ? ' is-fresh' : ''
              }`}
              role="status"
            >
              <Check size={11} aria-hidden="true" />
              <span>Armed above {formatAlertPrice(sellTargetVal, currency)}</span>
            </div>
          ) : null}
        </div>
      </div>
      <label>
        <span className="stocks-plan-label">Thesis</span>
        <textarea
          className="input stocks-plan-thesis"
          rows={4}
          maxLength={2000}
          value={thesis}
          onChange={(e) => setThesis(e.target.value)}
          placeholder="Why do you own / watch this?"
        />
      </label>
      <div className="stocks-plan-tags">
        {tags.map((t) => (
          <button
            key={t}
            type="button"
            className="stocks-tag is-on"
            onClick={() => setTags(tags.filter((x) => x !== t))}
          >
            {t} ×
          </button>
        ))}
        {PRESET_TAGS.filter((t) => !tags.includes(t)).map((t) => (
          <button key={t} type="button" className="stocks-tag" onClick={() => addTag(t)}>
            + {t}
          </button>
        ))}
        <input
          className="input stocks-tag-input"
          value={tagInput}
          maxLength={24}
          placeholder="Custom tag"
          aria-label="Custom plan tag"
          onChange={(e) => setTagInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addTag(tagInput);
            }
          }}
        />
      </div>
      <div className="row-sm row-wrap">
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void save()}>
          Save plan
        </button>
        {plan?.updatedAt ? (
          <span className="stocks-plan-hint">
            Updated {new Date(plan.updatedAt).toLocaleDateString()}
          </span>
        ) : null}
      </div>

      <h3 className="stocks-plan-subtitle">
        <Bell size={14} aria-hidden="true" /> Alerts{' '}
        <span className="stocks-plan-hint">(in-app, checked every 5 min)</span>
      </h3>
      <ul className="stocks-alert-list">
        {alerts.length === 0 ? <li className="stocks-plan-hint">No alerts for {symbol}.</li> : null}
        {alerts.map((a) => (
          <li
            key={a.id}
            className={`stocks-alert-row${a.triggeredAt ? ' is-fired' : ''}${
              justArmedId === a.id ? ' is-just-armed' : ''
            }`}
          >
            <div className="stocks-alert-main">
              <strong>{alertText(a, currency)}</strong>
              {a.triggeredAt ? (
                <div className="stocks-plan-hint">Fired: {a.triggeredDetail}</div>
              ) : null}
            </div>
            <div className="stocks-alert-actions">
              <Link
                to={
                  isOwned
                    ? buildInvestmentsHref(
                        a.triggeredAt ? { section: 'rebalance', symbol } : { symbol },
                      )
                    : addHoldingHref
                }
                className="btn btn-ghost btn-sm stocks-alert-action-link"
                title={isOwned ? `Open ${symbol} in Investments` : `Add ${symbol} holding`}
              >
                {!isOwned ? <Plus size={12} aria-hidden="true" /> : null}
                <span>{isOwned ? 'Open in Investments' : 'Add Holding'}</span>
              </Link>
              {a.triggeredAt ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  aria-label="Re-arm alert"
                  title="Re-arm alert"
                  onClick={() => void handleRearmAlert(a.id)}
                >
                  <RotateCcw size={14} />
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-label="Delete alert"
                title="Delete alert"
                onClick={() => void handleDeleteAlert(a.id)}
              >
                <Trash2 size={14} />
              </button>
            </div>
          </li>
        ))}
      </ul>
      <div className="stocks-plan-grid">
        <select
          className="input"
          aria-label="Alert condition"
          value={kind}
          onChange={(e) => setKind(e.target.value as StockAlertKind)}
        >
          {(Object.keys(KIND_LABELS) as StockAlertKind[]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABELS[k]}
            </option>
          ))}
        </select>
        {kind === 'near_52w_high' || kind === 'near_52w_low' ? (
          <span className="stocks-plan-hint">Within 2% of the level</span>
        ) : (
          <input
            className="input"
            inputMode="decimal"
            aria-label="Alert threshold"
            value={threshold}
            onChange={(e) => setThreshold(e.target.value)}
            placeholder={kind === 'move_pct' ? '5' : price ? price.toFixed(2) : 'Price'}
          />
        )}
      </div>
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => void addAlert()}>
        Add alert
      </button>
      {msg ? (
        <p className="stocks-plan-hint" role="status">
          {msg}
        </p>
      ) : null}
    </div>
  );
}
