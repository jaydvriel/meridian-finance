import { normalizeMerchantKey } from './merchantCleaner';

const DAY_MS = 86_400_000;

function dayNumber(date: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (m) return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS;
  return Math.floor(new Date(date).getTime() / DAY_MS);
}

export function findPossibleDuplicates<
  T extends {
    id: string;
    accountId: string;
    date: string;
    amount: number;
    merchant: string;
    isTransfer: boolean;
    duplicateDismissed?: boolean;
  },
>(txs: T[]): Array<[T, T]> {
  const groups = new Map<string, T[]>();
  for (const tx of txs) {
    if (tx.isTransfer) continue;
    const cents = Math.round(tx.amount * 100);
    if (cents === 0) continue;
    const key = `${tx.accountId}|${cents}|${normalizeMerchantKey(tx.merchant)}`;
    const list = groups.get(key);
    if (list) list.push(tx);
    else groups.set(key, [tx]);
  }

  const pairs: Array<[T, T]> = [];
  for (const list of groups.values()) {
    list.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    for (let i = 0; i < list.length - 1; i++) {
      const a = list[i];
      const b = list[i + 1];
      if (a.duplicateDismissed || b.duplicateDismissed) continue;
      if (Math.abs(dayNumber(b.date) - dayNumber(a.date)) <= 3) pairs.push([a, b]);
    }
  }

  pairs.sort(
    (p, q) =>
      p[0].date.localeCompare(q[0].date) ||
      p[0].id.localeCompare(q[0].id) ||
      p[1].date.localeCompare(q[1].date) ||
      p[1].id.localeCompare(q[1].id),
  );
  return pairs;
}
