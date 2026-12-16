import { useEffect, useState } from 'react';
import type { BudgetSplitConfig, TransactionBucket, Workspace } from '@shared/types/finance';
import { api } from '../api/client';

export interface BudgetSplitTargets extends BudgetSplitConfig {
  needs: number;
  wants: number;
  savings: number;
}

export const DEFAULT_BUDGET_SPLIT: BudgetSplitTargets = {
  needs: 50,
  wants: 30,
  savings: 20,
};

export const BUDGET_SPLIT_CHANGE_EVENT = 'meridian:budget-split-change';
export const BUDGET_SPLIT_SAVED_EVENT = 'meridian:budget-split-saved';

const inFlightSyncs = new Map<Workspace, Promise<BudgetSplitTargets>>();
const hydratedWorkspaces = new Set<Workspace>();

function storageKey(workspace: Workspace): string {
  return `meridian:budget-split:${workspace}`;
}

function migrationStorageKey(workspace: Workspace): string {
  return `meridian:budget-split-migrated:${workspace}`;
}

function roundSplitPart(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function normalizeBudgetSplit(split: BudgetSplitTargets): BudgetSplitTargets {
  return {
    needs: roundSplitPart(Number(split.needs)),
    wants: roundSplitPart(Number(split.wants)),
    savings: roundSplitPart(Number(split.savings)),
  };
}

export function isValidBudgetSplit(split: BudgetSplitTargets): boolean {
  const { needs, wants, savings } = split;
  if (![needs, wants, savings].every((n) => Number.isFinite(n) && n >= 0 && n <= 100)) {
    return false;
  }
  return Math.abs(needs + wants + savings - 100) < 0.05;
}

export function isDefaultBudgetSplit(split: BudgetSplitTargets): boolean {
  return (
    Math.abs(split.needs - DEFAULT_BUDGET_SPLIT.needs) < 0.01 &&
    Math.abs(split.wants - DEFAULT_BUDGET_SPLIT.wants) < 0.01 &&
    Math.abs(split.savings - DEFAULT_BUDGET_SPLIT.savings) < 0.01
  );
}

export function isBudgetSplitMigrated(workspace: Workspace): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(migrationStorageKey(workspace)) === '1';
  } catch {
    return false;
  }
}

export function markBudgetSplitMigrated(workspace: Workspace): void {
  hydratedWorkspaces.add(workspace);
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(migrationStorageKey(workspace), '1');
  } catch {
    // Ignore storage errors
  }
}

export function loadBudgetSplit(workspace: Workspace): BudgetSplitTargets {
  if (typeof window === 'undefined') return { ...DEFAULT_BUDGET_SPLIT };
  try {
    const raw = window.localStorage.getItem(storageKey(workspace));
    if (!raw) return { ...DEFAULT_BUDGET_SPLIT };
    const parsed = JSON.parse(raw) as Partial<BudgetSplitTargets>;
    const candidate: BudgetSplitTargets = {
      needs: Number(parsed.needs),
      wants: Number(parsed.wants),
      savings: Number(parsed.savings),
    };
    return isValidBudgetSplit(candidate) ? normalizeBudgetSplit(candidate) : { ...DEFAULT_BUDGET_SPLIT };
  } catch {
    return { ...DEFAULT_BUDGET_SPLIT };
  }
}

export function writeBudgetSplitCache(
  workspace: Workspace,
  split: BudgetSplitTargets,
): BudgetSplitTargets {
  const normalized = isValidBudgetSplit(split)
    ? normalizeBudgetSplit(split)
    : { ...DEFAULT_BUDGET_SPLIT };
  hydratedWorkspaces.add(workspace);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(storageKey(workspace), JSON.stringify(normalized));
    } catch {
      // Ignore storage errors (private browsing, quota)
    }
    window.dispatchEvent(
      new CustomEvent(BUDGET_SPLIT_CHANGE_EVENT, {
        detail: { workspace, split: normalized },
      }),
    );
  }
  return normalized;
}

export function saveBudgetSplit(workspace: Workspace, split: BudgetSplitTargets): void {
  writeBudgetSplitCache(workspace, split);
}

export async function syncBudgetSplitWithServer(
  workspace: Workspace,
  opts?: { force?: boolean },
): Promise<BudgetSplitTargets> {
  if (!opts?.force) {
    const pending = inFlightSyncs.get(workspace);
    if (pending) return pending;
  }

  const task = (async (): Promise<BudgetSplitTargets> => {
    try {
      const res = await api.budget.getSplit();
      const serverSplit = isValidBudgetSplit(res.split)
        ? normalizeBudgetSplit(res.split)
        : { ...DEFAULT_BUDGET_SPLIT };

      if (res.isDefault && !isBudgetSplitMigrated(workspace)) {
        const local = loadBudgetSplit(workspace);
        if (!isDefaultBudgetSplit(local)) {
          try {
            const saved = await api.budget.updateSplit(local);
            const persisted = isValidBudgetSplit(saved.split)
              ? normalizeBudgetSplit(saved.split)
              : local;
            markBudgetSplitMigrated(workspace);
            writeBudgetSplitCache(workspace, persisted);
            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent(BUDGET_SPLIT_SAVED_EVENT, {
                  detail: { workspace, split: persisted },
                }),
              );
            }
            return persisted;
          } catch {
            // Fall through and keep local cache if server save fails
            return local;
          }
        }
      }

      markBudgetSplitMigrated(workspace);
      return writeBudgetSplitCache(workspace, serverSplit);
    } catch {
      return loadBudgetSplit(workspace);
    } finally {
      inFlightSyncs.delete(workspace);
    }
  })();

  inFlightSyncs.set(workspace, task);
  return task;
}

export async function persistBudgetSplitToServer(
  workspace: Workspace,
  split: BudgetSplitTargets,
): Promise<BudgetSplitTargets> {
  const optimistic = writeBudgetSplitCache(workspace, split);
  markBudgetSplitMigrated(workspace);
  try {
    const res = await api.budget.updateSplit(optimistic);
    const saved = isValidBudgetSplit(res.split)
      ? normalizeBudgetSplit(res.split)
      : optimistic;
    writeBudgetSplitCache(workspace, saved);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent(BUDGET_SPLIT_SAVED_EVENT, {
          detail: { workspace, split: saved },
        }),
      );
    }
    return saved;
  } catch {
    return optimistic;
  }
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
    if (!hydratedWorkspaces.has(workspace)) {
      let active = true;
      void syncBudgetSplitWithServer(workspace).then((resolved) => {
        if (active) setSplit(resolved);
      });
      return () => {
        active = false;
      };
    }
    return undefined;
  }, [workspace]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<{ workspace?: Workspace; split?: BudgetSplitTargets }>)
        .detail;
      if (detail?.workspace === workspace && detail.split && isValidBudgetSplit(detail.split)) {
        setSplit(normalizeBudgetSplit(detail.split));
      } else if (!detail?.workspace || detail.workspace === workspace) {
        setSplit(loadBudgetSplit(workspace));
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === storageKey(workspace)) {
        setSplit(loadBudgetSplit(workspace));
      }
    };
    window.addEventListener(BUDGET_SPLIT_CHANGE_EVENT, onChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(BUDGET_SPLIT_CHANGE_EVENT, onChange);
      window.removeEventListener('storage', onStorage);
    };
  }, [workspace]);

  const updateSplit = (next: BudgetSplitTargets) => {
    const optimistic = writeBudgetSplitCache(workspace, next);
    setSplit(optimistic);
    void persistBudgetSplitToServer(workspace, optimistic);
  };

  return [split, updateSplit];
}

