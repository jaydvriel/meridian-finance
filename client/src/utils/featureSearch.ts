import { FEATURE_CATEGORIES, FEATURES_REGISTRY } from '../data/featuresRegistry';
import type { FeatureCategory, FeatureEntry } from '../data/featuresRegistry';

export interface FeatureSearchResult {
  feature: FeatureEntry;
  score: number;
  matchReason: string;
  matchedTerms: string[];
}

export const SMART_SEARCH_EXAMPLES: readonly string[] = [
  'hide my balances in public',
  'cancel unused subscriptions',
  'track CELI & REER room',
  'notify me when a stock drops',
  'when can I quit my job',
  'import NBDB CSV',
  'share budget with my partner',
  'fix paired transfer',
];

const CONVERSATIONAL_PREFIXES: readonly string[] = [
  'is there a way to',
  'how do i',
  'how can i',
  'how to',
  'where do i',
  'where can i',
  'where is',
  'i want to',
  'i need to',
  'i would like to',
  'show me how to',
  'show me',
  'help me to',
  'help me',
  'can i',
  'what is the',
  'what is',
  'what are',
  'comment faire pour',
  'comment puis je',
  'comment',
  'ou est ce que je peux',
  'ou est ce que',
  'ou puis je',
  'ou est',
  'je veux',
  'j aimerais',
  'est ce que je peux',
  'est ce que',
  'montre moi',
  'aidez moi a',
  'aidez moi',
  'aide moi',
];

const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'can',
  'do',
  'for',
  'from',
  'get',
  'have',
  'how',
  'i',
  'if',
  'in',
  'into',
  'is',
  'it',
  'me',
  'my',
  'of',
  'on',
  'or',
  'our',
  'see',
  'so',
  'that',
  'the',
  'their',
  'this',
  'to',
  'up',
  'vs',
  'was',
  'we',
  'what',
  'when',
  'where',
  'which',
  'who',
  'why',
  'will',
  'with',
  'you',
  'your',
  'au',
  'aux',
  'avec',
  'ce',
  'ces',
  'dans',
  'de',
  'des',
  'du',
  'elle',
  'en',
  'est',
  'et',
  'il',
  'je',
  'la',
  'le',
  'les',
  'leur',
  'lui',
  'ma',
  'mes',
  'moi',
  'mon',
  'ne',
  'nos',
  'notre',
  'on',
  'ou',
  'par',
  'pas',
  'pour',
  'qu',
  'que',
  'qui',
  'sa',
  'se',
  'ses',
  'son',
  'sur',
  'ta',
  'tes',
  'ton',
  'tu',
  'un',
  'une',
  'vos',
  'votre',
  'vous',
  'l',
  'd',
  'n',
  's',
  'c',
  'j',
  'm',
  't',
]);

const PROTECTED_STEM_WORDS = new Set([
  'tfsa',
  'rrsp',
  'fhsa',
  'celi',
  'reer',
  'celiapp',
  'qpp',
  'cpp',
  'rrq',
  'oas',
  'psv',
  'rpc',
  'nbdb',
  'bncd',
  'nbc',
  'bnc',
  'acb',
  'pbr',
  'fire',
  'csv',
  'ofx',
  'qfx',
  'pwa',
  'pin',
  'nip',
  '2fa',
  'usd',
  'cad',
  'fx',
  'tax',
  'loc',
  'hisa',
  'etf',
  'fnb',
  'ferr',
  'rrif',
  'arc',
  'cra',
  'qpip',
  'rqap',
  'pass',
  'loss',
  'less',
  'this',
  'plus',
  'news',
  'stats',
  'cash',
  'bus',
  'gas',
  'yes',
  'cours',
  'fonds',
]);

interface ConceptGroup {
  id: string;
  label: string;
  triggers: readonly string[];
  canonicalTerms: readonly string[];
  aliases?: Readonly<Record<string, readonly [string, string]>>;
}

const CONCEPT_GROUPS: readonly ConceptGroup[] = [
  {
    id: 'privacy',
    label: 'Privacy Blur',
    triggers: [
      'privacy',
      'private',
      'prive',
      'blur',
      'flouter',
      'mask',
      'masquer',
      'hide',
      'cacher',
      'discreet',
      'discret',
      'public',
      'shoulder',
      'peeking',
      'peek',
      'cover',
      'conceal',
      'confidentialite',
      'eye',
    ],
    canonicalTerms: ['privacy', 'blur', 'mask', 'hide', 'two-tap', 'eye'],
    aliases: {
      cacher: ['cacher', 'Privacy Blur'],
      masquer: ['masquer', 'Privacy Blur'],
      flouter: ['flouter', 'Privacy Blur'],
      confidentialite: ['confidentialité', 'Privacy Blur'],
    },
  },
  {
    id: 'household',
    label: 'Shared Household',
    triggers: [
      'household',
      'menage',
      'partner',
      'partenaire',
      'spouse',
      'conjoint',
      'conjointe',
      'wife',
      'husband',
      'couple',
      'family',
      'famille',
      'joint',
      'shared',
      'share',
      'partager',
      'combine',
    ],
    canonicalTerms: ['household', 'partner', 'spouse', 'shared', 'combine'],
    aliases: {
      conjoint: ['conjoint', 'Shared Household'],
      conjointe: ['conjointe', 'Shared Household'],
      partenaire: ['partenaire', 'Shared Household'],
      menage: ['ménage', 'Shared Household'],
      partager: ['partager', 'Shared Household'],
    },
  },
  {
    id: 'tfsa',
    label: 'TFSA Room',
    triggers: ['celi', 'tfsa', 'tax free', 'libre impot'],
    canonicalTerms: ['tfsa', 'celi', 'contribution room', 'registered'],
    aliases: {
      celi: ['CELI', 'TFSA'],
    },
  },
  {
    id: 'rrsp',
    label: 'RRSP Room',
    triggers: ['reer', 'rrsp', 'rrif', 'ferr', 'registered retirement'],
    canonicalTerms: ['rrsp', 'reer', 'rrif', 'contribution room', 'registered'],
    aliases: {
      reer: ['REER', 'RRSP'],
      ferr: ['FERR', 'RRIF'],
    },
  },
  {
    id: 'fhsa',
    label: 'FHSA Room',
    triggers: ['celiapp', 'fhsa', 'first home', 'premiere maison', 'admissible'],
    canonicalTerms: ['fhsa', 'celiapp', 'contribution room', 'admissible'],
    aliases: {
      celiapp: ['CELIAPP', 'FHSA'],
    },
  },
  {
    id: 'qpp_cpp',
    label: 'CPP / QPP & OAS',
    triggers: [
      'rrq',
      'qpp',
      'cpp',
      'rpc',
      'oas',
      'psv',
      'pension',
      'rente',
      'regie des rentes',
      'clawback',
    ],
    canonicalTerms: ['qpp', 'cpp', 'rrq', 'oas', 'psv', 'pension'],
    aliases: {
      rrq: ['RRQ', 'QPP'],
      psv: ['PSV', 'OAS'],
      rpc: ['RPC', 'CPP'],
    },
  },
  {
    id: 'tax',
    label: 'Canadian Tax',
    triggers: [
      'tax',
      'taxes',
      'impot',
      'impots',
      'fiscal',
      'cra',
      'arc',
      'revenu quebec',
      't5008',
      't5',
      'acb',
      'pbr',
      'capital gain',
      'gain en capital',
      'bracket',
      'tranche',
      'province',
      'quebec',
      'ontario',
    ],
    canonicalTerms: ['tax', 't5008', 't5', 'acb', 'cra', 'province', 'capital gain'],
    aliases: {
      impot: ['impôt', 'Canadian Tax'],
      impots: ['impôts', 'Canadian Tax'],
      pbr: ['PBR', 'ACB'],
      arc: ['ARC', 'CRA'],
    },
  },
  {
    id: 'subscriptions',
    label: 'Subscriptions & Cut Audit',
    triggers: [
      'subscription',
      'subscriptions',
      'abonnement',
      'abonnements',
      'recurring',
      'recurrent',
      'cancel',
      'annuler',
      'resilier',
      'cut',
      'couper',
      'unused',
      'inutilise',
      'waste',
      'gaspillage',
      'bill',
      'bills',
      'facture',
      'factures',
      'pause',
    ],
    canonicalTerms: ['subscription', 'recurring', 'cut', 'audit', 'bill', 'remove', 'pause'],
    aliases: {
      abonnement: ['abonnement', 'Subscriptions'],
      abonnements: ['abonnements', 'Subscriptions'],
      facture: ['facture', 'Bills'],
      factures: ['factures', 'Bills'],
      resilier: ['résilier', 'Cancel / Pause'],
      couper: ['couper', 'Cut Audit'],
    },
  },
  {
    id: 'retirement',
    label: 'Retirement & FIRE',
    triggers: [
      'retire',
      'retirement',
      'retraite',
      'fire',
      'quit job',
      'quit my job',
      'leave job',
      'arreter de travailler',
      'independance financiere',
      'coast fire',
      'monte carlo',
      'runway',
      'decumulation',
      'decaissement',
      'go go',
      'slow go',
      'no go',
      'swr',
    ],
    canonicalTerms: ['retirement', 'post-retirement', 'fire', 'monte carlo', 'planner', 'swr'],
    aliases: {
      retraite: ['retraite', 'Retirement'],
      decaissement: ['décaissement', 'Decumulation'],
    },
  },
  {
    id: 'sync',
    label: 'Bank & Brokerage Sync',
    triggers: [
      'sync',
      'synchronisation',
      'plaid',
      'snaptrade',
      'connect',
      'connection',
      'reconnect',
      'reconnecter',
      '2fa',
      'reauth',
      're-auth',
      'bnc',
      'nbc',
      'national bank',
      'banque nationale',
      'nbdb',
      'bncd',
    ],
    canonicalTerms: ['sync', 'plaid', 'snaptrade', 'connection', '2fa', 'reauth'],
    aliases: {
      bnc: ['BNC', 'NBC'],
      bncd: ['BNCD', 'NBDB'],
      synchronisation: ['synchronisation', 'Sync'],
    },
  },
  {
    id: 'alerts',
    label: 'Alerts & Notifications',
    triggers: [
      'alert',
      'alerts',
      'alerte',
      'alertes',
      'notify',
      'notification',
      'notifications',
      'bell',
      'cloche',
      'toast',
      'price drop',
      'drops',
      'target buy',
      'target sell',
      'trigger',
      'snooze',
      'avertir',
    ],
    canonicalTerms: ['alert', 'bell', 'notification', 'toast', 'target buy', 'target sell', 'snooze'],
    aliases: {
      alerte: ['alerte', 'Alerts'],
      alertes: ['alertes', 'Alerts'],
      cloche: ['cloche', 'Alerts Bell'],
    },
  },
  {
    id: 'budget_split',
    label: 'Budget & Needs / Wants / Savings Split',
    triggers: [
      'budget',
      '50/30/20',
      '50 30 20',
      'budget split',
      'needs',
      'wants',
      'besoins',
      'envies',
      'allocation split',
      'target split',
      'ratio',
      'repartition',
    ],
    canonicalTerms: ['budget', '50/30/20', 'split', 'needs', 'wants', 'savings'],
    aliases: {
      besoins: ['besoins', 'Needs'],
      envies: ['envies', 'Wants'],
    },
  },
  {
    id: 'duplicates',
    label: 'Duplicate Detector',
    triggers: ['duplicate', 'duplicates', 'doublon', 'doublons', 'twice', 'double', 'dedupe'],
    canonicalTerms: ['duplicate', 'duplicates', 'double'],
    aliases: {
      doublon: ['doublon', 'Duplicates'],
      doublons: ['doublons', 'Duplicates'],
    },
  },
  {
    id: 'transfers',
    label: 'Paired Transfers',
    triggers: [
      'transfer',
      'transfers',
      'virement',
      'virements',
      'paired',
      'jumele',
      'jumeles',
      'paire',
      'matching leg',
      'credit card payment',
      'paiement carte',
      'unmark',
    ],
    canonicalTerms: ['paired', 'transfer', 'matching leg', 'internal'],
    aliases: {
      virement: ['virement', 'Transfers'],
      virements: ['virements', 'Transfers'],
      jumele: ['jumelé', 'Paired'],
      jumeles: ['jumelés', 'Paired'],
    },
  },
  {
    id: 'fx',
    label: 'USD / CAD FX Rate',
    triggers: [
      'fx',
      'exchange rate',
      'taux de change',
      'usd',
      'cad',
      'currency',
      'devise',
      'devises',
      'bank of canada',
      'banque du canada',
      'conversion',
    ],
    canonicalTerms: ['fx', 'exchange rate', 'usd', 'cad', 'currency'],
    aliases: {
      devise: ['devise', 'Currency / FX'],
      devises: ['devises', 'Currency / FX'],
    },
  },
  {
    id: 'import',
    label: 'Statement Importer',
    triggers: [
      'import',
      'importer',
      'csv',
      'ofx',
      'qfx',
      'statement',
      'releve',
      'upload',
      'televerser',
      'nbdb',
      'bncd',
      'nbc',
      'bnc',
      'batch',
    ],
    canonicalTerms: ['import', 'csv', 'ofx', 'qfx', 'statement', 'nbdb', 'nbc', 'batch'],
    aliases: {
      bncd: ['BNCD', 'NBDB'],
      releve: ['relevé', 'Statement'],
      televerser: ['téléverser', 'Upload'],
    },
  },
  {
    id: 'rebalance',
    label: 'Portfolio Rebalancer & Allocation',
    triggers: [
      'rebalance',
      'rebalancing',
      'reequilibrer',
      'reequilibrage',
      'target weight',
      'poids cible',
      'drift',
      'use cash',
      'buy only',
      'allocation',
      'cross filter',
      'crossfilter',
      'donut',
      'camembert',
    ],
    canonicalTerms: ['rebalance', 'target weight', 'use cash', 'allocation', 'donut', 'cross-filter'],
    aliases: {
      reequilibrer: ['rééquilibrer', 'Rebalance'],
      reequilibrage: ['rééquilibrage', 'Rebalance'],
      camembert: ['camembert', 'Allocation Donut'],
    },
  },
  {
    id: 'dividends',
    label: 'Dividend Tracker',
    triggers: [
      'dividend',
      'dividends',
      'dividende',
      'dividendes',
      'yield',
      'rendement',
      'payout',
      'distribution',
      'passive income',
      'revenu passif',
      'run rate',
    ],
    canonicalTerms: ['dividend', 'yield', 'payout', 'run-rate', 'passive income'],
    aliases: {
      dividende: ['dividende', 'Dividends'],
      dividendes: ['dividendes', 'Dividends'],
      rendement: ['rendement', 'Yield'],
    },
  },
  {
    id: 'backup',
    label: 'Backups & Portability',
    triggers: [
      'backup',
      'backups',
      'sauvegarde',
      'sauvegardes',
      'sauvegarder',
      'export',
      'exporter',
      'restore',
      'restaurer',
      'sqlite',
      'json',
      'lacie',
      'external drive',
      'disque externe',
      'portability',
    ],
    canonicalTerms: ['backup', 'export', 'restore', 'sqlite', 'json', 'lacie'],
    aliases: {
      sauvegarde: ['sauvegarde', 'Backups'],
      sauvegardes: ['sauvegardes', 'Backups'],
      sauvegarder: ['sauvegarder', 'Backups'],
      restaurer: ['restaurer', 'Restore'],
    },
  },
  {
    id: 'passkey',
    label: 'Passkeys, Security & Remote PWA',
    triggers: [
      'passkey',
      'passkeys',
      'webauthn',
      'biometric',
      'biometrics',
      'biometrie',
      'empreinte',
      'face id',
      'touch id',
      'pin',
      'nip',
      'password',
      'mot de passe',
      'lock',
      'verrouiller',
      'security',
      'securite',
      'tailscale',
      'pwa',
      'iphone',
      'android',
      'phone',
      'telephone',
    ],
    canonicalTerms: ['passkey', 'webauthn', 'pin', 'password', 'lock', 'security', 'tailscale', 'pwa'],
    aliases: {
      nip: ['NIP', 'PIN Lock'],
      empreinte: ['empreinte', 'Passkey'],
      biometrie: ['biométrie', 'Passkey'],
      securite: ['sécurité', 'Security'],
    },
  },
  {
    id: 'demo',
    label: 'Workspace Mode (Demo / Live)',
    triggers: [
      'demo',
      'sample',
      'echantillon',
      'dataset',
      'live mode',
      'real data',
      'donnees reelles',
      'workspace',
      'espace',
    ],
    canonicalTerms: ['demo', 'sample', 'live', 'workspace'],
    aliases: {
      echantillon: ['échantillon', 'Demo Dataset'],
    },
  },
  {
    id: 'shortcuts',
    label: 'Keyboard Shortcuts & Command Palette',
    triggers: [
      'shortcut',
      'shortcuts',
      'raccourci',
      'raccourcis',
      'hotkey',
      'hotkeys',
      'keyboard',
      'clavier',
      'cmd',
      'cmd+k',
      'ctrl+k',
      'command palette',
      'quick search',
    ],
    canonicalTerms: ['shortcut', 'command palette', 'keyboard', 'j / k'],
    aliases: {
      raccourci: ['raccourci', 'Shortcuts'],
      raccourcis: ['raccourcis', 'Shortcuts'],
      clavier: ['clavier', 'Keyboard Shortcuts'],
    },
  },
  {
    id: 'savings_goals',
    label: 'Savings Goals',
    triggers: [
      'goal',
      'goals',
      'objectif',
      'objectifs',
      'emergency fund',
      'fonds urgence',
      'epargne',
      'savings goal',
      'down payment',
      'mise de fonds',
      'cagnotte',
      'auto sync',
    ],
    canonicalTerms: ['savings goals', 'emergency fund', 'auto-sync', 'target'],
    aliases: {
      objectif: ['objectif', 'Savings Goals'],
      objectifs: ['objectifs', 'Savings Goals'],
      epargne: ['épargne', 'Savings'],
    },
  },
  {
    id: 'debt',
    label: 'Debt & Credit Utilization',
    triggers: [
      'debt',
      'debts',
      'dette',
      'dettes',
      'loan',
      'loans',
      'pret',
      'mortgage',
      'hypotheque',
      'credit card',
      'carte de credit',
      'loc',
      'marge',
      'apr',
      'taux interet',
      'paydown',
      'remboursement',
      'utilization',
    ],
    canonicalTerms: ['debt', 'credit card', 'loc', 'apr', 'paydown', 'utilization', 'liabilities'],
    aliases: {
      dette: ['dette', 'Debt'],
      dettes: ['dettes', 'Debt'],
      hypotheque: ['hypothèque', 'Mortgage / Debt'],
      remboursement: ['remboursement', 'Debt Paydown'],
    },
  },
  {
    id: 'cashflow',
    label: 'Cash Flow & Paycheque',
    triggers: [
      'cashflow',
      'cash flow',
      'income',
      'revenu',
      'paycheque',
      'paycheck',
      'paie',
      'salaire',
      'salary',
      'net pay',
      'take home',
      'spend',
      'spending',
      'depense',
      'depenses',
      '6 month',
      'six month',
    ],
    canonicalTerms: ['cash flow', 'salary', 'paycheque', 'income', 'spending', '6-month'],
    aliases: {
      salaire: ['salaire', 'Salary Studio'],
      paie: ['paie', 'Paycheque Studio'],
      depense: ['dépense', 'Spending'],
      depenses: ['dépenses', 'Spending'],
    },
  },
  {
    id: 'reviews',
    label: 'Transaction Review & Splitting',
    triggers: [
      'review',
      'reviews',
      'triage',
      'queue',
      'reviser',
      'revision',
      'unreviewed',
      'pending',
      'split',
      'fractionner',
      'diviser',
      'receipt',
    ],
    canonicalTerms: ['review', 'triage', 'queue', 'split', 'pending'],
    aliases: {
      revision: ['révision', 'Review Queue'],
      fractionner: ['fractionner', 'Split Transaction'],
      diviser: ['diviser', 'Split Transaction'],
    },
  },
  {
    id: 'rules',
    label: 'Auto-Categorization Rules',
    triggers: [
      'rule',
      'rules',
      'regle',
      'regles',
      'auto categorize',
      'autocategorize',
      'categorize',
      'categoriser',
      'regex',
      'merchant cleanup',
      'pattern',
      'motif',
    ],
    canonicalTerms: ['rules', 'auto-categorization', 'regex', 'merchant', 'pattern'],
    aliases: {
      regle: ['règle', 'Rules'],
      regles: ['règles', 'Rules'],
      categoriser: ['catégoriser', 'Categorization'],
    },
  },
];

function normalizeText(input: string): string {
  return input
    .replace(/⌘/g, ' cmd ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, ' ')
    .replace(/[^a-z0-9+/%.-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripConversationalFiller(normalized: string): string {
  let current = normalized;
  let changed = true;
  while (changed) {
    changed = false;
    for (const prefix of CONVERSATIONAL_PREFIXES) {
      if (current === prefix) {
        current = '';
        changed = true;
        break;
      }
      if (current.startsWith(`${prefix} `)) {
        current = current.slice(prefix.length + 1).trim();
        changed = true;
        break;
      }
    }
  }
  return current;
}

function splitTokens(normalized: string): string[] {
  if (!normalized) return [];
  const rawParts = normalized.split(/[\s/]+/).filter(Boolean);
  const tokens: string[] = [];
  for (const part of rawParts) {
    const cleaned = part.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
    if (cleaned) {
      tokens.push(cleaned);
    }
    if (part.includes('+') || part.includes('-') || part.includes('.')) {
      for (const sub of part.split(/[+.-]+/)) {
        const cleanSub = sub.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
        if (cleanSub && cleanSub !== cleaned) {
          tokens.push(cleanSub);
        }
      }
    }
  }
  return tokens;
}

function stemToken(token: string): string {
  if (token.length <= 3 || PROTECTED_STEM_WORDS.has(token)) return token;
  if (token.endsWith('ies') && token.length > 4) {
    return `${token.slice(0, -3)}y`;
  }
  if (token.endsWith('ing') && token.length > 5) {
    const base = token.slice(0, -3);
    return base.endsWith('tt') || base.endsWith('nn') || base.endsWith('pp') || base.endsWith('rr')
      ? base.slice(0, -1)
      : base;
  }
  if (token.endsWith('ed') && token.length > 4) {
    const base = token.slice(0, -2);
    return base.endsWith('rr') || base.endsWith('pp') || base.endsWith('tt')
      ? base.slice(0, -1)
      : base;
  }
  if (token.endsWith('es') && token.length > 4 && !token.endsWith('sses')) {
    if (/(ch|sh|x|z)es$/.test(token)) return token.slice(0, -2);
    return token.slice(0, -1);
  }
  if (
    token.endsWith('s') &&
    token.length > 3 &&
    !token.endsWith('ss') &&
    !token.endsWith('us') &&
    !token.endsWith('is')
  ) {
    return token.slice(0, -1);
  }
  return token;
}

function levenshteinBounded(a: string, b: string, maxDist: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;

  const m = a.length;
  const n = b.length;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);

  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n];
}

function maxTypoDistance(token: string): number {
  if (token.length >= 7) return 2;
  if (token.length >= 4) return 1;
  return 0;
}

const CATEGORY_LABEL_BY_ID = new Map<FeatureCategory, string>(
  FEATURE_CATEGORIES.map((c) => [c.id, `${c.id.replace(/-/g, ' ')} ${c.label}`]),
);

interface IndexedFeature {
  entry: FeatureEntry;
  registryIndex: number;
  titleNorm: string;
  taglineNorm: string;
  descNorm: string;
  shortcutNorm: string;
  intentNorms: string[];
  keywordNorms: string[];
  synonymNorms: string[];
  titleWords: Set<string>;
  titleStems: Set<string>;
  keywordWords: Set<string>;
  keywordStems: Set<string>;
  intentWords: Set<string>;
  intentStems: Set<string>;
  taglineWords: Set<string>;
  taglineStems: Set<string>;
  descWords: Set<string>;
  descStems: Set<string>;
  categoryWords: Set<string>;
  categoryStems: Set<string>;
  titleFuzzyWords: string[];
  keywordFuzzyWords: string[];
  taglineFuzzyWords: string[];
  combinedNorm: string;
}

const indexedCache = new WeakMap<FeatureEntry, IndexedFeature>();

function buildWordSets(phrases: readonly string[]): { words: Set<string>; stems: Set<string> } {
  const words = new Set<string>();
  const stems = new Set<string>();
  for (const p of phrases) {
    for (const tok of splitTokens(p)) {
      words.add(tok);
      stems.add(stemToken(tok));
    }
  }
  return { words, stems };
}

function getIndexedFeature(entry: FeatureEntry, registryIndex: number): IndexedFeature {
  const cached = indexedCache.get(entry);
  if (cached && cached.registryIndex === registryIndex) {
    return cached;
  }

  const titleNorm = normalizeText(entry.title);
  const taglineNorm = normalizeText(entry.tagline);
  const descNorm = normalizeText(entry.description);
  const shortcutNorm = normalizeText(entry.shortcut ?? '');
  const categoryNorm = normalizeText(CATEGORY_LABEL_BY_ID.get(entry.category) ?? entry.category);
  const intentNorms = entry.intentPhrases.map(normalizeText).filter(Boolean);
  const keywordNorms = entry.keywords.map(normalizeText).filter(Boolean);
  const synonymNorms = entry.synonyms.map(normalizeText).filter(Boolean);

  const titleSets = buildWordSets([titleNorm, shortcutNorm]);
  const kwSets = buildWordSets([...keywordNorms, ...synonymNorms]);
  const intentSets = buildWordSets(intentNorms);
  const taglineSets = buildWordSets([taglineNorm]);
  const descSets = buildWordSets([descNorm]);
  const catSets = buildWordSets([categoryNorm]);

  const titleFuzzyWords = Array.from(titleSets.words).filter((w) => w.length >= 4);
  const keywordFuzzyWords = Array.from(kwSets.words).filter(
    (w) => w.length >= 4 && !titleSets.words.has(w),
  );
  const taglineFuzzyWords = Array.from(taglineSets.words).filter(
    (w) => w.length >= 4 && !titleSets.words.has(w) && !kwSets.words.has(w),
  );

  const combinedNorm = [
    titleNorm,
    taglineNorm,
    descNorm,
    shortcutNorm,
    ...intentNorms,
    ...keywordNorms,
    ...synonymNorms,
  ]
    .filter(Boolean)
    .join(' ');

  const indexed: IndexedFeature = {
    entry,
    registryIndex,
    titleNorm,
    taglineNorm,
    descNorm,
    shortcutNorm,
    intentNorms,
    keywordNorms,
    synonymNorms,
    titleWords: titleSets.words,
    titleStems: titleSets.stems,
    keywordWords: kwSets.words,
    keywordStems: kwSets.stems,
    intentWords: intentSets.words,
    intentStems: intentSets.stems,
    taglineWords: taglineSets.words,
    taglineStems: taglineSets.stems,
    descWords: descSets.words,
    descStems: descSets.stems,
    categoryWords: catSets.words,
    categoryStems: catSets.stems,
    titleFuzzyWords,
    keywordFuzzyWords,
    taglineFuzzyWords,
    combinedNorm,
  };

  indexedCache.set(entry, indexed);
  return indexed;
}

function hasTokenInSet(
  token: string,
  stem: string,
  words: Set<string>,
  stems: Set<string>,
): 'exact' | 'stem' | null {
  if (words.has(token)) return 'exact';
  if (stems.has(stem)) return 'stem';
  if (stem.length >= 5) {
    for (const candidate of stems) {
      if (candidate.startsWith(stem) || stem.startsWith(candidate)) {
        if (Math.min(candidate.length, stem.length) >= 5) {
          return 'stem';
        }
      }
    }
  }
  return null;
}

function scoreCanonicalTermAgainstEntry(term: string, idx: IndexedFeature): number {
  const norm = normalizeText(term);
  if (!norm) return 0;
  if (norm.includes(' ')) {
    if (idx.titleNorm.includes(norm) || idx.keywordNorms.some((k) => k.includes(norm))) return 18;
    if (idx.combinedNorm.includes(norm)) return 10;
    return 0;
  }
  const st = stemToken(norm);
  if (hasTokenInSet(norm, st, idx.titleWords, idx.titleStems)) return 18;
  if (hasTokenInSet(norm, st, idx.keywordWords, idx.keywordStems)) return 16;
  if (hasTokenInSet(norm, st, idx.intentWords, idx.intentStems)) return 12;
  if (hasTokenInSet(norm, st, idx.taglineWords, idx.taglineStems)) return 10;
  if (hasTokenInSet(norm, st, idx.descWords, idx.descStems)) return 6;
  return 0;
}

function findBestFuzzyMatch(
  token: string,
  idx: IndexedFeature,
): { word: string; dist: number; score: number } | null {
  const limit = maxTypoDistance(token);
  if (limit === 0) return null;

  const tiers: Array<{ words: string[]; base1: number; base2: number }> = [
    { words: idx.titleFuzzyWords, base1: 22, base2: 16 },
    { words: idx.keywordFuzzyWords, base1: 17, base2: 12 },
    { words: idx.taglineFuzzyWords, base1: 11, base2: 7 },
  ];

  let best: { word: string; dist: number; score: number } | null = null;
  for (const tier of tiers) {
    for (const candidate of tier.words) {
      const dist = levenshteinBounded(token, candidate, limit);
      if (dist <= limit) {
        const tierScore = dist === 1 ? tier.base1 : tier.base2;
        if (!best || tierScore > best.score || (tierScore === best.score && dist < best.dist)) {
          best = { word: candidate, dist, score: tierScore };
        }
      }
    }
  }
  return best;
}

function filterEntries(
  entries: readonly FeatureEntry[],
  opts?: { category?: FeatureCategory | 'all'; visualOnly?: boolean },
): FeatureEntry[] {
  const category = opts?.category;
  const visualOnly = opts?.visualOnly === true;
  return entries.filter((entry) => {
    if (category && category !== 'all' && entry.category !== category) return false;
    if (visualOnly && entry.isVisual !== true) return false;
    return true;
  });
}

function preserveUserPhraseDisplay(rawTrimmed: string, strippedNorm: string): string {
  const cleanRaw = rawTrimmed.replace(/[?!.]+$/g, '').trim();
  if (normalizeText(cleanRaw) === strippedNorm) {
    return cleanRaw;
  }
  return strippedNorm;
}

export function searchFeatures(
  query: string,
  entries: readonly FeatureEntry[] = FEATURES_REGISTRY,
  opts?: { category?: FeatureCategory | 'all'; visualOnly?: boolean },
): FeatureSearchResult[] {
  const filteredEntries = filterEntries(entries, opts);
  const trimmed = query.trim();

  if (trimmed === '') {
    return filteredEntries.map((feature) => ({
      feature,
      score: 1,
      matchReason: '',
      matchedTerms: [],
    }));
  }

  const normalizedQuery =
    trimmed === '?' ? 'keyboard shortcuts' : normalizeText(trimmed);
  const strippedPhrase = stripConversationalFiller(normalizedQuery);
  const rawTokens = splitTokens(strippedPhrase || normalizedQuery);
  const filteredTokens = rawTokens.filter((t) => !STOPWORDS.has(t));
  const queryTokens = Array.from(
    new Set(filteredTokens.length > 0 ? filteredTokens : rawTokens),
  );
  const queryStems = queryTokens.map(stemToken);

  if (queryTokens.length === 0) {
    return [];
  }

  interface ActivatedConcept {
    concept: ConceptGroup;
    aliasLabels: string[];
    viaFuzzyToken?: string;
    fuzzyDist?: number;
  }
  const activatedConcepts: ActivatedConcept[] = [];

  for (const concept of CONCEPT_GROUPS) {
    const matchedAliases: string[] = [];
    let exactMatched = false;

    for (const trig of concept.triggers) {
      const trigNorm = normalizeText(trig);
      if (!trigNorm) continue;
      if (trigNorm.includes(' ')) {
        if (normalizedQuery.includes(trigNorm) || strippedPhrase.includes(trigNorm)) {
          exactMatched = true;
          const pair = concept.aliases?.[trigNorm];
          if (pair) {
            matchedAliases.push(`${pair[0]} → ${pair[1]}`);
          }
        }
      } else {
        const trigStem = stemToken(trigNorm);
        for (let i = 0; i < queryTokens.length; i++) {
          const qt = queryTokens[i];
          const qs = queryStems[i];
          if (qt === trigNorm || qs === trigStem) {
            exactMatched = true;
            const pair = concept.aliases?.[qt] ?? concept.aliases?.[trigNorm];
            if (pair) {
              matchedAliases.push(`${pair[0]} → ${pair[1]}`);
            }
          }
        }
      }
    }

    if (exactMatched) {
      activatedConcepts.push({
        concept,
        aliasLabels: Array.from(new Set(matchedAliases)),
      });
      continue;
    }

    let bestFuzzy: { qt: string; dist: number } | null = null;
    for (const qt of queryTokens) {
      const limit = maxTypoDistance(qt);
      if (limit === 0) continue;
      for (const trig of concept.triggers) {
        const trigNorm = normalizeText(trig);
        if (!trigNorm || trigNorm.includes(' ') || trigNorm.length < 4) continue;
        const dist = levenshteinBounded(qt, trigNorm, limit);
        if (dist <= limit && (!bestFuzzy || dist < bestFuzzy.dist)) {
          bestFuzzy = { qt, dist };
        }
      }
    }
    if (bestFuzzy) {
      activatedConcepts.push({
        concept,
        aliasLabels: [],
        viaFuzzyToken: bestFuzzy.qt,
        fuzzyDist: bestFuzzy.dist,
      });
    }
  }

  const results: FeatureSearchResult[] = [];
  const activePhrase = strippedPhrase || normalizedQuery;

  for (let i = 0; i < filteredEntries.length; i++) {
    const entry = filteredEntries[i];
    const idx = getIndexedFeature(entry, i);

    let score = 0;
    const matchedTermsSet = new Set<string>();
    const directLabels: string[] = [];
    const aliasLabels: string[] = [];
    const conceptLabels: string[] = [];
    const fuzzyHits: Array<{ queryWord: string; dist: number }> = [];
    let matchedIntentPhrase: string | null = null;
    let strongPhraseMatch = false;

    // 1. Exact / substring phrase matching in title, intentPhrases, tagline, keywords, synonyms
    if (activePhrase.length >= 3) {
      if (idx.titleNorm === activePhrase) {
        score += 135;
        strongPhraseMatch = true;
        directLabels.push(entry.title);
      } else if (idx.titleNorm.includes(activePhrase) && activePhrase.length >= 4) {
        score += 95;
        strongPhraseMatch = true;
        directLabels.push(entry.title);
      }

      for (let pIdx = 0; pIdx < idx.intentNorms.length; pIdx++) {
        const intentNorm = idx.intentNorms[pIdx];
        if (intentNorm === activePhrase || intentNorm === normalizedQuery) {
          score += 125;
          strongPhraseMatch = true;
          matchedIntentPhrase = entry.intentPhrases[pIdx];
          break;
        }
        if (
          activePhrase.length >= 6 &&
          (intentNorm.includes(activePhrase) ||
            (intentNorm.length >= 6 && activePhrase.includes(intentNorm)))
        ) {
          score += 92;
          strongPhraseMatch = true;
          matchedIntentPhrase = entry.intentPhrases[pIdx];
          break;
        }
      }

      if (
        idx.keywordNorms.some((k) => k === activePhrase) ||
        idx.synonymNorms.some((s) => s === activePhrase)
      ) {
        score += 80;
        directLabels.push(trimmed);
      } else if (activePhrase.length >= 5 && idx.taglineNorm.includes(activePhrase)) {
        score += 60;
      }
    }

    // 2. Multi-token intent phrase overlap
    if (queryTokens.length >= 2) {
      let bestOverlapRatio = 0;
      let bestOverlapIntent = '';
      for (let pIdx = 0; pIdx < idx.intentNorms.length; pIdx++) {
        const intentTokens = new Set(splitTokens(idx.intentNorms[pIdx]).map(stemToken));
        let overlapCount = 0;
        for (let t = 0; t < queryTokens.length; t++) {
          if (intentTokens.has(queryTokens[t]) || intentTokens.has(queryStems[t])) {
            overlapCount++;
          }
        }
        const ratio = overlapCount / queryTokens.length;
        if (overlapCount >= 2 && ratio > bestOverlapRatio) {
          bestOverlapRatio = ratio;
          bestOverlapIntent = entry.intentPhrases[pIdx];
        }
      }
      if (bestOverlapRatio >= 0.6) {
        score += Math.round(65 * bestOverlapRatio) + (bestOverlapRatio === 1 ? 20 : 0);
        if (bestOverlapRatio >= 0.75 && !matchedIntentPhrase) {
          matchedIntentPhrase = bestOverlapIntent;
          strongPhraseMatch = true;
        }
      }
    }

    // 3. Per-token direct + stem matches across indexed fields
    let distinctTokensMatched = 0;
    for (let t = 0; t < queryTokens.length; t++) {
      const qt = queryTokens[t];
      const qs = queryStems[t];
      let tokenScore = 0;
      let matchedHere = false;

      const titleHit = hasTokenInSet(qt, qs, idx.titleWords, idx.titleStems);
      if (titleHit) {
        tokenScore += titleHit === 'exact' ? 28 : 20;
        matchedHere = true;
        directLabels.push(qt);
      }

      const kwHit = hasTokenInSet(qt, qs, idx.keywordWords, idx.keywordStems);
      if (kwHit) {
        tokenScore += kwHit === 'exact' ? 24 : 17;
        matchedHere = true;
        directLabels.push(qt);
      }

      const intentHit = hasTokenInSet(qt, qs, idx.intentWords, idx.intentStems);
      if (intentHit) {
        tokenScore += intentHit === 'exact' ? 16 : 11;
        matchedHere = true;
      }

      const taglineHit = hasTokenInSet(qt, qs, idx.taglineWords, idx.taglineStems);
      if (taglineHit) {
        tokenScore += taglineHit === 'exact' ? 14 : 9;
        matchedHere = true;
      }

      const descHit = hasTokenInSet(qt, qs, idx.descWords, idx.descStems);
      if (descHit) {
        tokenScore += descHit === 'exact' ? 7 : 4;
        matchedHere = true;
      }

      // 4. Field-weighted bounded Levenshtein fuzzy match if this token wasn't matched directly
      if (!matchedHere) {
        const fuzzy = findBestFuzzyMatch(qt, idx);
        if (fuzzy) {
          tokenScore += fuzzy.score;
          matchedHere = true;
          fuzzyHits.push({ queryWord: qt, dist: fuzzy.dist });
          matchedTermsSet.add(fuzzy.word);
        }
      }

      if (matchedHere) {
        distinctTokensMatched++;
        matchedTermsSet.add(qt);
        score += tokenScore;
      }
    }

    // 5. Concept expansion scoring
    let conceptMatchesForEntry = 0;
    for (const act of activatedConcepts) {
      let bestTermScore = 0;
      for (const canon of act.concept.canonicalTerms) {
        const s = scoreCanonicalTermAgainstEntry(canon, idx);
        if (s > bestTermScore) bestTermScore = s;
      }
      if (bestTermScore > 0) {
        conceptMatchesForEntry++;
        score += act.viaFuzzyToken
          ? Math.max(8, bestTermScore - (act.fuzzyDist === 2 ? 6 : 3))
          : bestTermScore + (act.aliasLabels.length > 0 ? 10 : 4);
        if (act.aliasLabels.length > 0) {
          for (const lbl of act.aliasLabels) {
            aliasLabels.push(lbl);
            matchedTermsSet.add(lbl);
          }
        } else if (act.viaFuzzyToken) {
          fuzzyHits.push({
            queryWord: act.viaFuzzyToken,
            dist: act.fuzzyDist ?? 1,
          });
        } else {
          conceptLabels.push(act.concept.label);
        }
      }
    }

    // Category affinity boost when query (or fuzzy match) matches the feature's category
    for (let t = 0; t < queryTokens.length; t++) {
      const qt = queryTokens[t];
      const qs = queryStems[t];
      if (hasTokenInSet(qt, qs, idx.categoryWords, idx.categoryStems)) {
        score += 8;
        break;
      }
      const limit = maxTypoDistance(qt);
      if (limit > 0) {
        let catFuzzy = false;
        for (const cw of idx.categoryWords) {
          if (cw.length >= 4 && levenshteinBounded(qt, cw, limit) <= limit) {
            catFuzzy = true;
            break;
          }
        }
        if (catFuzzy) {
          score += 8;
          break;
        }
      }
    }

    // 6. Multi-token coverage bonus & noise threshold
    if (queryTokens.length >= 2 && distinctTokensMatched > 0) {
      const coverage = distinctTokensMatched / queryTokens.length;
      score += Math.round(18 * coverage);
    }

    const minScore = queryTokens.length >= 2 ? 12 : 7;
    if (score < minScore && conceptMatchesForEntry === 0) {
      continue;
    }
    if (score < minScore) {
      continue;
    }

    // Deterministic tie-breaker preferring visual walkthroughs slightly when tied
    const finalScore =
      score + (entry.isVisual ? 0.5 : 0) + Math.max(0, (100 - i) * 0.001);

    // 7. Crisp human-readable matchReason
    let matchReason = '';
    const uniqueAliases = Array.from(new Set(aliasLabels));
    const uniqueDirect = Array.from(new Set(directLabels));
    const uniqueConcepts = Array.from(new Set(conceptLabels));

    if (uniqueAliases.length > 0 && fuzzyHits.length === 0) {
      matchReason = `Matched ${uniqueAliases.slice(0, 2).join(', ')}`;
    } else if (strongPhraseMatch && fuzzyHits.length === 0) {
      const phraseDisplay =
        strippedPhrase && strippedPhrase.length >= 5
          ? preserveUserPhraseDisplay(trimmed, strippedPhrase)
          : matchedIntentPhrase ?? trimmed;
      matchReason = `Understood: "${phraseDisplay}"`;
    } else if (fuzzyHits.length > 0 && uniqueDirect.length === 0) {
      fuzzyHits.sort((a, b) => a.dist - b.dist);
      matchReason = `Close match for "${fuzzyHits[0].queryWord}"`;
    } else if (uniqueDirect.length > 0) {
      matchReason = `Matched "${uniqueDirect.slice(0, 2).join('", "')}"`;
    } else if (uniqueConcepts.length > 0) {
      matchReason = `Related to ${uniqueConcepts[0]}`;
    } else if (fuzzyHits.length > 0) {
      matchReason = `Close match for "${fuzzyHits[0].queryWord}"`;
    } else {
      const firstTerm = Array.from(matchedTermsSet)[0] ?? trimmed;
      matchReason = `Matches "${firstTerm}"`;
    }

    results.push({
      feature: entry,
      score: Math.round(finalScore * 1000) / 1000,
      matchReason,
      matchedTerms: Array.from(matchedTermsSet),
    });
  }

  results.sort((a, b) => b.score - a.score);
  return results;
}
