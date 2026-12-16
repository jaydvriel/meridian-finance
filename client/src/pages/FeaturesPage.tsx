import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { ArrowRight, Compass, Play, RotateCcw, Search, Sparkles, X } from 'lucide-react';
import { EmptyState, PageBackButton, StatusBadge, type StatusTone } from '../components/ui';
import { FeatureMiniDemo } from '../components/features/FeatureMiniDemos';
import { useMarketSmartSearch } from '../components/features/useMarketSmartSearch';
import {
  FEATURE_CATEGORIES,
  FEATURES_REGISTRY,
  type FeatureCategory,
  type FeatureEntry,
} from '../data/featuresRegistry';
import {
  SMART_SEARCH_EXAMPLES,
  searchFeatures,
  type FeatureSearchResult,
} from '../utils/featureSearch';
import { buildStocksHref } from '../utils/navigation';
import './FeaturesPage.css';

const CATEGORY_META_MAP = new Map(FEATURE_CATEGORIES.map((c) => [c.id, c]));

function parseCategoryParam(raw: string | null): FeatureCategory | 'all' {
  if (!raw) return 'all';
  return CATEGORY_META_MAP.has(raw as FeatureCategory) ? (raw as FeatureCategory) : 'all';
}

function getBadgeTone(badge: NonNullable<FeatureEntry['badge']>): StatusTone {
  switch (badge) {
    case 'New':
      return 'positive';
    case '360°':
      return 'benchmark';
    case 'Power Tool':
      return 'warning';
    case 'Canada':
      return 'negative';
  }
}

function formatModuleRoute(route: string): string {
  return route === '/' ? 'Overview · /' : route;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

export function FeaturesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();

  const urlQuery = searchParams.get('q') ?? '';
  const urlCategory = parseCategoryParam(searchParams.get('category'));
  const urlVisualOnly =
    searchParams.get('visual') === '1' || searchParams.get('visual') === 'true';
  const urlFeatureId = (searchParams.get('feature') ?? '').trim();

  const [queryInput, setQueryInput] = useState(urlQuery);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const lastWrittenSearchRef = useRef<string | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  const searchKey = searchParams.toString();

  // Sync external URL changes (e.g. Quick Finder "Demo" / "Browse all", Back/Forward) into input state
  useEffect(() => {
    if (lastWrittenSearchRef.current === searchKey) {
      return;
    }
    lastWrittenSearchRef.current = null;
    setQueryInput(urlQuery);
  }, [searchKey, urlQuery]);

  const updateSearchState = useCallback(
    (next: {
      q?: string;
      category?: FeatureCategory | 'all';
      visualOnly?: boolean;
      feature?: string | null;
    }) => {
      const nextQ = next.q !== undefined ? next.q : queryInput;
      const nextCat = next.category !== undefined ? next.category : urlCategory;
      const nextVisual = next.visualOnly !== undefined ? next.visualOnly : urlVisualOnly;
      const nextFeature = next.feature !== undefined ? next.feature : urlFeatureId;

      const params = new URLSearchParams();
      const trimmedQ = nextQ.trim();
      if (trimmedQ) params.set('q', trimmedQ);
      if (nextCat && nextCat !== 'all') params.set('category', nextCat);
      if (nextVisual) params.set('visual', '1');
      if (nextFeature) params.set('feature', nextFeature);

      const nextStr = params.toString();
      lastWrittenSearchRef.current = nextStr;
      setSearchParams(params, { replace: true });
    },
    [queryInput, urlCategory, urlVisualOnly, urlFeatureId, setSearchParams],
  );

  // Clean up flash timer on unmount
  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  // Keyboard `/` shortcut to focus smart search when not typing in another input or modal
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableElement(e.target) || isEditableElement(document.activeElement)) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const visualTotalCount = useMemo(
    () => FEATURES_REGISTRY.filter((f) => Boolean(f.isVisual && f.demoId)).length,
    [],
  );

  const activeQuery = queryInput.trim();
  const isSearching = activeQuery.length > 0;

  const targetFeature = useMemo(
    () => (urlFeatureId ? FEATURES_REGISTRY.find((f) => f.id === urlFeatureId) ?? null : null),
    [urlFeatureId],
  );

  const results = useMemo(
    () =>
      searchFeatures(activeQuery, FEATURES_REGISTRY, {
        category: urlCategory,
        visualOnly: urlVisualOnly,
      }),
    [activeQuery, urlCategory, urlVisualOnly],
  );

  const marketSearchEnabled =
    isSearching &&
    !urlVisualOnly &&
    (urlCategory === 'all' || urlCategory === 'stocks' || urlCategory === 'investments');
  const { items: marketItems, loading: marketLoading } = useMarketSmartSearch(activeQuery, {
    enabled: marketSearchEnabled,
    limit: 8,
  });

  // Ensure `?feature=<id>` is visible under active filters, smooth-scroll into view, and flash-highlight
  useEffect(() => {
    if (!targetFeature) return undefined;

    const isVisible = results.some((r) => r.feature.id === targetFeature.id);
    if (!isVisible) {
      const nextCat =
        urlCategory !== 'all' && targetFeature.category !== urlCategory ? 'all' : urlCategory;
      const nextVisual =
        urlVisualOnly && !(targetFeature.isVisual && targetFeature.demoId) ? false : urlVisualOnly;
      const queryMatchesTarget =
        activeQuery === '' || searchFeatures(activeQuery, [targetFeature]).length > 0;
      const nextQ = queryMatchesTarget ? queryInput : '';

      if (!queryMatchesTarget) {
        setQueryInput('');
      }
      updateSearchState({
        q: nextQ,
        category: nextCat,
        visualOnly: nextVisual,
        feature: targetFeature.id,
      });
      return undefined;
    }

    let cancelled = false;
    let innerRafId: number | null = null;

    // Defer one animation frame so parent Layout's route scroll-reset completes first
    const outerRafId = window.requestAnimationFrame(() => {
      if (cancelled) return;
      const el = document.getElementById(`feature-${targetFeature.id}`);
      if (!el) return;

      const prefersReducedMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      el.scrollIntoView({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'center',
      });

      setHighlightedId(null);
      innerRafId = window.requestAnimationFrame(() => {
        if (cancelled) return;
        setHighlightedId(targetFeature.id);
      });

      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      flashTimerRef.current = window.setTimeout(() => {
        setHighlightedId(null);
        flashTimerRef.current = null;
      }, 2100);
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(outerRafId);
      if (innerRafId !== null) {
        window.cancelAnimationFrame(innerRafId);
      }
    };
  }, [
    targetFeature,
    location.key,
    results,
    urlCategory,
    urlVisualOnly,
    activeQuery,
    queryInput,
    updateSearchState,
  ]);

  // Live count badges for the filter strip
  const { allScopeCount, categoryCounts, visualScopeCount } = useMemo(() => {
    const scopeMatches = searchFeatures(activeQuery, FEATURES_REGISTRY, {
      visualOnly: urlVisualOnly,
    });
    const counts = new Map<FeatureCategory, number>();
    for (const cat of FEATURE_CATEGORIES) {
      counts.set(cat.id, 0);
    }
    for (const item of scopeMatches) {
      counts.set(item.feature.category, (counts.get(item.feature.category) ?? 0) + 1);
    }
    const visualCount = searchFeatures(activeQuery, FEATURES_REGISTRY, {
      category: urlCategory,
      visualOnly: true,
    }).length;

    return {
      allScopeCount: scopeMatches.length,
      categoryCounts: counts,
      visualScopeCount: visualCount,
    };
  }, [activeQuery, urlVisualOnly, urlCategory]);

  const visualResults = useMemo(
    () => results.filter((r) => Boolean(r.feature.isVisual && r.feature.demoId)),
    [results],
  );

  const directoryResults = useMemo(
    () => results.filter((r) => !(r.feature.isVisual && r.feature.demoId)),
    [results],
  );

  const groupedDirectorySections = useMemo(() => {
    if (isSearching) return [];
    const byCat = new Map<FeatureCategory, FeatureSearchResult[]>();
    for (const item of directoryResults) {
      const list = byCat.get(item.feature.category);
      if (list) {
        list.push(item);
      } else {
        byCat.set(item.feature.category, [item]);
      }
    }
    return FEATURE_CATEGORIES.map((cat) => ({
      category: cat,
      items: byCat.get(cat.id) ?? [],
    })).filter((group) => group.items.length > 0);
  }, [directoryResults, isSearching]);

  const handleQueryChange = (value: string) => {
    setQueryInput(value);
    updateSearchState({ q: value, feature: null });
  };

  const handleClearSearch = () => {
    setQueryInput('');
    updateSearchState({ q: '', feature: null });
    searchInputRef.current?.focus();
  };

  const handleExampleClick = (example: string) => {
    setQueryInput(example);
    updateSearchState({ q: example, category: 'all', visualOnly: false, feature: null });
    searchInputRef.current?.focus();
  };

  const handleSelectAll = () => {
    updateSearchState({ category: 'all', visualOnly: false, feature: null });
  };

  const handleToggleVisual = () => {
    updateSearchState({ visualOnly: !urlVisualOnly, feature: null });
  };

  const handleSelectCategory = (catId: FeatureCategory) => {
    const nextCat = urlCategory === catId ? 'all' : catId;
    updateSearchState({ category: nextCat, feature: null });
  };

  const handleResetAll = () => {
    setQueryInput('');
    updateSearchState({ q: '', category: 'all', visualOnly: false, feature: null });
    searchInputRef.current?.focus();
  };

  const hasActiveFilters = isSearching || urlCategory !== 'all' || urlVisualOnly;

  const renderDirectoryCard = (result: FeatureSearchResult) => {
    const f = result.feature;
    const catLabel = CATEGORY_META_MAP.get(f.category)?.label ?? f.category;

    return (
      <article
        key={f.id}
        id={`feature-${f.id}`}
        className={`card feature-dir-card${highlightedId === f.id ? ' highlight-flash' : ''}`}
      >
        <div className="feature-dir-top">
          <div className="feature-dir-meta">
            <span className="feature-cat-pill">{catLabel}</span>
            <div className="feature-card-badges">
              {f.badge ? <StatusBadge tone={getBadgeTone(f.badge)} label={f.badge} /> : null}
              {f.shortcut ? <kbd className="feature-kbd">{f.shortcut}</kbd> : null}
            </div>
          </div>

          {isSearching && result.matchReason ? (
            <div>
              <span className="feature-match-pill" title={result.matchReason}>
                <Sparkles size={11} aria-hidden="true" />
                <span>{result.matchReason}</span>
              </span>
            </div>
          ) : null}

          <div className="feature-dir-copy">
            <h3 className="feature-dir-title">{f.title}</h3>
            <p className="feature-dir-tagline">{f.tagline}</p>
            <p className="feature-dir-desc">{f.description}</p>
          </div>
        </div>

        <div className="feature-dir-footer">
          <span className="feature-route-label">{formatModuleRoute(f.moduleRoute)}</span>
          <Link to={f.href} className="btn btn-secondary btn-sm feature-dir-cta">
            <span>{f.ctaLabel}</span>
            <ArrowRight size={13} aria-hidden="true" />
          </Link>
        </div>
      </article>
    );
  };

  return (
    <div className="stack-lg">
      <header className="page-header">
        <div className="page-header-copy">
          <div className="page-title-row">
            <PageBackButton />
            <h1 className="page-title">Features</h1>
          </div>
          <p className="page-subtitle">
            Live directory of Meridian&apos;s tools, interactive animated walkthroughs, and smart
            English/French phrase search across every module.
          </p>
        </div>

        <div className="page-actions features-header-summary">
          <span className="features-summary-pill">
            <Compass size={13} aria-hidden="true" />
            <span className="tabular-nums">{FEATURES_REGISTRY.length} features</span>
          </span>
          <span className="features-summary-pill features-summary-pill--accent">
            <Play size={13} aria-hidden="true" />
            <span className="tabular-nums">{visualTotalCount} animated demos</span>
          </span>
        </div>
      </header>

      {/* Smart Search & Category Filter Card */}
      <section className="card features-controls-card" aria-label="Search and filter features">
        <div className="features-search-box">
          <Search size={18} className="features-search-icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="text"
            inputMode="search"
            className="features-search-input"
            value={queryInput}
            onChange={(e) => handleQueryChange(e.target.value)}
            placeholder="Search features, tickers, benchmarks, or companies — e.g. AAPL, TSX, S&P 500, hide my balances, CELI room…"
            aria-label="Search Meridian features, tickers, benchmarks, and companies"
          />
          {queryInput ? (
            <button
              type="button"
              className="features-search-clear"
              onClick={handleClearSearch}
              aria-label="Clear search"
              title="Clear search"
            >
              <X size={15} aria-hidden="true" />
            </button>
          ) : (
            <kbd className="features-search-kbd" title="Press / to focus search">
              /
            </kbd>
          )}
        </div>

        <div className="features-try-row">
          <span className="features-try-label">
            <Sparkles size={13} aria-hidden="true" />
            <span>Try asking:</span>
          </span>
          <div className="features-try-pills">
            {SMART_SEARCH_EXAMPLES.map((example) => {
              const isSelected = activeQuery.toLowerCase() === example.toLowerCase();
              return (
                <button
                  key={example}
                  type="button"
                  className={`features-try-pill${isSelected ? ' is-active' : ''}`}
                  onClick={() => handleExampleClick(example)}
                >
                  {example}
                </button>
              );
            })}
          </div>
        </div>

        <div className="features-filter-strip" role="group" aria-label="Category filters">
          <button
            type="button"
            className={`features-filter-pill${
              urlCategory === 'all' && !urlVisualOnly ? ' is-active' : ''
            }`}
            aria-pressed={urlCategory === 'all' && !urlVisualOnly}
            onClick={handleSelectAll}
          >
            <span>All</span>
            <span className={`features-filter-count${allScopeCount === 0 ? ' is-zero' : ''}`}>
              {allScopeCount}
            </span>
          </button>

          <button
            type="button"
            className={`features-filter-pill is-visual-toggle${urlVisualOnly ? ' is-active' : ''}`}
            aria-pressed={urlVisualOnly}
            onClick={handleToggleVisual}
          >
            <Play size={12} aria-hidden="true" />
            <span>Visual Demos ({visualTotalCount})</span>
            {isSearching || urlCategory !== 'all' ? (
              <span className={`features-filter-count${visualScopeCount === 0 ? ' is-zero' : ''}`}>
                {visualScopeCount}
              </span>
            ) : null}
          </button>

          {FEATURE_CATEGORIES.map((cat) => {
            const count = categoryCounts.get(cat.id) ?? 0;
            const isActive = urlCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                className={`features-filter-pill${isActive ? ' is-active' : ''}`}
                aria-pressed={isActive}
                onClick={() => handleSelectCategory(cat.id)}
                title={cat.description}
              >
                <span>{cat.label}</span>
                <span className={`features-filter-count${count === 0 ? ' is-zero' : ''}`}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {hasActiveFilters && (results.length > 0 || marketItems.length > 0) ? (
        <div className="features-search-status" role="status">
          <span>
            Showing{' '}
            {results.length > 0 ? (
              <>
                <strong className="tabular-nums">{results.length}</strong>{' '}
                {results.length === 1 ? 'feature' : 'features'}
              </>
            ) : null}
            {results.length > 0 && marketItems.length > 0 ? ' and ' : null}
            {marketItems.length > 0 ? (
              <>
                <strong className="tabular-nums">{marketItems.length}</strong>{' '}
                {marketItems.length === 1 ? 'market match' : 'market matches'}
              </>
            ) : null}
            {isSearching ? (
              <>
                {' '}
                matching <strong>&ldquo;{activeQuery}&rdquo;</strong>
              </>
            ) : null}
            {urlCategory !== 'all' ? (
              <>
                {' '}
                in <strong>{CATEGORY_META_MAP.get(urlCategory)?.label}</strong>
              </>
            ) : null}
            {urlVisualOnly ? ' · Visual Demos only' : null}
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={handleResetAll}>
            <RotateCcw size={13} aria-hidden="true" />
            <span>Reset filters</span>
          </button>
        </div>
      ) : null}

      {/* Stocks, ETFs & Market Benchmarks Grid */}
      {isSearching && (marketItems.length > 0 || marketLoading) ? (
        <section className="features-section" aria-label="Stocks, ETFs and market benchmarks">
          <div className="features-section-header">
            <div className="features-section-title-wrap">
              <h2 className="features-section-title">Stocks, ETFs &amp; Market Benchmarks</h2>
              <p className="features-section-subtitle">
                Jump straight to an interactive stock chart or overlay a benchmark line onto AAPL or any ticker.
              </p>
            </div>
            <StatusBadge
              tone={marketLoading ? 'warning' : 'benchmark'}
              label={
                marketLoading
                  ? 'Searching Yahoo Finance…'
                  : `${marketItems.length} ${marketItems.length === 1 ? 'match' : 'matches'}`
              }
            />
          </div>

          {marketItems.length > 0 ? (
            <div className="features-market-grid">
              {marketItems.map((item) => (
                <article key={item.symbol} className="card features-market-card">
                  <div className="features-market-top">
                    <div className="features-market-meta">
                      <div className="features-market-meta-left">
                        <StatusBadge
                          tone={
                            item.quoteType === 'INDEX'
                              ? 'warning'
                              : item.quoteType === 'ETF'
                                ? 'benchmark'
                                : 'neutral'
                          }
                          label={
                            item.quoteType === 'INDEX'
                              ? 'Benchmark'
                              : item.quoteType === 'ETF'
                                ? 'ETF'
                                : 'Stock'
                          }
                        />
                        {item.benchmarkColor ? (
                          <span
                            className="features-market-dot"
                            style={{ '--bench-color': item.benchmarkColor } as CSSProperties}
                            aria-hidden="true"
                          />
                        ) : null}
                      </div>
                      <span className="features-market-exch">{item.exchangeDisplay}</span>
                    </div>

                    {item.matchReason ? (
                      <div>
                        <span className="feature-match-pill" title={item.matchReason}>
                          <Sparkles size={11} aria-hidden="true" />
                          <span>{item.matchReason}</span>
                        </span>
                      </div>
                    ) : null}

                    <div className="features-market-copy">
                      <div className="features-market-symbol">{item.symbol}</div>
                      <div className="features-market-name">{item.name}</div>
                    </div>
                  </div>

                  <div className="features-market-footer">
                    <span className="feature-route-label">/stocks</span>
                    <div className="features-market-actions">
                      {item.isChartBenchmark ? (
                        <Link
                          to={buildStocksHref({ tab: 'chart', benchmarks: [item.symbol] })}
                          className="btn btn-secondary btn-sm"
                        >
                          <span>Compare</span>
                        </Link>
                      ) : null}
                      <Link
                        to={buildStocksHref({ symbol: item.symbol })}
                        className="btn btn-primary btn-sm"
                      >
                        <span>Open Chart</span>
                        <ArrowRight size={13} aria-hidden="true" />
                      </Link>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Empty Search / Filter State */}
      {results.length === 0 && marketItems.length === 0 && !marketLoading ? (
        <section className="card" aria-label="No matching features">
          <EmptyState
            icon={<Search size={20} aria-hidden="true" />}
            title="No matching results found"
            description={
              isSearching
                ? `Nothing matched "${activeQuery}" with your current filters. Try a ticker (AAPL, XEQT.TO), benchmark (TSX, S&P 500), company name, or a plain-English/French phrase.`
                : 'No features match the selected category and visual filter combination.'
            }
            action={
              <button type="button" className="btn btn-primary btn-sm" onClick={handleResetAll}>
                <RotateCcw size={14} aria-hidden="true" />
                <span>Reset search</span>
              </button>
            }
          />
          <div className="features-empty-suggestions">
            <span className="features-empty-suggestions-label">Top suggested queries</span>
            <div className="features-try-pills">
              {SMART_SEARCH_EXAMPLES.slice(0, 4).map((example) => (
                <button
                  key={example}
                  type="button"
                  className="features-try-pill"
                  onClick={() => handleExampleClick(example)}
                >
                  {example}
                </button>
              ))}
            </div>
          </div>
        </section>
      ) : null}

      {/* Interactive Visual Demos Spotlight Grid */}
      {visualResults.length > 0 ? (
        <section className="features-section" aria-label="Interactive visual demos">
          <div className="features-section-header">
            <div className="features-section-title-wrap">
              <h2 className="features-section-title">
                {isSearching ? 'Matching Interactive Demos' : 'Interactive Visual Demos'}
              </h2>
              <p className="features-section-subtitle">
                Animated mini-previews showing key workflows step-by-step across Meridian.
              </p>
            </div>
            <StatusBadge
              tone="positive"
              label={`${visualResults.length} ${visualResults.length === 1 ? 'demo' : 'demos'}`}
            />
          </div>

          <div className="features-visual-grid">
            {visualResults.map((result) => {
              const f = result.feature;
              const catLabel = CATEGORY_META_MAP.get(f.category)?.label ?? f.category;

              return (
                <article
                  key={f.id}
                  id={`feature-${f.id}`}
                  className={`card feature-visual-card${
                    highlightedId === f.id ? ' highlight-flash' : ''
                  }`}
                >
                  <div className="feature-card-top">
                    <div className="feature-card-meta">
                      <div className="feature-card-badges">
                        <span className="feature-cat-pill">{catLabel}</span>
                        {f.badge ? (
                          <StatusBadge tone={getBadgeTone(f.badge)} label={f.badge} />
                        ) : null}
                        {f.shortcut ? <kbd className="feature-kbd">{f.shortcut}</kbd> : null}
                      </div>
                      {isSearching && result.matchReason ? (
                        <span className="feature-match-pill" title={result.matchReason}>
                          <Sparkles size={11} aria-hidden="true" />
                          <span>{result.matchReason}</span>
                        </span>
                      ) : null}
                    </div>

                    <div className="feature-card-copy">
                      <h3 className="feature-card-title">{f.title}</h3>
                      <p className="feature-card-tagline">{f.tagline}</p>
                      <p className="feature-card-desc">{f.description}</p>
                    </div>
                  </div>

                  {f.isVisual && f.demoId ? (
                    <FeatureMiniDemo demoId={f.demoId} title={f.title} />
                  ) : null}

                  {f.demoSteps && f.demoSteps.length > 0 ? (
                    <ol className="feature-demo-steps" aria-label={`${f.title} walkthrough steps`}>
                      {f.demoSteps.map((step, stepIndex) => (
                        <li key={stepIndex} className="feature-demo-step">
                          <span className="feature-step-num tabular-nums">{stepIndex + 1}</span>
                          <span>{step}</span>
                        </li>
                      ))}
                    </ol>
                  ) : null}

                  <div className="feature-card-footer">
                    <span className="feature-route-label">{formatModuleRoute(f.moduleRoute)}</span>
                    <Link to={f.href} className="btn btn-primary btn-sm">
                      <span>{f.ctaLabel}</span>
                      <ArrowRight size={14} aria-hidden="true" />
                    </Link>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      ) : null}

      {/* Full Feature Directory (Ranked Flat when Searching, Categorized when Browsing) */}
      {directoryResults.length > 0 ? (
        isSearching ? (
          <section className="features-section" aria-label="Matching feature directory">
            <div className="features-section-header">
              <div className="features-section-title-wrap">
                <h2 className="features-section-title">
                  {visualResults.length > 0 ? 'More Matching Features' : 'Matching Features'}
                </h2>
                <p className="features-section-subtitle">
                  Ranked by phrase relevance, bilingual synonym match, and intent coverage.
                </p>
              </div>
              <StatusBadge
                tone="neutral"
                label={`${directoryResults.length} ${
                  directoryResults.length === 1 ? 'feature' : 'features'
                }`}
              />
            </div>

            <div className="features-directory-grid">
              {directoryResults.map((result) => renderDirectoryCard(result))}
            </div>
          </section>
        ) : (
          <div className="features-categories-stack">
            {groupedDirectorySections.map(({ category, items }) => (
              <section
                key={category.id}
                className="features-section"
                aria-label={category.label}
              >
                <div className="features-section-header">
                  <div className="features-section-title-wrap">
                    <h2 className="features-section-title">{category.label}</h2>
                    <p className="features-section-subtitle">{category.description}</p>
                  </div>
                  <StatusBadge
                    tone="neutral"
                    label={`${items.length} ${items.length === 1 ? 'tool' : 'tools'}`}
                  />
                </div>

                <div className="features-directory-grid">
                  {items.map((result) => renderDirectoryCard(result))}
                </div>
              </section>
            ))}
          </div>
        )
      ) : null}
    </div>
  );
}
