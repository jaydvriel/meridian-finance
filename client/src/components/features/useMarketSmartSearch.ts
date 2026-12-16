import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type StockSearchResult } from '../../api/client';
import {
  getLiveMarketQuery,
  mergeMarketSearchResults,
  searchLocalMarketCatalog,
  type MarketSearchItem,
} from '../../utils/marketSearch';

const LIVE_CACHE_TTL_MS = 60 * 1000;
const MAX_CACHE_ENTRIES = 60;
const LIVE_SEARCH_DEBOUNCE_MS = 220;

const liveSearchCache = new Map<string, { expiresAt: number; results: StockSearchResult[] }>();

function getCachedLiveResults(key: string): StockSearchResult[] | null {
  const hit = liveSearchCache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    liveSearchCache.delete(key);
    return null;
  }
  return hit.results;
}

function setCachedLiveResults(key: string, results: StockSearchResult[]): void {
  if (liveSearchCache.has(key)) {
    liveSearchCache.delete(key);
  } else if (liveSearchCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = liveSearchCache.keys().next().value;
    if (oldestKey !== undefined) {
      liveSearchCache.delete(oldestKey);
    }
  }
  liveSearchCache.set(key, {
    expiresAt: Date.now() + LIVE_CACHE_TTL_MS,
    results,
  });
}

export interface UseMarketSmartSearchOptions {
  enabled?: boolean;
  limit?: number;
}

export interface UseMarketSmartSearchResult {
  items: MarketSearchItem[];
  loading: boolean;
}

export function useMarketSmartSearch(
  query: string,
  opts: UseMarketSmartSearchOptions = {},
): UseMarketSmartSearchResult {
  const enabled = opts.enabled ?? true;
  const limit = opts.limit ?? 6;

  const trimmed = query.trim();
  const localMatches = useMemo(() => {
    if (!enabled || !trimmed) return [];
    return searchLocalMarketCatalog(trimmed, Math.max(limit, 8));
  }, [enabled, trimmed, limit]);

  const liveQuery = useMemo(() => {
    if (!enabled || !trimmed) return null;
    return getLiveMarketQuery(trimmed);
  }, [enabled, trimmed]);

  const [liveState, setLiveState] = useState<{
    queryKey: string | null;
    results: StockSearchResult[];
  }>({ queryKey: null, results: [] });
  const [loading, setLoading] = useState(false);
  const reqSeqRef = useRef(0);

  const cacheKey = liveQuery ? `${liveQuery.toLowerCase()}|all` : null;

  useEffect(() => {
    if (!enabled || !liveQuery || !cacheKey) {
      reqSeqRef.current += 1;
      setLoading(false);
      setLiveState({ queryKey: null, results: [] });
      return undefined;
    }

    const cached = getCachedLiveResults(cacheKey);
    if (cached) {
      reqSeqRef.current += 1;
      setLoading(false);
      setLiveState({ queryKey: cacheKey, results: cached });
      return undefined;
    }

    let cancelled = false;
    const seq = ++reqSeqRef.current;
    setLoading(true);

    const timer = window.setTimeout(async () => {
      try {
        const res = await api.stocks.search(liveQuery, 'all');
        const results = res.results ?? [];
        setCachedLiveResults(cacheKey, results);
        if (!cancelled && seq === reqSeqRef.current) {
          setLiveState({ queryKey: cacheKey, results });
          setLoading(false);
        }
      } catch {
        if (!cancelled && seq === reqSeqRef.current) {
          setLiveState({ queryKey: cacheKey, results: [] });
          setLoading(false);
        }
      }
    }, LIVE_SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [enabled, liveQuery, cacheKey]);

  const items = useMemo(() => {
    if (!enabled || !trimmed) return [];
    const activeLive = cacheKey && liveState.queryKey === cacheKey ? liveState.results : [];
    return mergeMarketSearchResults(trimmed, localMatches, activeLive, limit);
  }, [enabled, trimmed, localMatches, liveState, cacheKey, limit]);

  return {
    items,
    loading: Boolean(enabled && cacheKey && loading),
  };
}
