import type { DashboardAccountSummary } from '@shared/types/api';

export interface InstitutionLink {
  id: string;
  label: string;
  shortLabel: string;
  url: string;
}

interface InstitutionMatcher extends InstitutionLink {
  patterns: RegExp[];
}

const BROKERAGE_MATCHERS: readonly InstitutionMatcher[] = [
  {
    id: 'nbdb',
    label: 'National Bank Direct Brokerage',
    shortLabel: 'NBDB',
    url: 'https://nbdb.ca/',
    patterns: [/\bnbdb\b/i, /direct\s*brokerage/i, /courtage\s*direct/i, /banque\s*nationale\s*courtage/i],
  },
  {
    id: 'disnat',
    label: 'Desjardins Disnat',
    shortLabel: 'Disnat',
    url: 'https://www.disnat.com/en/client-access',
    patterns: [/\bdisnat\b/i, /desjardins.*(broker|invest|courtage|online)/i],
  },
  {
    id: 'questrade',
    label: 'Questrade',
    shortLabel: 'Questrade',
    url: 'https://login.questrade.com/account/login',
    patterns: [/\bquestrade\b/i],
  },
  {
    id: 'wealthsimple',
    label: 'Wealthsimple',
    shortLabel: 'Wealthsimple',
    url: 'https://my.wealthsimple.com/app/login',
    patterns: [/\bwealthsimple\b/i],
  },
  {
    id: 'td-direct',
    label: 'TD Direct Investing',
    shortLabel: 'TD Investing',
    url: 'https://authentication.td.com/uap-ui/?consumer=webbroker&locale=en_CA',
    patterns: [/\btd\s*(direct\s*investing|webbroker)\b/i],
  },
  {
    id: 'rbc-direct',
    label: 'RBC Direct Investing',
    shortLabel: 'RBC Investing',
    url: 'https://secure.royalbank.com/signin.html',
    patterns: [/\brbc\s*direct\s*investing\b/i],
  },
  {
    id: 'bmo-investorline',
    label: 'BMO InvestorLine',
    shortLabel: 'BMO InvestorLine',
    url: 'https://www.secure.bmoinvestorline.com/ILClientWeb/login/DisplayLogin.jsp',
    patterns: [/\binvestorline\b/i],
  },
  {
    id: 'cibc-investors-edge',
    label: "CIBC Investor's Edge",
    shortLabel: "Investor's Edge",
    url: 'https://www.investorsedge.cibc.com/',
    patterns: [/investor'?s\s*edge/i],
  },
  {
    id: 'scotia-itrade',
    label: 'Scotia iTRADE',
    shortLabel: 'iTRADE',
    url: 'https://auth.scotiaonline.scotiabank.com/',
    patterns: [/\bitrade\b/i],
  },
  {
    id: 'ibkr',
    label: 'Interactive Brokers',
    shortLabel: 'IBKR',
    url: 'https://ndcdyn.interactivebrokers.com/sso/Login',
    patterns: [/interactive\s*brokers/i, /\bibkr\b/i],
  },
  {
    id: 'qtrade',
    label: 'Qtrade',
    shortLabel: 'Qtrade',
    url: 'https://www.qtrade.ca/',
    patterns: [/\bqtrade\b/i],
  },
  {
    id: 'moomoo',
    label: 'Moomoo',
    shortLabel: 'Moomoo',
    url: 'https://www.moomoo.com/ca',
    patterns: [/\bmoomoo\b/i],
  },
  {
    id: 'virtual-brokers',
    label: 'Virtual Brokers',
    shortLabel: 'Virtual Brokers',
    url: 'https://www.virtualbrokers.com/',
    patterns: [/virtual\s*brokers/i],
  },
  {
    id: 'fidelity',
    label: 'Fidelity',
    shortLabel: 'Fidelity',
    url: 'https://www.fidelity.com/',
    patterns: [/\bfidelity\b/i],
  },
  {
    id: 'vanguard',
    label: 'Vanguard',
    shortLabel: 'Vanguard',
    url: 'https://investor.vanguard.com/',
    patterns: [/\bvanguard\b/i],
  },
  {
    id: 'schwab',
    label: 'Charles Schwab',
    shortLabel: 'Schwab',
    url: 'https://www.schwab.com/',
    patterns: [/\bschwab\b/i],
  },
  {
    id: 'robinhood',
    label: 'Robinhood',
    shortLabel: 'Robinhood',
    url: 'https://robinhood.com/',
    patterns: [/\brobinhood\b/i],
  },
];

const BANK_MATCHERS: readonly InstitutionMatcher[] = [
  {
    id: 'nbc',
    label: 'National Bank of Canada',
    shortLabel: 'National Bank',
    url: 'https://app.bnc.ca/',
    patterns: [/national\s*bank/i, /banque\s*nationale/i, /\bnbc\b/i, /\bbnc\b/i],
  },
  {
    id: 'desjardins',
    label: 'Desjardins',
    shortLabel: 'Desjardins',
    url: 'https://accweb.mouv.desjardins.com/identifiantunique/identification?langueCible=en',
    patterns: [/\bdesjardins\b/i, /acc[eè]sd/i],
  },
  {
    id: 'td',
    label: 'TD Canada Trust',
    shortLabel: 'TD Bank',
    url: 'https://easyweb.td.com/',
    patterns: [/\btd\b/i, /toronto[- ]dominion/i],
  },
  {
    id: 'rbc',
    label: 'RBC Royal Bank',
    shortLabel: 'RBC',
    url: 'https://secure.royalbank.com/signin.html',
    patterns: [/\brbc\b/i, /royal\s*bank/i],
  },
  {
    id: 'bmo',
    label: 'BMO Bank of Montreal',
    shortLabel: 'BMO',
    url: 'https://m.bmo.com/',
    patterns: [/\bbmo\b/i, /bank\s*of\s*montreal/i],
  },
  {
    id: 'scotiabank',
    label: 'Scotiabank',
    shortLabel: 'Scotiabank',
    url: 'https://auth.scotiaonline.scotiabank.com/',
    patterns: [/\bscotia(bank)?\b/i],
  },
  {
    id: 'cibc',
    label: 'CIBC',
    shortLabel: 'CIBC',
    url: 'https://www.cibconline.cibc.com/',
    patterns: [/\bcibc\b/i],
  },
  {
    id: 'tangerine',
    label: 'Tangerine',
    shortLabel: 'Tangerine',
    url: 'https://secure.tangerine.ca/web/InitialTangerine.html?command=displayLogin&device=web&locale=en_CA',
    patterns: [/\btangerine\b/i],
  },
  {
    id: 'simplii',
    label: 'Simplii Financial',
    shortLabel: 'Simplii',
    url: 'https://online.simplii.com/',
    patterns: [/\bsimplii\b/i],
  },
  {
    id: 'eqbank',
    label: 'EQ Bank',
    shortLabel: 'EQ Bank',
    url: 'https://secure.eqbank.ca/login',
    patterns: [/\beq\s*bank\b/i, /\bequitable\b/i],
  },
  {
    id: 'neo',
    label: 'Neo Financial',
    shortLabel: 'Neo',
    url: 'https://member.neofinancial.com/login',
    patterns: [/\bneo\s*financial\b/i, /\bneo\b/i],
  },
  {
    id: 'koho',
    label: 'KOHO',
    shortLabel: 'KOHO',
    url: 'https://www.koho.ca/',
    patterns: [/\bkoho\b/i],
  },
  {
    id: 'wealthsimple',
    label: 'Wealthsimple',
    shortLabel: 'Wealthsimple',
    url: 'https://my.wealthsimple.com/app/login',
    patterns: [/\bwealthsimple\b/i],
  },
  {
    id: 'laurentian',
    label: 'Laurentian Bank',
    shortLabel: 'Laurentian',
    url: 'https://www.laurentianbank.ca/',
    patterns: [/laurentian/i, /laurentienne/i],
  },
  {
    id: 'amex',
    label: 'American Express',
    shortLabel: 'Amex',
    url: 'https://www.americanexpress.com/en-ca/',
    patterns: [/american\s*express/i, /\bamex\b/i],
  },
  {
    id: 'capital-one',
    label: 'Capital One',
    shortLabel: 'Capital One',
    url: 'https://www.capitalone.ca/',
    patterns: [/capital\s*one/i],
  },
  {
    id: 'chase',
    label: 'Chase',
    shortLabel: 'Chase',
    url: 'https://www.chase.com/',
    patterns: [/\bchase\b/i],
  },
  {
    id: 'bofa',
    label: 'Bank of America',
    shortLabel: 'Bank of America',
    url: 'https://www.bankofamerica.com/',
    patterns: [/bank\s*of\s*america/i],
  },
  {
    id: 'citi',
    label: 'Citi',
    shortLabel: 'Citi',
    url: 'https://www.citi.com/',
    patterns: [/\bciti(bank)?\b/i],
  },
];

function matchInstitution(
  rawText: string,
  primary: readonly InstitutionMatcher[],
  fallback: readonly InstitutionMatcher[],
): InstitutionLink | null {
  for (const m of primary) {
    if (m.patterns.some((re) => re.test(rawText))) {
      return { id: m.id, label: m.label, shortLabel: m.shortLabel, url: m.url };
    }
  }
  for (const m of fallback) {
    if (m.patterns.some((re) => re.test(rawText))) {
      return { id: m.id, label: m.label, shortLabel: m.shortLabel, url: m.url };
    }
  }
  return null;
}

export function resolveInstitutionLinks(
  accounts: readonly DashboardAccountSummary[],
  kind: 'brokerage' | 'bank',
): InstitutionLink[] {
  const seen = new Set<string>();
  const links: InstitutionLink[] = [];
  const primary = kind === 'brokerage' ? BROKERAGE_MATCHERS : BANK_MATCHERS;
  const fallback = kind === 'brokerage' ? BANK_MATCHERS : BROKERAGE_MATCHERS;

  for (const acc of accounts) {
    if (acc.isHidden) continue;
    const raw = `${acc.institution ?? ''} ${acc.name ?? ''}`.trim();
    if (!raw) continue;
    const match = matchInstitution(raw, primary, fallback);
    if (match && !seen.has(match.id)) {
      seen.add(match.id);
      links.push(match);
    }
  }

  return links;
}
