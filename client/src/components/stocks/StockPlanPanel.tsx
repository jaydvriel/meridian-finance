import { useCallback, useEffect, useState } from 'react';
import { Bell, RotateCcw, Trash2 } from 'lucide-react';
import { api, type StockAlertDto, type StockAlertKind, type StockPlanDto } from '../../api/client';

const KIND_LABELS: Record<StockAlertKind, string> = {
  above: 'Price above',
  below: 'Price below',
  move_pct: 'Daily move over %',
  near_52w_high: 'Near 52-week high',
  near_52w_low: 'Near 52-week low',
};
const PRESET_TAGS = ['Core', 'Dividend', 'Speculative'];

function alertText(a: StockAlertDto): string {
  if (a.kind === 'near_52w_high' || a.kind === 'near_52w_low') return KIND_LABELS[a.kind];
  if (a.kind === 'move_pct') return `Daily move over ${a.threshold}%`;
  return `${KIND_LABELS[a.kind]} ${a.threshold}`;
}

export function StockPlanPanel({
  symbol,
  price,
  onPlanChange,
}: {
  symbol: string;
  price: number | null;
  onPlanChange?: (plan: StockPlanDto) => void;
}) {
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

  const load = useCallback(async () => {
    try {
      const [p, a] = await Promise.all([api.stocks.plan(symbol), api.stocks.alerts(symbol)]);
      setPlan(p);
      setBuy(p.targetBuy != null ? String(p.targetBuy) : '');
      setSell(p.targetSell != null ? String(p.targetSell) : '');
      setThesis(p.thesis);
      setTags(p.tags);
      setAlerts(a.alerts);
    } catch {
      setMsg('Could not load plan.');
    }
  }, [symbol]);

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
      await api.stocks.createAlert({ symbol, kind, threshold: t });
      setThreshold('');
      setMsg(null);
      await load();
    } catch {
      setMsg('Could not create alert.');
    }
  };

  return (
    <div className="stocks-plan">
      <div className="stocks-plan-grid">
        <label>
          <span className="stocks-plan-label">Target buy</span>
          <input className="input" inputMode="decimal" value={buy} onChange={(e) => setBuy(e.target.value)} placeholder={price ? price.toFixed(2) : ''} />
        </label>
        <label>
          <span className="stocks-plan-label">Target sell</span>
          <input className="input" inputMode="decimal" value={sell} onChange={(e) => setSell(e.target.value)} />
        </label>
      </div>
      <label>
        <span className="stocks-plan-label">Thesis</span>
        <textarea className="input stocks-plan-thesis" rows={4} maxLength={2000} value={thesis} onChange={(e) => setThesis(e.target.value)} placeholder="Why do you own / watch this?" />
      </label>
      <div className="stocks-plan-tags">
        {tags.map((t) => (
          <button key={t} type="button" className="stocks-tag is-on" onClick={() => setTags(tags.filter((x) => x !== t))}>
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
          onChange={(e) => setTagInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') addTag(tagInput);
          }}
        />
      </div>
      <button type="button" className="btn btn-primary btn-sm" onClick={() => void save()}>
        Save plan
      </button>
      {plan?.updatedAt ? <span className="stocks-plan-hint"> Updated {new Date(plan.updatedAt).toLocaleDateString()}</span> : null}

      <h3 className="stocks-plan-subtitle">
        <Bell size={14} aria-hidden="true" /> Alerts <span className="stocks-plan-hint">(in-app, checked every 5 min)</span>
      </h3>
      <ul className="stocks-alert-list">
        {alerts.length === 0 ? <li className="stocks-plan-hint">No alerts for {symbol}.</li> : null}
        {alerts.map((a) => (
          <li key={a.id} className={`stocks-alert-row${a.triggeredAt ? ' is-fired' : ''}`}>
            <div>
              <strong>{alertText(a)}</strong>
              {a.triggeredAt ? <div className="stocks-plan-hint">Fired: {a.triggeredDetail}</div> : null}
            </div>
            <div className="stocks-alert-actions">
              {a.triggeredAt ? (
                <button type="button" className="btn btn-ghost btn-sm" aria-label="Re-arm alert" onClick={() => void api.stocks.rearmAlert(a.id).then(load)}>
                  <RotateCcw size={14} />
                </button>
              ) : null}
              <button type="button" className="btn btn-ghost btn-sm" aria-label="Delete alert" onClick={() => void api.stocks.deleteAlert(a.id).then(load)}>
                <Trash2 size={14} />
              </button>
            </div>
          </li>
        ))}
      </ul>
      <div className="stocks-plan-grid">
        <select className="input" value={kind} onChange={(e) => setKind(e.target.value as StockAlertKind)}>
          {(Object.keys(KIND_LABELS) as StockAlertKind[]).map((k) => (
            <option key={k} value={k}>{KIND_LABELS[k]}</option>
          ))}
        </select>
        {kind === 'near_52w_high' || kind === 'near_52w_low' ? (
          <span className="stocks-plan-hint">Within 2% of the level</span>
        ) : (
          <input className="input" inputMode="decimal" value={threshold} onChange={(e) => setThreshold(e.target.value)} placeholder={kind === 'move_pct' ? '5' : price ? price.toFixed(2) : 'Price'} />
        )}
      </div>
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => void addAlert()}>
        Add alert
      </button>
      {msg ? <p className="stocks-plan-hint" role="status">{msg}</p> : null}
    </div>
  );
}
