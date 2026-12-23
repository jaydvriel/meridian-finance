import { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { InfoTooltip, MoneyText } from '../ui';
import { formatCurrency, formatPct } from '../../utils/format';
import './PortfolioSummaryCard.css';

export interface PortfolioMoverItem {
  symbol: string;
  dayChangeCad: number;
  dayChangePct: number;
}

export interface PortfolioSummaryCardProps {
  totalValue: number;
  dayChange: number;
  dayChangePct: number;
  currency?: string;
  topMoversByDollar: PortfolioMoverItem[];
  topMoversByPct: PortfolioMoverItem[];
  onSelectSymbol: (symbol: string) => void;
  onClickTotal?: () => void;
  onClickDayChange?: () => void;
}

const STORAGE_KEY = 'meridian_invest_summary_expanded';
const FLAT_EPSILON_DOLLAR = 0.005;
const FLAT_EPSILON_PCT = 0.0005;

function readInitialExpanded(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'false') return false;
    if (raw === 'true') return true;
    return true;
  } catch {
    return true;
  }
}

function getToneClass(value: number, epsilon: number): string {
  if (value > epsilon) return 'is-positive';
  if (value < -epsilon) return 'is-negative';
  return 'is-flat';
}

function getArrow(value: number, epsilon: number): string {
  if (value > epsilon) return '↑';
  if (value < -epsilon) return '↓';
  return '';
}

function formatMoverDollar(amount: number, currency: string): string {
  const formatted = formatCurrency(Math.abs(amount), currency, { decimals: 2 });
  if (amount > FLAT_EPSILON_DOLLAR) return `${formatted}↑`;
  if (amount < -FLAT_EPSILON_DOLLAR) return `-${formatted}↓`;
  return formatted;
}

function formatMoverPct(pct: number): string {
  const formatted = formatPct(Math.abs(pct), false, 2);
  if (pct > FLAT_EPSILON_PCT) return `${formatted}↑`;
  if (pct < -FLAT_EPSILON_PCT) return `-${formatted}↓`;
  return formatted;
}

export function PortfolioSummaryCard({
  totalValue,
  dayChange,
  dayChangePct,
  currency = 'CAD',
  topMoversByDollar,
  topMoversByPct,
  onSelectSymbol,
  onClickTotal,
  onClickDayChange,
}: PortfolioSummaryCardProps) {
  const [expanded, setExpanded] = useState<boolean>(readInitialExpanded);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, String(expanded));
    } catch {
      // Ignore storage errors (private mode / quota)
    }
  }, [expanded]);

  const dayTone = getToneClass(dayChange, FLAT_EPSILON_DOLLAR);
  const dayArrow = getArrow(dayChange, FLAT_EPSILON_DOLLAR);

  return (
    <section
      className={`portfolio-summary-card${expanded ? ' is-expanded' : ''}`}
      aria-label="Portfolio summary and top movers"
    >
      <div className="portfolio-summary-header">
        <div className="portfolio-summary-metrics">
          <div className="portfolio-summary-stat privacy-tile">
            <span className="portfolio-summary-label">Total assets</span>
            {onClickTotal ? (
              <button
                type="button"
                className="portfolio-summary-stat-btn portfolio-summary-total tabular-nums"
                onClick={onClickTotal}
                title="Jump to holdings & cash ledger"
              >
                <MoneyText amount={totalValue} currency={currency} />
              </button>
            ) : (
              <span className="portfolio-summary-total tabular-nums">
                <MoneyText amount={totalValue} currency={currency} />
              </span>
            )}
          </div>

          <div className="portfolio-summary-stat privacy-tile">
            <span className="portfolio-summary-label portfolio-summary-label--with-info">
              <span>Day&apos;s change</span>
              <InfoTooltip
                ariaLabel="About Day's change"
                title="Day's change"
                description="Estimated intraday change across your equity holdings compared with each position's previous closing price, converted to your display currency."
              />
            </span>
            {onClickDayChange ? (
              <button
                type="button"
                className={`portfolio-summary-stat-btn portfolio-summary-delta tabular-nums ${dayTone}`}
                onClick={onClickDayChange}
                title="Sort holdings by today's dollar change"
              >
                <MoneyText amount={dayChange} currency={currency} signed />
                <span className="portfolio-summary-delta-pct">
                  ({formatPct(dayChangePct, false, 3)})
                </span>
                {dayArrow ? (
                  <span className="portfolio-summary-arrow" aria-hidden="true">
                    {dayArrow}
                  </span>
                ) : null}
              </button>
            ) : (
              <span className={`portfolio-summary-delta tabular-nums ${dayTone}`}>
                <MoneyText amount={dayChange} currency={currency} signed />
                <span className="portfolio-summary-delta-pct">
                  ({formatPct(dayChangePct, false, 3)})
                </span>
                {dayArrow ? (
                  <span className="portfolio-summary-arrow" aria-hidden="true">
                    {dayArrow}
                  </span>
                ) : null}
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          className="portfolio-summary-toggle"
          data-no-blur-gate="true"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? 'See less' : 'See more'}
        </button>
      </div>

      {expanded ? (
        <div className="portfolio-summary-body">
          <div className="portfolio-movers-section privacy-tile">
            <h3 className="portfolio-movers-heading">Top movers ($)</h3>
            {topMoversByDollar.length > 0 ? (
              <div className="portfolio-movers-grid">
                {topMoversByDollar.map((mover) => {
                  const tone = getToneClass(mover.dayChangeCad, FLAT_EPSILON_DOLLAR);
                  return (
                    <button
                      key={`dollar-${mover.symbol}`}
                      type="button"
                      className="portfolio-mover-row"
                      data-no-blur-gate="true"
                      onClick={() => onSelectSymbol(mover.symbol)}
                    >
                      <span className="portfolio-mover-symbol">
                        <span className="portfolio-mover-ticker">{mover.symbol}</span>
                        <ChevronRight
                          size={13}
                          className="portfolio-mover-chevron"
                          aria-hidden="true"
                        />
                      </span>
                      <span className={`portfolio-mover-val money-value tabular-nums ${tone}`}>
                        {formatMoverDollar(mover.dayChangeCad, currency)}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="portfolio-movers-empty">No price changes recorded today.</p>
            )}
          </div>

          <div className="portfolio-movers-section">
            <h3 className="portfolio-movers-heading">Top movers (%)</h3>
            {topMoversByPct.length > 0 ? (
              <div className="portfolio-movers-grid">
                {topMoversByPct.map((mover) => {
                  const tone = getToneClass(mover.dayChangePct, FLAT_EPSILON_PCT);
                  return (
                    <button
                      key={`pct-${mover.symbol}`}
                      type="button"
                      className="portfolio-mover-row"
                      data-no-blur-gate="true"
                      onClick={() => onSelectSymbol(mover.symbol)}
                    >
                      <span className="portfolio-mover-symbol">
                        <span className="portfolio-mover-ticker">{mover.symbol}</span>
                        <ChevronRight
                          size={13}
                          className="portfolio-mover-chevron"
                          aria-hidden="true"
                        />
                      </span>
                      <span className={`portfolio-mover-val tabular-nums ${tone}`}>
                        {formatMoverPct(mover.dayChangePct)}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="portfolio-movers-empty">No percentage changes recorded today.</p>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}
