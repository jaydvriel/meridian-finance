export function getMonthRangeForDate(isoDate: string): { from: string; to: string } | null {
  const match = /^(\d{4})-(\d{2})/.exec(isoDate.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const ym = `${match[1]}-${match[2]}`;
  return {
    from: `${ym}-01`,
    to: `${ym}-${String(daysInMonth).padStart(2, '0')}`,
  };
}

export function buildTransactionHref(tx: {
  id: string;
  date: string;
  isTransfer?: boolean;
}): string {
  const params = new URLSearchParams();
  params.set('txId', tx.id);
  const range = getMonthRangeForDate(tx.date);
  if (range) {
    params.set('from', range.from);
    params.set('to', range.to);
  }
  if (tx.isTransfer) {
    params.set('includeTransfers', '1');
  }
  return `/transactions?${params.toString()}`;
}
