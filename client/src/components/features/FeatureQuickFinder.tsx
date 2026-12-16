import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Play, Search, Sparkles, X } from 'lucide-react';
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
import { buildFeaturesHref } from '../../utils/navigation';
import './FeatureQuickFinder.css';

export type FeatureQuickFinderProps = {
  open: boolean;
  onClose: () => void;
};

const CATEGORY_LABEL_BY_ID = new Map(FEATURE_CATEGORIES.map((c) => [c.id, c.label]));

const TOP_FLAGSHIP_ITEMS: readonly FeatureSearchResult[] = FEATURES_REGISTRY.filter(
  (f) => Boolean(f.isVisual && f.demoId),
)
  .slice(0, 8)
  .map((feature) => ({
    feature,
    score: 1,
    matchReason: '',
    matchedTerms: [],
  }));

export function FeatureQuickFinder({ open, onClose }: FeatureQuickFinderProps) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const didNavigateRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const trimmedQuery = query.trim();
  const isTyping = trimmedQuery.length > 0;

  const displayedItems = useMemo<readonly FeatureSearchResult[]>(() => {
    if (!isTyping) return TOP_FLAGSHIP_ITEMS;
    return searchFeatures(trimmedQuery).slice(0, 8);
  }, [isTyping, trimmedQuery]);

  // Reset state, lock body scroll, and focus input whenever Quick Finder opens
  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;

    didNavigateRef.current = false;
    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    setQuery('');
    setActiveIndex(0);

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const rafId = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);

    return () => {
      window.cancelAnimationFrame(rafId);
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleGlobalKeyDown);

      if (
        !didNavigateRef.current &&
        previouslyFocusedRef.current &&
        previouslyFocusedRef.current.isConnected
      ) {
        previouslyFocusedRef.current.focus();
      }
    };
  }, [open]);

  // Keep active row index valid when results change
  useEffect(() => {
    if (!open) return;
    setActiveIndex((prev) => {
      if (displayedItems.length === 0) return 0;
      return prev >= displayedItems.length ? 0 : prev;
    });
  }, [open, displayedItems.length]);

  // Scroll keyboard-highlighted row into view
  useEffect(() => {
    if (!open || displayedItems.length === 0) return;
    rowRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex, displayedItems.length]);

  const handleOpenFeature = useCallback(
    (feature: FeatureEntry) => {
      didNavigateRef.current = true;
      navigate(feature.href);
      onCloseRef.current();
    },
    [navigate],
  );

  const handleSelectExample = (example: string) => {
    setQuery(example);
    setActiveIndex(0);
    inputRef.current?.focus();
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      if (displayedItems.length === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % displayedItems.length);
      return;
    }
    if (e.key === 'ArrowUp') {
      if (displayedItems.length === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + displayedItems.length) % displayedItems.length);
      return;
    }
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      const selected = displayedItems[activeIndex];
      if (!selected) return;
      e.preventDefault();
      handleOpenFeature(selected.feature);
    }
  };

  if (!open || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div
      className="modal-backdrop qf-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="qf-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Quick feature finder"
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
            placeholder="Ask what you want to do (e.g. hide balances, CELI room, import CSV)…"
            aria-label="Search Meridian features"
          />
          <div className="qf-header-actions">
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
            <div className="qf-section">
              <div className="qf-section-label">
                <span>Try asking</span>
              </div>
              <div className="qf-examples-wrap">
                {SMART_SEARCH_EXAMPLES.map((example) => (
                  <button
                    key={example}
                    type="button"
                    className="qf-example-chip"
                    onClick={() => handleSelectExample(example)}
                  >
                    <Sparkles size={11} aria-hidden="true" />
                    <span>{example}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {displayedItems.length > 0 ? (
            <div className="qf-section">
              <div className="qf-section-label">
                <span>
                  {isTyping ? `Top matches (${displayedItems.length})` : 'Flagship visual demos'}
                </span>
              </div>

              <div className="qf-results-list" role="list" aria-label="Feature results">
                {displayedItems.map((item, idx) => {
                  const { feature } = item;
                  const isActive = idx === activeIndex;
                  const categoryLabel =
                    CATEGORY_LABEL_BY_ID.get(feature.category) ?? feature.category;

                  return (
                    <div
                      key={feature.id}
                      ref={(el) => {
                        rowRefs.current[idx] = el;
                      }}
                      role="listitem"
                      className={`qf-result-row${isActive ? ' is-active' : ''}`}
                      data-active={isActive ? 'true' : 'false'}
                    >
                      <button
                        type="button"
                        className="qf-result-main"
                        onClick={() => handleOpenFeature(feature)}
                        onMouseEnter={() => setActiveIndex(idx)}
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
                          {isTyping && item.matchReason ? (
                            <span className="qf-match-pill" title={item.matchReason}>
                              {item.matchReason}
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
          ) : (
            <div className="qf-empty">
              <div className="qf-empty-title">No matching features for &ldquo;{trimmedQuery}&rdquo;</div>
              <p className="qf-empty-desc">
                Try searching in plain English or French (e.g. CELI, tax, transfer, retire) or pick a
                suggestion below.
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
