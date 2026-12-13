import { useEffect, useState } from 'react';
import type { TransactionBucket, Workspace } from '@shared/types/finance';

export interface BudgetSplitTargets {
  needs: number;
  wants: number;
  savings: number;
}

export const DEFAULT_BUDGET_SPLIT: BudgetSplitTargets = {
  needs: 50,
  wants: 30,
  savings: 20,
};

const EVENT_NAME = 'meridian:budget-split-change';

function storageKey(workspace: Workspace): string {
  return `meridian:budget-split:${workspace}`;
}

export function isValidBudgetSplit(split: BudgetSplitTargets): boolean {
  const { needs, wants, savings } = split;
  if (![needs, wants, savings].every((n) => Number.isFinite(n) && n >= 0 && n <= 100)) {
    return false;
  }
  return Math.abs(needs + wants + savings - 100) < 0.01;
}

export function loadBudgetSplit(workspace: Workspace): BudgetSplitTargets {
  try {
    const raw = window.localStorage.getItem(storageKey(workspace));
    if (!raw) return DEFAULT_BUDGET_SPLIT;
    const parsed = JSON.parse(raw) as Partial<BudgetSplitTargets>;
    const candidate: BudgetSplitTargets = {
      needs: Number(parsed.needs),
      wants: Number(parsed.wants),
      savings: Number(parsed.savings),
    };
    return isValidBudgetSplit(candidate) ? candidate : DEFAULT_BUDGET_SPLIT;
  } catch {
    return DEFAULT_BUDGET_SPLIT;
  }
}

export function saveBudgetSplit(workspace: Workspace, split: BudgetSplitTargets): void {
  const normalized: BudgetSplitTargets = {
    needs: Math.round(split.needs * 10) / 10,
    wants: Math.round(split.wants * 10) / 10,
    savings: Math.round(split.savings * 10) / 10,
  };
  try {
    window.localStorage.setItem(storageKey(workspace), JSON.stringify(normalized));
  } catch {
    // Ignore storage errors (private browsing, quota)
  }
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: { workspace, split: normalized } }));
}

export function formatSplitLabel(split: BudgetSplitTargets): string {
  return `${split.needs} / ${split.wants} / ${split.savings}`;
}

export function getBucketTargetPct(split: BudgetSplitTargets, bucket: TransactionBucket): number {
  if (bucket === 'needs') return split.needs;
  if (bucket === 'wants') return split.wants;
  if (bucket === 'savings') return split.savings;
  return 0;
}

export function useBudgetSplit(workspace: Workspace): [
  BudgetSplitTargets,
  (next: BudgetSplitTargets) => void,
] {
  const [split, setSplit] = useState<BudgetSplitTargets>(() => loadBudgetSplit(workspace));

  useEffect(() => {
    setSplit(loadBudgetSplit(workspace));
  }, [workspace]);

  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<{ workspace?: Workspace; split?: BudgetSplitTargets }>)
        .detail;
      if (detail?.workspace === workspace && detail.split && isValidBudgetSplit(detail.split)) {
        setSplit(detail.split);
      } else {
        setSplit(loadBudgetSplit(workspace));
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === storageKey(workspace)) {
        setSplit(loadBudgetSplit(workspace));
      }
    };
    window.addEventListener(EVENT_NAME, onChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(EVENT_NAME, onChange);
      window.removeEventListener('storage', onStorage);
    };
  }, [workspace]);

  const updateSplit = (next: BudgetSplitTargets) => {
    setSplit(next);
    saveBudgetSplit(workspace, next);
  };

  return [split, updateSplit];
}
