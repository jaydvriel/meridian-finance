const PREFIXES: RegExp[] = [
  /^POS\s+PURCHASE\b[\s-]*/i,
  /^DEBIT\s+PURCHASE\b[\s-]*/i,
  /^INTERAC\b[\s-]*(PURCHASE\b[\s-]*)?/i,
  /^SQ\s*\*\s*/i,
  /^TST\s*\*\s*/i,
  /^PAYPAL\s*\*\s*/i,
];

const PROVINCES = 'ON|QC|BC|AB|MB|SK|NS|NB|NL|PE|PEI|YT|NT|NU';
const CITIES = [
  'TORONTO', 'MONTREAL', 'VANCOUVER', 'CALGARY', 'EDMONTON', 'OTTAWA', 'WINNIPEG',
  'MISSISSAUGA', 'BRAMPTON', 'HAMILTON', 'QUEBEC', 'HALIFAX', 'VICTORIA', 'SURREY',
  'BURNABY', 'MARKHAM', 'LAVAL', 'LONDON', 'KITCHENER', 'WATERLOO', 'SASKATOON', 'REGINA',
];

function titleCase(s: string): string {
  return s
    .toLowerCase()
    .replace(/(^|[\s\-/'])([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase());
}

export function cleanMerchantName(raw: string): string {
  const original = (raw ?? '').trim();
  if (!original) return original;

  let s = original.replace(/\s+/g, ' ');

  for (const p of PREFIXES) {
    s = s.replace(p, '');
  }

  if (/^AMZN\s*MKTP\b/i.test(s) || /^AMAZON\b/i.test(s) || /^AMZ\*/i.test(s)) {
    return 'Amazon';
  }

  // Cut at a store number / #id (and anything after, e.g. city) when preceded by text.
  s = s.replace(/(?<=\S)\s+(#\s*\d+|\d{3,})\b.*$/, '');
  // Trailing dates such as 12/04 or 12/04/24
  s = s.replace(/\s+\d{1,2}\/\d{1,2}(\/\d{2,4})?\s*$/, '');
  // Trailing province + known city
  s = s.replace(new RegExp(`\\s+(${PROVINCES})\\s*$`, 'i'), '');
  s = s.replace(new RegExp(`\\s+(${CITIES.join('|')})\\s*$`, 'i'), '');
  // Web suffixes
  s = s.replace(/\.(com|ca|net|org)\b.*$/i, '');
  // Remaining separators
  s = s.replace(/[*]+/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/^[\s\-#]+|[\s\-#]+$/g, '');

  if (!s) return original;
  return titleCase(s);
}

export function normalizeMerchantKey(s: string): string {
  return cleanMerchantName(s).toLowerCase().replace(/[^a-z0-9]/g, '');
}
