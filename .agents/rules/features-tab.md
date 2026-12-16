---
description: Keep Meridian Finance's Features directory, smart phrase search, and animated cursor-click mini-demos synchronized whenever features are added or changed.
---

# Features Tab — Auto-Update Rule

Whenever you add, rename, remove, or substantially change any user-facing feature, page, route, modal, keyboard shortcut, or visual workflow in Meridian Finance, automatically keep the Features directory (`/features`), smart phrase search, and interactive mini-demos in sync before finishing.

## 1. Update `FEATURES_REGISTRY` (`client/src/data/featuresRegistry.ts`)

When a user-facing capability changes, add, update, or remove its `FeatureEntry` in `FEATURES_REGISTRY`:

- **Core metadata & typed link**: Set accurate `id`, `title`, `tagline`, `description`, `category` (from `FEATURE_CATEGORIES`), `moduleRoute`, and `ctaLabel`.
- **Typed `href` builder**: Always generate `href` via `client/src/utils/navigation.ts` (`build*Href(...)`) — never concatenate raw query strings.
- **Natural-language `intentPhrases`**: Include realistic questions and goals users actually type or ask (e.g., `"hide my balances in public"`, `"when can I quit my job"`).
- **Keywords & Canadian/Quebec `synonyms`**: Add concise `keywords` and bilingual/regional `synonyms` (`CELI`, `REER`, `CELIAPP`, `RRQ`, `NBDB`, `BNCD`, `impôts`, `T5`, `T5008`, `ACB`, `PBR`, etc.) so `searchFeatures` in `client/src/utils/featureSearch.ts` resolves intent accurately.
- **New search concepts**: If introducing a new domain concept or synonym cluster, add it to `CONCEPT_GROUPS` in `client/src/utils/featureSearch.ts`.
- **Removals & deprecations**: Remove or update obsolete entries (and any orphaned `demoId`s) when capabilities are retired or renamed.
- **Module hygiene**: Use `import type` (`isolatedModules: true`) and never import `FeatureMiniDemos.tsx` into `featuresRegistry.ts` (or vice versa) to avoid circular imports.

## 2. Add or Update Animated Mini-Demos for Visual Features

When adding or meaningfully redesigning a prominent visual or interactive UI workflow:

- Add (or update) a theme-aware animated cursor-click demo in:
  - `client/src/components/features/FeatureMiniDemos.tsx`
  - `client/src/components/features/FeatureMiniDemos.css`
- Style every scene strictly with CSS custom properties from `client/src/styles/tokens.css` so both **Light and Dark mode** stay consistent, and honor `prefers-reduced-motion: reduce`.
- Animate a clear sequence inside `<MiniDemoStage>`: smooth SVG mouse glide, expanding click ripple ring, and synchronized UI state change.
- Keep `FEATURE_DEMO_IDS` synchronized across `FeatureMiniDemos.tsx` and `featuresRegistry.ts`.
- Wire `isVisual: true`, `demoId`, and concise `demoSteps` onto the matching `FeatureEntry` in `featuresRegistry.ts`.

## 3. Synchronize Routes & Typed Navigation Builders

When adding or updating a route in `client/src/App.tsx` (or adding new deep-link query params to an existing page):

- Add or update the corresponding `*HrefOptions` interface and `build*Href` helper in `client/src/utils/navigation.ts`.
- Ensure at least one `FeatureEntry` in `FEATURES_REGISTRY` covers that `moduleRoute` with a valid builder-generated `href` (and update `buildFeaturesHref` if adding `/features` query filters).

## 4. Verify Before Finishing

Confirm `tests/features-registry.test.ts` and `tests/navigation.test.ts` remain green:

- **Standard**: Run `npm run typecheck && npm test`.
- **Offline fallback (no `node_modules`)**:
  - Run a Node `--experimental-strip-types` harness verifying `navigation.ts`, `featuresRegistry.ts`, and `featureSearch.ts` (all routes covered, `FEATURE_DEMO_IDS` parity, unique IDs, and Smart Search intent queries).
  - Verify balanced CSS braces and valid `tokens.css` variables in `FeatureMiniDemos.css`.
