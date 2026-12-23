import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, Mic, MicOff, Play, Search, Sparkles, TrendingUp, X } from 'lucide-react';
import type { AdvisorChatMessage, AdvisorQuestionResponse } from '@shared/types/api';
import { api } from '../../api/client';
import {
  appendAdvisorTurn,
  clearAdvisorHistory,
  loadAdvisorHistory,
  subscribeAdvisorHistory,
} from '../../utils/advisorSession';
import {
  FEATURE_CATEGORIES,
  FEATURES_REGISTRY,
  type FeatureEntry,
} from '../../data/featuresRegistry';
import {
  SMART_SEARCH_EXAMPLES,
  searchFeatures,
  type FeatureSearchResult,
} from '../../utils/featureSearch';
import {
  QUICK_MARKET_CHIPS,
  shouldPrioritizeMarketSection,
  type MarketSearchItem,
} from '../../utils/marketSearch';
import { buildFeaturesHref, buildStocksHref } from '../../utils/navigation';
import { useMarketSmartSearch } from './useMarketSmartSearch';
import './FeatureQuickFinder.css';

export type FeatureQuickFinderProps = {
  open: boolean;
  onClose: () => void;
};

const CATEGORY_LABEL_BY_ID = new Map(FEATURE_CATEGORIES.map((c) => [c.id, c.label]));

const ADVISOR_SEARCH_EXAMPLES = [
  'How can I diversify my investments into profitable sectors?',
  'Should I withdraw RRSP or Non-Reg first?',
  'Where should I invest my next $5,000?',
  'Will my retirement portfolio last?',
];

const QF_EXIT_DURATION_MS = 160;
const VOICE_AUTOSTART_STORAGE_KEY = 'meridian:qf-voice-autostart';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface BrowserSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => BrowserSpeechRecognition;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function readVoiceAutoStartPref(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(VOICE_AUTOSTART_STORAGE_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

type NavigableEntry =
  | { key: string; kind: 'market'; item: MarketSearchItem; href: string }
  | { key: string; kind: 'feature'; result: FeatureSearchResult; href: string };

function getQuoteTypeLabel(quoteType: MarketSearchItem['quoteType']): string {
  if (quoteType === 'INDEX') return 'Benchmark';
  if (quoteType === 'ETF') return 'ETF';
  return 'Stock';
}

function getQuoteTypeBadgeClass(quoteType: MarketSearchItem['quoteType']): string {
  if (quoteType === 'INDEX') return 'qf-type-badge qf-type-badge--index';
  if (quoteType === 'ETF') return 'qf-type-badge qf-type-badge--etf';
  return 'qf-type-badge qf-type-badge--stock';
}

export function FeatureQuickFinder({ open, onClose }: FeatureQuickFinderProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const [rendered, setRendered] = useState(open);
  const [closing, setClosing] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [voiceListening, setVoiceListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceAutoStart, setVoiceAutoStart] = useState<boolean>(readVoiceAutoStartPref);
  const [advisorAnswer, setAdvisorAnswer] = useState<AdvisorQuestionResponse | null>(null);
  const [advisorLoading, setAdvisorLoading] = useState(false);
  const [advisorError, setAdvisorError] = useState<string | null>(null);
  const [advisorHistory, setAdvisorHistory] = useState<AdvisorChatMessage[]>(() =>
    loadAdvisorHistory(),
  );
  const lastAdvisorQueryRef = useRef<string>('');

  useEffect(() => {
    return subscribeAdvisorHistory(setAdvisorHistory);
  }, []);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const didNavigateRef = useRef(false);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const speechSupported = useMemo(() => getSpeechRecognitionCtor() !== null, []);

  const stopListening = useCallback(() => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onstart = null;
      rec.onend = null;
      rec.onerror = null;
      rec.onresult = null;
      try {
        rec.abort();
      } catch {
        // Ignore already-stopped recognition
      }
    }
    setVoiceListening(false);
  }, []);

  const startListening = useCallback(async (fromUserGesture = false) => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;

    stopListening();
    setVoiceError(null);

    if (!fromUserGesture && typeof navigator !== 'undefined' && navigator.permissions?.query) {
      try {
        const perm = await navigator.permissions.query({
          name: 'microphone' as PermissionName,
        });
        if (perm.state === 'prompt') {
          setVoiceError('Click mic once to allow');
          return;
        }
        if (perm.state === 'denied') {
          setVoiceError('Microphone access blocked');
          return;
        }
      } catch {
        // Permissions API may not support 'microphone' in all browsers; proceed
      }
    }

    if (fromUserGesture && typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        for (const track of stream.getTracks()) {
          track.stop();
        }
      } catch {
        setVoiceError('Microphone access blocked');
        setVoiceListening(false);
        return;
      }
    }

    try {
      const rec = new Ctor();
      rec.continuous = false;
      rec.interimResults = true;
      rec.lang = typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-CA';

      rec.onstart = () => {
        setVoiceListening(true);
      };

      rec.onresult = (event) => {
        const parts: string[] = [];
        for (let i = 0; i < event.results.length; i += 1) {
          const item = event.results[i];
          if (item?.[0]?.transcript) {
            parts.push(item[0].transcript);
          }
        }
        const transcript = parts.join(' ').trim();
        if (transcript) {
          setQuery(transcript);
          setActiveIndex(0);
        }
      };

      rec.onerror = (event) => {
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          setVoiceError('Microphone access blocked');
        } else if (event.error !== 'aborted' && event.error !== 'no-speech') {
          setVoiceError('Voice input unavailable');
        }
        setVoiceListening(false);
      };

      rec.onend = () => {
        if (recognitionRef.current === rec) {
          recognitionRef.current = null;
        }
        setVoiceListening(false);
      };

      recognitionRef.current = rec;
      rec.start();
    } catch {
      setVoiceListening(false);
    }
  }, [stopListening]);

  const toggleVoiceAutoStart = useCallback(() => {
    setVoiceAutoStart((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(VOICE_AUTOSTART_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  const askAdvisorNow = useCallback(async (questionText: string) => {
    const clean = questionText.trim();
    if (!clean) return;
    lastAdvisorQueryRef.current = clean;
    setAdvisorLoading(true);
    setAdvisorError(null);
    try {
      const historyPayload = loadAdvisorHistory().slice(-8);
      const res = await api.system.askAdvisor({
        question: clean,
        history: historyPayload,
      });
      if (lastAdvisorQueryRef.current === clean) {
        setAdvisorAnswer(res);
        setAdvisorHistory(appendAdvisorTurn(clean, res.answer));
      }
    } catch (err) {
      if (lastAdvisorQueryRef.current === clean) {
        setAdvisorError(err instanceof Error ? err.message : 'Unable to analyze question.');
      }
    } finally {
      if (lastAdvisorQueryRef.current === clean) {
        setAdvisorLoading(false);
      }
    }
  }, []);

  const handleNewAdvisorChat = useCallback(() => {
    clearAdvisorHistory();
    setAdvisorHistory([]);
    setAdvisorAnswer(null);
    setAdvisorError(null);
    lastAdvisorQueryRef.current = '';
  }, []);

  // Automatically start/stop voice capture when the search bar opens/closes
  useEffect(() => {
    if (!open) {
      stopListening();
      setVoiceError(null);
      return undefined;
    }
    if (voiceAutoStart && speechSupported) {
      startListening();
    }
    return () => {
      stopListening();
    };
  }, [open, voiceAutoStart, speechSupported, startListening, stopListening]);

  const trimmedQuery = query.trim();
  const isTyping = trimmedQuery.length > 0;

  const featureResults = useMemo<readonly FeatureSearchResult[]>(() => [], []);

  const { items: marketItems, loading: marketLoading } = useMarketSmartSearch(trimmedQuery, {
    enabled: open && isTyping,
    limit: 6,
  });

  const marketFirst = useMemo(
    () => (isTyping ? shouldPrioritizeMarketSection(trimmedQuery, marketItems, featureResults) : false),
    [isTyping, trimmedQuery, marketItems, featureResults],
  );

  const stocksRouteContext = useMemo(() => {
    if (location.pathname !== '/stocks') {
      return null;
    }
    const params = new URLSearchParams(location.search);
    const activeSym = (params.get('symbol') || 'AAPL').trim().toUpperCase();
    const rawBench = (params.get('benchmarks') ?? '').trim();
    const activeBenchmarks = rawBench
      ? rawBench
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
      : [];
    return { activeSym, activeBenchmarks };
  }, [location.pathname, location.search]);

  const buildCompareBenchmarkHref = useCallback(
    (benchSymbol: string): string | null => {
      const upperBench = benchSymbol.toUpperCase();
      if (stocksRouteContext) {
        if (upperBench === stocksRouteContext.activeSym) {
          return null;
        }
        const merged = stocksRouteContext.activeBenchmarks.includes(upperBench)
          ? stocksRouteContext.activeBenchmarks
          : [...stocksRouteContext.activeBenchmarks, upperBench];
        return buildStocksHref({
          symbol: stocksRouteContext.activeSym,
          tab: 'chart',
          benchmarks: merged,
        });
      }
      return buildStocksHref({ tab: 'chart', benchmarks: [upperBench] });
    },
    [stocksRouteContext],
  );

  const marketEntries = useMemo<NavigableEntry[]>(
    () =>
      marketItems.map((item) => ({
        key: `market-${item.symbol}`,
        kind: 'market',
        item,
        href: buildStocksHref({ symbol: item.symbol }),
      })),
    [marketItems],
  );

  const featureEntries = useMemo<NavigableEntry[]>(
    () =>
      featureResults.map((result) => ({
        key: `feature-${result.feature.id}`,
        kind: 'feature',
        result,
        href: result.feature.href,
      })),
    [featureResults],
  );

  const navigableItems = useMemo<readonly NavigableEntry[]>(() => {
    if (!isTyping) return featureEntries;
    return marketFirst
      ? [...marketEntries, ...featureEntries]
      : [...featureEntries, ...marketEntries];
  }, [isTyping, marketFirst, marketEntries, featureEntries]);

  const looksLikeAdvisorQuestion =
    isTyping && (trimmedQuery.endsWith('?') || trimmedQuery.split(/\s+/).length >= 3);

  // Auto-analyze when user types/speaks a question and no direct feature/ticker matches exist
  useEffect(() => {
    if (!open || !looksLikeAdvisorQuestion) {
      if (!isTyping) {
        setAdvisorAnswer(null);
        setAdvisorError(null);
        lastAdvisorQueryRef.current = '';
      }
      return undefined;
    }
    if (navigableItems.length > 0 || marketLoading) {
      return undefined;
    }
    if (lastAdvisorQueryRef.current === trimmedQuery) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      void askAdvisorNow(trimmedQuery);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [
    open,
    isTyping,
    looksLikeAdvisorQuestion,
    trimmedQuery,
    navigableItems.length,
    marketLoading,
    askAdvisorNow,
  ]);

  // Manage open/close lifecycle with exit animation before unmount
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;

    if (open) {
      if (!rendered) {
        didNavigateRef.current = false;
        previouslyFocusedRef.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setQuery('');
        setActiveIndex(0);
      }
      setRendered(true);
      setClosing(false);

      const rafId = window.requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
      return () => {
        window.cancelAnimationFrame(rafId);
      };
    }

    if (!rendered) return undefined;

    setClosing(true);
    const timer = window.setTimeout(() => {
      setRendered(false);
      setClosing(false);
      if (
        !didNavigateRef.current &&
        previouslyFocusedRef.current &&
        previouslyFocusedRef.current.isConnected
      ) {
        previouslyFocusedRef.current.focus();
      }
      previouslyFocusedRef.current = null;
    }, QF_EXIT_DURATION_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [open, rendered]);

  // Lock body scroll and handle Escape while Quick Finder is rendered
  useEffect(() => {
    if (!rendered || typeof document === 'undefined') return undefined;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && open) {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleGlobalKeyDown);
    };
  }, [rendered, open]);

  // Keep active row index valid when results change
  useEffect(() => {
    if (!open) return;
    setActiveIndex((prev) => {
      if (navigableItems.length === 0) return 0;
      return prev >= navigableItems.length ? 0 : prev;
    });
  }, [open, navigableItems.length]);

  // Scroll keyboard-highlighted row into view
  useEffect(() => {
    if (!open || navigableItems.length === 0) return;
    rowRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex, navigableItems.length]);

  const handleNavigateHref = useCallback(
    (href: string) => {
      didNavigateRef.current = true;
      navigate(href);
      onCloseRef.current();
    },
    [navigate],
  );

  const handleOpenFeature = useCallback(
    (feature: FeatureEntry) => {
      handleNavigateHref(feature.href);
    },
    [handleNavigateHref],
  );

  const handleSelectExample = (example: string) => {
    setQuery(example);
    setActiveIndex(0);
    inputRef.current?.focus();
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      if (navigableItems.length === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % navigableItems.length);
      return;
    }
    if (e.key === 'ArrowUp') {
      if (navigableItems.length === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + navigableItems.length) % navigableItems.length);
      return;
    }
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      const selected = navigableItems[activeIndex];
      if (!selected) return;
      e.preventDefault();
      handleNavigateHref(selected.href);
    }
  };

  if (!rendered || typeof document === 'undefined') {
    return null;
  }

  const renderMarketSection = (startIdx: number) => {
    if (!isTyping || (marketEntries.length === 0 && !marketLoading)) return null;

    return (
      <div className="qf-section">
        <div className="qf-section-label">
          <span>
            Stocks, ETFs &amp; Benchmarks
            {marketEntries.length > 0 ? ` (${marketEntries.length})` : ''}
          </span>
          {marketLoading ? <span className="qf-section-meta">Searching Yahoo Finance…</span> : null}
        </div>

        {marketEntries.length > 0 ? (
          <div className="qf-results-list" role="list" aria-label="Ticker, benchmark, and company results">
            {marketEntries.map((entry, localIdx) => {
              if (entry.kind !== 'market') return null;
              const { item, href } = entry;
              const flatIdx = startIdx + localIdx;
              const isActive = flatIdx === activeIndex;
              const compareHref = item.isChartBenchmark ? buildCompareBenchmarkHref(item.symbol) : null;

              return (
                <div
                  key={entry.key}
                  ref={(el) => {
                    rowRefs.current[flatIdx] = el;
                  }}
                  role="listitem"
                  className={`qf-result-row${isActive ? ' is-active' : ''}`}
                  data-active={isActive ? 'true' : 'false'}
                >
                  <button
                    type="button"
                    className="qf-result-main"
                    onClick={() => handleNavigateHref(href)}
                    onMouseEnter={() => setActiveIndex(flatIdx)}
                  >
                    <div className="qf-result-top">
                      <div className="qf-market-row-head">
                        {item.benchmarkColor ? (
                          <span
                            className="qf-market-dot"
                            style={{ '--bench-color': item.benchmarkColor } as CSSProperties}
                            aria-hidden="true"
                          />
                        ) : (
                          <TrendingUp size={13} className="qf-search-icon" aria-hidden="true" />
                        )}
                        <span className="qf-market-symbol">{item.symbol}</span>
                        <span className="qf-market-name">{item.name}</span>
                      </div>
                      <div className="qf-result-badges">
                        <span className={getQuoteTypeBadgeClass(item.quoteType)}>
                          {getQuoteTypeLabel(item.quoteType)}
                        </span>
                      </div>
                    </div>

                    <div className="qf-result-bottom">
                      <span className="qf-exchange-label">{item.exchangeDisplay}</span>
                      {item.sector ? (
                        <span className="qf-tagline-snippet">{item.sector}</span>
                      ) : null}
                      {item.matchReason ? (
                        <span className="qf-match-pill" title={item.matchReason}>
                          {item.matchReason}
                        </span>
                      ) : null}
                    </div>
                  </button>

                  {compareHref ? (
                    <Link
                      to={compareHref}
                      className="qf-compare-link"
                      style={
                        item.benchmarkColor
                          ? ({ '--bench-color': item.benchmarkColor } as CSSProperties)
                          : undefined
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        didNavigateRef.current = true;
                        onClose();
                      }}
                      title={`Overlay ${item.name} benchmark line on chart`}
                      aria-label={`Compare on chart with ${item.name}`}
                    >
                      {item.benchmarkColor ? (
                        <span
                          className="qf-market-dot"
                          style={{ '--bench-color': item.benchmarkColor } as CSSProperties}
                          aria-hidden="true"
                        />
                      ) : null}
                      <span>Compare</span>
                    </Link>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="qf-market-searching">Searching Yahoo Finance…</div>
        )}
      </div>
    );
  };

  const renderFeaturesSection = (startIdx: number) => {
    if (featureEntries.length === 0) return null;

    return (
      <div className="qf-section">
        <div className="qf-section-label">
          <span>
            {isTyping ? `Matching features (${featureEntries.length})` : 'Flagship visual demos'}
          </span>
        </div>

        <div className="qf-results-list" role="list" aria-label="Feature results">
          {featureEntries.map((entry, localIdx) => {
            if (entry.kind !== 'feature') return null;
            const { result } = entry;
            const { feature } = result;
            const flatIdx = startIdx + localIdx;
            const isActive = flatIdx === activeIndex;
            const categoryLabel =
              CATEGORY_LABEL_BY_ID.get(feature.category) ?? feature.category;

            return (
              <div
                key={entry.key}
                ref={(el) => {
                  rowRefs.current[flatIdx] = el;
                }}
                role="listitem"
                className={`qf-result-row${isActive ? ' is-active' : ''}`}
                data-active={isActive ? 'true' : 'false'}
              >
                <button
                  type="button"
                  className="qf-result-main"
                  onClick={() => handleOpenFeature(feature)}
                  onMouseEnter={() => setActiveIndex(flatIdx)}
                >
                  <div className="qf-result-top">
                    <span className="qf-result-title">{feature.title}</span>
                    <div className="qf-result-badges">
                      {feature.isVisual ? (
                        <span className="qf-visual-badge">
                          <Sparkles size={11} aria-hidden="true" />
                          <span>Visual</span>
                        </span>
                      ) : null}
                      {feature.shortcut ? (
                        <kbd className="qf-kbd">{feature.shortcut}</kbd>
                      ) : null}
                    </div>
                  </div>

                  <div className="qf-result-bottom">
                    <span className="qf-category-label">{categoryLabel}</span>
                    {isTyping && result.matchReason ? (
                      <span className="qf-match-pill" title={result.matchReason}>
                        {result.matchReason}
                      </span>
                    ) : (
                      <span className="qf-tagline-snippet">{feature.tagline}</span>
                    )}
                  </div>
                </button>

                {feature.isVisual ? (
                  <Link
                    to={buildFeaturesHref({ feature: feature.id })}
                    className="qf-demo-link"
                    onClick={(e) => {
                      e.stopPropagation();
                      didNavigateRef.current = true;
                      onClose();
                    }}
                    title={`Watch ${feature.title} animated preview`}
                    aria-label={`Watch Demo for ${feature.title}`}
                  >
                    <Play size={11} aria-hidden="true" />
                    <span>Demo</span>
                  </Link>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const marketStartIdx = marketFirst ? 0 : featureEntries.length;
  const featureStartIdx = marketFirst ? marketEntries.length : 0;

  return createPortal(
    <div
      className={`modal-backdrop qf-backdrop${closing ? ' is-closing' : ''}`}
      role="presentation"
      onMouseDown={(e) => {
        if (!closing && e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className={`qf-dialog${closing ? ' is-closing' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="Quick feature and market finder"
      >
        <div className="qf-header">
          <Search size={17} className="qf-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            inputMode="search"
            className="qf-input"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleInputKeyDown}
            placeholder={
              voiceListening
                ? 'Listening… ask a financial question or say a ticker'
                : 'Ask the Advisor or search tickers & benchmarks (e.g. AAPL, TSX, How can I diversify?)…'
            }
            aria-label="Search Meridian features, tickers, benchmarks, and companies"
          />
          <div className="qf-header-actions">
            {speechSupported ? (
              <button
                type="button"
                className={`qf-mic-btn${voiceListening ? ' is-listening' : ''}`}
                onClick={() => (voiceListening ? stopListening() : void startListening(true))}
                aria-label={voiceListening ? 'Stop voice search' : 'Start voice search'}
                aria-pressed={voiceListening}
                title={
                  voiceError
                    ? voiceError
                    : voiceListening
                      ? 'Listening… click to stop'
                      : 'Voice search'
                }
              >
                {voiceListening ? (
                  <Mic size={14} aria-hidden="true" />
                ) : (
                  <MicOff size={14} aria-hidden="true" />
                )}
              </button>
            ) : null}
            {query ? (
              <button
                type="button"
                className="qf-clear-btn"
                onClick={() => {
                  setQuery('');
                  setActiveIndex(0);
                  inputRef.current?.focus();
                }}
                aria-label="Clear search query"
                title="Clear"
              >
                <X size={14} aria-hidden="true" />
              </button>
            ) : null}
            <button
              type="button"
              className="qf-close-btn"
              onClick={onClose}
              aria-label="Close quick finder"
              title="Close (Esc)"
            >
              <span>Esc</span>
            </button>
          </div>
        </div>

        <div className="qf-body">
          {!isTyping ? (
            <>
              <div className="qf-section">
                <div className="qf-section-label">
                  <span>Ask Meridian Advisor</span>
                </div>
                <div className="qf-examples-wrap">
                  {ADVISOR_SEARCH_EXAMPLES.map((example) => (
                    <button
                      key={example}
                      type="button"
                      className="qf-example-chip"
                      onClick={() => {
                        setQuery(example);
                        setActiveIndex(0);
                        void askAdvisorNow(example);
                      }}
                    >
                      <Sparkles size={11} aria-hidden="true" />
                      <span>{example}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="qf-section">
                <div className="qf-section-label">
                  <span>Quick tickers &amp; benchmarks</span>
                </div>
                <div className="qf-examples-wrap">
                  {QUICK_MARKET_CHIPS.map((chip) => (
                    <button
                      key={chip.symbol}
                      type="button"
                      className="qf-example-chip qf-example-chip--market"
                      onClick={() => handleNavigateHref(buildStocksHref({ symbol: chip.symbol }))}
                    >
                      {chip.benchmarkColor ? (
                        <span
                          className="qf-market-dot"
                          style={{ '--bench-color': chip.benchmarkColor } as CSSProperties}
                          aria-hidden="true"
                        />
                      ) : (
                        <TrendingUp size={11} aria-hidden="true" />
                      )}
                      <span>{chip.label}</span>
                      {chip.quoteType !== 'EQUITY' ? (
                        <span className="qf-market-chip-kind">
                          {chip.quoteType === 'INDEX' ? 'Index' : 'ETF'}
                        </span>
                      ) : null}
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : null}

          {looksLikeAdvisorQuestion || advisorHistory.length > 0 ? (
            <div className="qf-advisor-panel">
              <div className="qf-advisor-head">
                <div className="qf-advisor-head-left">
                  <span className="qf-advisor-badge">
                    <Sparkles size={12} aria-hidden="true" />
                    <span>Meridian Financial Advisor</span>
                  </span>
                  {advisorAnswer ? (
                    <span
                      className={`qf-advisor-engine-badge${advisorAnswer.engine === 'gemini' ? ' is-gemini' : ''}`}
                      title={
                        advisorAnswer.usedFallback
                          ? 'Gemini unavailable — used local CFP engine'
                          : undefined
                      }
                    >
                      {advisorAnswer.engine === 'gemini' ? 'Gemini AI' : 'Local Engine'}
                    </span>
                  ) : null}
                </div>
                <div className="qf-advisor-head-actions">
                  {advisorHistory.length > 0 || advisorAnswer ? (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={handleNewAdvisorChat}
                      disabled={advisorLoading}
                    >
                      New chat
                    </button>
                  ) : null}
                  {looksLikeAdvisorQuestion &&
                  (!advisorAnswer || lastAdvisorQueryRef.current !== trimmedQuery) &&
                  !advisorLoading ? (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => void askAdvisorNow(trimmedQuery)}
                    >
                      <span>Analyze my situation</span>
                    </button>
                  ) : null}
                </div>
              </div>

              {advisorHistory.length > (advisorAnswer ? 2 : 0) ? (
                <div className="qf-advisor-trail" aria-label="Recent advisor conversation">
                  {(advisorAnswer ? advisorHistory.slice(0, -2) : advisorHistory)
                    .slice(-6)
                    .map((msg, idx) => (
                      <div
                        key={`${msg.role}-${idx}`}
                        className={`qf-advisor-turn qf-advisor-turn--${msg.role}`}
                      >
                        <span className="qf-advisor-turn-role">
                          {msg.role === 'user' ? 'You' : 'Advisor'}
                        </span>
                        <span className="qf-advisor-turn-text">{msg.content}</span>
                      </div>
                    ))}
                </div>
              ) : null}

              {advisorLoading ? (
                <div className="qf-advisor-status">Analyzing your live portfolio, taxes, and goals…</div>
              ) : advisorError ? (
                <div className="qf-advisor-error">{advisorError}</div>
              ) : advisorAnswer && lastAdvisorQueryRef.current === trimmedQuery ? (
                <div className="qf-advisor-body">
                  <div className="qf-advisor-summary">{advisorAnswer.answer}</div>
                  <div className="qf-advisor-context">{advisorAnswer.contextSummary}</div>
                  {advisorAnswer.comparisonTable ? (
                    <div className="qf-compare-table-wrap">
                      <table className="qf-compare-table">
                        <thead>
                          <tr>
                            {advisorAnswer.comparisonTable.columns.map((col) => (
                              <th key={col}>{col}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {advisorAnswer.comparisonTable.rows.map((row) => (
                            <tr key={row.metric}>
                              <td className="qf-compare-metric">{row.metric}</td>
                              {row.values.map((val, idx) => (
                                <td key={`${row.metric}-${idx}`}>{val}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                  <div className="qf-advisor-recs">
                    {advisorAnswer.recommendations.map((rec, idx) => (
                      <div key={`${rec.title}-${idx}`} className="qf-advisor-rec">
                        <div className="qf-advisor-rec-title">
                          <strong>{rec.title}</strong>
                        </div>
                        <p>{rec.detail}</p>
                        {rec.actionLabel && rec.actionTo ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => handleNavigateHref(rec.actionTo!)}
                          >
                            <span>{rec.actionLabel}</span>
                            <ArrowRight size={12} aria-hidden="true" />
                          </button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {navigableItems.length > 0 || (isTyping && marketLoading) ? (
            renderMarketSection(marketStartIdx)
          ) : looksLikeAdvisorQuestion ? null : (
            <div className="qf-empty">
              <div className="qf-empty-title">No matching results for &ldquo;{trimmedQuery}&rdquo;</div>
              <p className="qf-empty-desc">
                Try a feature question (e.g. CELI, tax, transfer), a ticker (AAPL, XEQT.TO), a
                benchmark (TSX, S&amp;P 500), or a company name (Apple, Royal Bank).
              </p>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setQuery('');
                  setActiveIndex(0);
                  inputRef.current?.focus();
                }}
              >
                Clear search
              </button>
              <div className="qf-examples-wrap" style={{ justifyContent: 'center' }}>
                {SMART_SEARCH_EXAMPLES.slice(0, 4).map((example) => (
                  <button
                    key={example}
                    type="button"
                    className="qf-example-chip"
                    onClick={() => handleSelectExample(example)}
                  >
                    {example}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="qf-footer">
          <div className="qf-hints" aria-hidden="true">
            <span className="qf-hint-item">
              <kbd className="qf-kbd">↑↓</kbd>
              <span>Navigate</span>
            </span>
            <span className="qf-hint-item">
              <kbd className="qf-kbd">↵</kbd>
              <span>Open</span>
            </span>
            <span className="qf-hint-item">
              <kbd className="qf-kbd">Esc</kbd>
              <span>Close</span>
            </span>
            {speechSupported ? (
              <button
                type="button"
                className={`qf-autovoice-btn${voiceAutoStart ? ' is-enabled' : ''}`}
                onClick={toggleVoiceAutoStart}
                aria-pressed={voiceAutoStart}
                title="Automatically turn on microphone when opening search"
              >
                <Mic size={11} aria-hidden="true" />
                <span>{voiceError ?? (voiceAutoStart ? 'Auto-voice On' : 'Auto-voice Off')}</span>
              </button>
            ) : null}
          </div>

          <Link
            to={buildFeaturesHref({ q: trimmedQuery || undefined })}
            className="qf-browse-link"
            onClick={() => {
              didNavigateRef.current = true;
              onClose();
            }}
          >
            <span>Browse all features</span>
            <ArrowRight size={13} aria-hidden="true" />
          </Link>
        </div>
      </div>
    </div>,
    document.body,
  );
}
