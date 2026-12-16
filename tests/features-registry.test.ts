import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  FEATURE_CATEGORIES,
  FEATURE_DEMO_IDS,
  FEATURES_REGISTRY,
  type FeatureCategory,
  type FeatureDemoId,
  type FeatureEntry,
} from '../client/src/data/featuresRegistry.js';
import {
  SMART_SEARCH_EXAMPLES,
  searchFeatures,
  type FeatureSearchResult,
} from '../client/src/utils/featureSearch.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function parseAppRoutes(appSource: string): string[] {
  const routes: string[] = [];
  const routeRegex = /<Route\b[^>]*\bpath\s*=\s*["']([^"']+)["']/g;
  let match: RegExpExecArray | null;
  while ((match = routeRegex.exec(appSource)) !== null) {
    const routePath = match[1].trim();
    if (routePath !== '*') {
      routes.push(routePath);
    }
  }
  return routes;
}

function parseMiniDemoFile(source: string): {
  demoIds: string[];
  rendererMap: Map<string, string>;
  labelKeys: string[];
} {
  const idsBlockMatch = source.match(
    /export\s+const\s+FEATURE_DEMO_IDS\s*=\s*\[([\s\S]*?)\]\s*as\s+const\s*;/,
  );
  if (!idsBlockMatch) {
    throw new Error('Could not locate FEATURE_DEMO_IDS in FeatureMiniDemos.tsx');
  }
  const demoIds = [...idsBlockMatch[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);

  const renderersBlockMatch = source.match(
    /const\s+DEMO_RENDERERS\b(?:(?!=).|=>)*=\s*\{([\s\S]*?)\n\};/,
  );
  if (!renderersBlockMatch) {
    throw new Error('Could not locate DEMO_RENDERERS in FeatureMiniDemos.tsx');
  }
  const rendererMap = new Map<string, string>();
  const rendererEntryRegex = /['"]([a-z0-9-]+)['"]\s*:\s*\(\)\s*=>\s*<([A-Za-z0-9_]+)\s*\/>/g;
  let rendererMatch: RegExpExecArray | null;
  while ((rendererMatch = rendererEntryRegex.exec(renderersBlockMatch[1])) !== null) {
    rendererMap.set(rendererMatch[1], rendererMatch[2]);
  }

  const labelsBlockMatch = source.match(
    /const\s+DEFAULT_DEMO_LABELS\b(?:(?!=).|=>)*=\s*\{([\s\S]*?)\n\};/,
  );
  if (!labelsBlockMatch) {
    throw new Error('Could not locate DEFAULT_DEMO_LABELS in FeatureMiniDemos.tsx');
  }
  const labelKeys = [...labelsBlockMatch[1].matchAll(/['"]([a-z0-9-]+)['"]\s*:/g)].map(
    (m) => m[1],
  );

  return { demoIds, rendererMap, labelKeys };
}

function topIds(results: readonly FeatureSearchResult[], limit = 3): string[] {
  return results.slice(0, limit).map((r) => r.feature.id);
}

describe('Features Registry, Route Coverage, Demo Parity & Smart Search', () => {
  describe('Route coverage', () => {
    it('covers every non-wildcard <Route path="..."> in App.tsx with at least one FeatureEntry', () => {
      const appSource = fs.readFileSync(
        path.join(REPO_ROOT, 'client/src/App.tsx'),
        'utf8',
      );
      const appRoutes = parseAppRoutes(appSource);

      expect(appRoutes.length).toBeGreaterThanOrEqual(10);
      expect(appRoutes).toContain('/');
      expect(appRoutes).toContain('/features');

      const coveredRoutes = new Set(FEATURES_REGISTRY.map((entry) => entry.moduleRoute));
      for (const route of appRoutes) {
        expect(coveredRoutes.has(route)).toBe(true);
      }

      const validRouteSet = new Set(appRoutes);
      for (const entry of FEATURES_REGISTRY) {
        expect(validRouteSet.has(entry.moduleRoute)).toBe(true);
        const parsedHref = new URL(entry.href, 'http://localhost');
        expect(parsedHref.pathname).toBe(entry.moduleRoute);
      }
    });
  });

  describe('Registry integrity', () => {
    it('contains at least 45 valid, uniquely identified entries with complete metadata', () => {
      expect(FEATURES_REGISTRY.length).toBeGreaterThanOrEqual(45);

      const categoryIds = new Set<FeatureCategory>(FEATURE_CATEGORIES.map((c) => c.id));
      expect(categoryIds.size).toBe(FEATURE_CATEGORIES.length);
      for (const cat of FEATURE_CATEGORIES) {
        expect(cat.label.trim().length).toBeGreaterThan(0);
        expect(cat.description.trim().length).toBeGreaterThan(0);
        expect(FEATURES_REGISTRY.some((entry) => entry.category === cat.id)).toBe(true);
      }

      const seenIds = new Set<string>();
      for (const entry of FEATURES_REGISTRY as readonly FeatureEntry[]) {
        expect(entry.id.trim().length).toBeGreaterThan(0);
        expect(seenIds.has(entry.id)).toBe(false);
        seenIds.add(entry.id);

        expect(entry.title.trim().length).toBeGreaterThan(0);
        expect(entry.tagline.trim().length).toBeGreaterThan(0);
        expect(entry.description.trim().length).toBeGreaterThan(0);
        expect(entry.ctaLabel.trim().length).toBeGreaterThan(0);
        expect(entry.title).not.toContain('`');
        expect(entry.tagline).not.toContain('`');
        expect(entry.description).not.toContain('`');
        expect(entry.ctaLabel).not.toContain('`');
        expect(categoryIds.has(entry.category)).toBe(true);
        expect(entry.moduleRoute.startsWith('/')).toBe(true);
        expect(entry.href.startsWith('/')).toBe(true);

        expect(entry.keywords.length).toBeGreaterThan(0);
        for (const kw of entry.keywords) {
          expect(kw.trim().length).toBeGreaterThan(0);
        }

        expect(entry.intentPhrases.length).toBeGreaterThan(0);
        for (const phrase of entry.intentPhrases) {
          expect(phrase.trim().length).toBeGreaterThan(0);
        }

        expect(entry.synonyms.length).toBeGreaterThan(0);
        for (const syn of entry.synonyms) {
          expect(syn.trim().length).toBeGreaterThan(0);
        }
      }
    });
  });

  describe('Visual demo parity', () => {
    it('keeps FEATURE_DEMO_IDS, FeatureMiniDemos scenes, and visual registry entries 1:1 in sync', () => {
      const miniDemosSource = fs.readFileSync(
        path.join(REPO_ROOT, 'client/src/components/features/FeatureMiniDemos.tsx'),
        'utf8',
      );
      const { demoIds, rendererMap, labelKeys } = parseMiniDemoFile(miniDemosSource);

      expect(demoIds.length).toBeGreaterThan(0);
      expect(demoIds).toEqual([...FEATURE_DEMO_IDS]);
      expect(new Set(labelKeys)).toEqual(new Set(FEATURE_DEMO_IDS));
      expect(Array.from(rendererMap.keys())).toEqual([...FEATURE_DEMO_IDS]);

      for (const [demoId, componentName] of rendererMap.entries()) {
        expect(FEATURE_DEMO_IDS).toContain(demoId);
        const fnDeclPattern = new RegExp(`function\\s+${componentName}\\s*\\(`);
        expect(fnDeclPattern.test(miniDemosSource)).toBe(true);
      }

      const validDemoIds = new Set<FeatureDemoId>(FEATURE_DEMO_IDS);
      const usedDemoIds = new Set<FeatureDemoId>();

      for (const entry of FEATURES_REGISTRY) {
        if (entry.isVisual) {
          expect(entry.demoId).toBeDefined();
          expect(validDemoIds.has(entry.demoId!)).toBe(true);
          expect(Array.isArray(entry.demoSteps)).toBe(true);
          expect(entry.demoSteps!.length).toBeGreaterThan(0);
          for (const step of entry.demoSteps!) {
            expect(step.trim().length).toBeGreaterThan(0);
          }
          usedDemoIds.add(entry.demoId!);
        } else {
          expect(entry.demoId).toBeUndefined();
        }
      }

      for (const id of FEATURE_DEMO_IDS) {
        expect(usedDemoIds.has(id)).toBe(true);
      }
    });
  });

  describe('Smart Search intent retracing (searchFeatures)', () => {
    it('returns expected top results across EN/FR natural intents and typos', () => {
      const hideBalances = searchFeatures('hide my balances in public');
      expect(hideBalances[0]?.feature.id).toBe('privacy-blur');
      expect(hideBalances[0]?.matchReason.trim().length).toBeGreaterThan(0);

      const cancelSubs = searchFeatures('cancel unused subscriptions');
      expect(
        topIds(cancelSubs, 3).some(
          (id) => id === 'cut-audit-budget' || id === 'recurring-bills-subscriptions',
        ),
      ).toBe(true);

      const celiReer = searchFeatures('track CELI & REER room');
      expect(topIds(celiReer, 2)).toContain('cra-contribution-room');

      const taxT5008 = searchFeatures('impôts T5008');
      expect(taxT5008[0]?.feature.id).toBe('canadian-tax-acb-t5008');

      const quitJob = searchFeatures('when can I quit my job');
      expect(
        quitJob
          .slice(0, 3)
          .some(
            (r) =>
              r.feature.category === 'planner' &&
              (r.feature.id === 'fire-coast-calculator' ||
                r.feature.id === 'planner-sync' ||
                r.feature.id === 'post-retirement-phases'),
          ),
      ).toBe(true);

      const bank2fa = searchFeatures('bank stopped syncing 2FA');
      expect(topIds(bank2fa, 2)).toContain('plaid-snaptrade-health');

      const shareBudget = searchFeatures('share budget with my spouse');
      expect(shareBudget[0]?.feature.id).toBe('shared-household-privacy');

      const stockDropAlert = searchFeatures('notify me when a stock drops');
      expect(stockDropAlert[0]?.feature.id).toBe('stock-plan-alert');

      const typoRetirement = searchFeatures('retirment');
      expect(
        typoRetirement.slice(0, 3).some((r) => r.feature.category === 'planner'),
      ).toBe(true);

      const pairedTransfer = searchFeatures('fix paired transfer');
      expect(pairedTransfer[0]?.feature.id).toBe('paired-transfer');

      const stockBenchmark = searchFeatures('compare stock chart with TSX and S&P 500');
      expect(stockBenchmark[0]?.feature.id).toBe('stock-benchmark-compare');

      const tickerSearch = searchFeatures('search for a stock ticker or company name');
      expect(tickerSearch[0]?.feature.id).toBe('command-palette');
    });

    it('supports all SMART_SEARCH_EXAMPLES, shortcuts, and returns [] for nonsense', () => {
      for (const example of SMART_SEARCH_EXAMPLES) {
        const results = searchFeatures(example);
        expect(results.length).toBeGreaterThan(0);
        expect(results[0].matchReason.trim().length).toBeGreaterThan(0);
      }

      const cmdK = searchFeatures('⌘K');
      expect(cmdK[0]?.feature.id).toBe('command-palette');

      const shortcutHelp = searchFeatures('?');
      expect(shortcutHelp.length).toBeGreaterThan(0);
      expect(topIds(shortcutHelp, 2)).toContain('tx-review-queue');

      expect(searchFeatures('zzzzqqqqxxxx9999')).toEqual([]);
    });

    it('filters accurately by category and visualOnly for empty and non-empty queries', () => {
      const allByEmpty = searchFeatures('   ');
      expect(allByEmpty).toHaveLength(FEATURES_REGISTRY.length);
      expect(allByEmpty.every((r) => r.matchReason === '' && r.score === 1)).toBe(true);

      const investmentsCategory: FeatureCategory = 'investments';
      const byCategory = searchFeatures('', FEATURES_REGISTRY, {
        category: investmentsCategory,
      });
      const expectedInInvestments = FEATURES_REGISTRY.filter(
        (f) => f.category === investmentsCategory,
      );
      expect(byCategory).toHaveLength(expectedInInvestments.length);
      expect(byCategory.every((r) => r.feature.category === investmentsCategory)).toBe(true);

      const visualOnly = searchFeatures('', FEATURES_REGISTRY, { visualOnly: true });
      expect(visualOnly).toHaveLength(FEATURE_DEMO_IDS.length);
      expect(visualOnly.every((r) => r.feature.isVisual === true)).toBe(true);

      const txVisual = searchFeatures('', FEATURES_REGISTRY, {
        category: 'transactions',
        visualOnly: true,
      });
      expect(txVisual.map((r) => r.feature.id)).toEqual([
        'paired-transfer',
        'cut-audit-budget',
      ]);

      const filteredSearch = searchFeatures('budget', FEATURES_REGISTRY, {
        category: 'transactions',
        visualOnly: true,
      });
      expect(filteredSearch.length).toBeGreaterThan(0);
      expect(
        filteredSearch.every(
          (r) => r.feature.category === 'transactions' && r.feature.isVisual === true,
        ),
      ).toBe(true);
    });
  });
});
