import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeftRight,
  ArrowUpRight,
  Bookmark,
  Check,
  ChevronDown,
  ExternalLink,
  Keyboard,
  Pencil,
  SkipForward,
  Split,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CategorySuggestion,
  DuplicatePair,
  ReviewQueueItem,
  SavedTransactionView,
} from '@shared/types/api';
import type { Transaction, TransactionBucket } from '@shared/types/finance';
import {
  MoneyText,
  SearchableSelect,
  StatusBadge,
  type SearchableSelectOptionMeta,
  type StatusTone,
} from './ui';
import { formatDate } from '../utils/format';
import {
  buildAccountsHref,
  buildBudgetHref,
  buildTransactionHref,
  buildTransactionsHref,
} from '../utils/navigation';

export function txDisplayName(tx: Transaction): string {
  return tx.displayMerchant || tx.merchant || tx.description;
}

export function txOriginalText(tx: Transaction): string {
  return tx.description || tx.merchant;
}

function sourceBadgeMeta(source: Transaction['source']): { label: string; tone: StatusTone } {
  switch (source) {
    case 'plaid':
      return { label: 'Plaid', tone: 'benchmark' };
    case 'snaptrade':
      return { label: 'SnapTrade', tone: 'benchmark' };
    case 'import':
      return { label: 'Import', tone: 'warning' };
    case 'manual':
      return { label: 'Manual', tone: 'neutral' };
    case 'seed':
      return { label: 'Demo', tone: 'neutral' };
    default:
      return { label: String(source), tone: 'neutral' };
  }
}

/* ------------------------------------------------------------------ */
/* Review card                                                         */
/* ------------------------------------------------------------------ */

export interface ReviewSelection {
  txId: string | null;
  chip: number | null;
  manual: string | null;
}

export function defaultReviewSelection(item: ReviewQueueItem | undefined): ReviewSelection {
  if (!item) return { txId: null, chip: null, manual: null };
  const idx = item.suggestions.findIndex((s) => s.confidence === 'high');
  return { txId: item.transaction.id, chip: idx >= 0 ? idx : null, manual: null };
}

interface ReviewCardBodyProps {
  item: ReviewQueueItem | undefined;
  pendingCount: number;
  selection: ReviewSelection;
  onSelectChip: (idx: number) => void;
  onManualCategory: (category: string) => void;
  categoryOptions: string[];
  categoryOptionMeta: Record<string, SearchableSelectOptionMeta>;
  accountName: string;
  accountHref?: string;
  busy: boolean;
  onAccept: () => void;
  onSkip: () => void;
  onSplit: () => void;
  onEdit: () => void;
  onMarkTransfer?: () => void;
  onFilterMerchant?: (merchant: string) => void;
  onFilterAccount?: (accountId: string) => void;
  onFilterPending?: () => void;
  onClose: () => void;
  onToggleShortcuts: () => void;
}

export function ReviewCardBody({
  item,
  pendingCount,
  selection,
  onSelectChip,
  onManualCategory,
  categoryOptions,
  categoryOptionMeta,
  accountName,
  accountHref,
  busy,
  onAccept,
  onSkip,
  onSplit,
  onEdit,
  onMarkTransfer,
  onFilterMerchant,
  onFilterAccount,
  onFilterPending,
  onClose,
  onToggleShortcuts,
}: ReviewCardBodyProps) {
  if (!item) {
    return (
      <div className="rv-empty">
        <span className="rv-empty-icon">
          <Check size={22} />
        </span>
        <strong>All caught up</strong>
        <p>Nothing is waiting for review right now. New transactions will show up here.</p>
        <div className="rv-empty-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
            Back to ledger
          </button>
          <Link to={buildBudgetHref()} className="btn btn-secondary btn-sm" onClick={onClose}>
            Check Budget
          </Link>
          <Link
            to={buildAccountsHref({ tab: 'sync' })}
            className="btn btn-secondary btn-sm"
            onClick={onClose}
          >
            Sync Accounts
          </Link>
        </div>
      </div>
    );
  }

  const tx = item.transaction;
  const name = txDisplayName(tx);
  const original = txOriginalText(tx);
  const selectedSuggestion: CategorySuggestion | null =
    selection.manual === null && selection.chip !== null
      ? (item.suggestions[selection.chip] ?? null)
      : null;
  const canAccept = selection.manual !== null || selectedSuggestion !== null;
  const resolvedAccountHref =
    accountHref ?? buildAccountsHref({ tab: 'accounts', accountId: tx.accountId });

  return (
    <div className="rv-card">
      <div className="rv-progress">
        <span className="tabular-nums">{pendingCount} to review</span>
        <button
          type="button"
          className="btn btn-ghost btn-sm rv-kbd-btn"
          onClick={onToggleShortcuts}
          aria-label="Keyboard shortcuts"
          title="Keyboard shortcuts (?)"
        >
          <Keyboard size={14} />
        </button>
      </div>

      <div className="rv-head">
        <div className="rv-head-main">
          <h3 className="rv-merchant" title={original}>
            {onFilterMerchant ? (
              <button
                type="button"
                className="rv-merchant-btn"
                onClick={() => onFilterMerchant(name)}
                title={`Inspect all transactions matching "${name}"`}
              >
                {name}
              </button>
            ) : (
              <Link
                to={buildTransactionsHref({ search: name })}
                className="rv-merchant-btn"
                onClick={onClose}
                title={`Inspect all transactions matching "${name}"`}
              >
                {name}
              </Link>
            )}
          </h3>
          {original && original !== name ? (
            <p className="rv-original" title="Original bank text">
              {original}
            </p>
          ) : null}
        </div>
        <div className="rv-amount tabular-nums">
          <MoneyText
            amount={tx.amount}
            currency={tx.currency}
            signed
            colorize={!tx.isTransfer}
          />
        </div>
      </div>

      <div className="rv-meta">
        <span>{formatDate(tx.date, 'medium')}</span>
        <span aria-hidden="true">·</span>
        <span className="tx-badge-with-jump">
          {onFilterAccount ? (
            <button
              type="button"
              className="rv-meta-link"
              onClick={() => onFilterAccount(tx.accountId)}
              title={`Filter ledger to ${accountName}`}
            >
              {accountName}
            </button>
          ) : (
            <Link
              to={buildTransactionsHref({ accountId: tx.accountId })}
              className="rv-meta-link"
              onClick={onClose}
              title={`Filter ledger to ${accountName}`}
            >
              {accountName}
            </Link>
          )}
          <Link
            to={resolvedAccountHref}
            className="inline-jump-link"
            onClick={onClose}
            title={`Open ${accountName}`}
            aria-label={`Open ${accountName}`}
          >
            <ArrowUpRight size={11} />
          </Link>
        </span>
        {tx.pending ? (
          onFilterPending ? (
            <button
              type="button"
              className="rv-pending rv-pending-btn"
              onClick={onFilterPending}
              title="Filter pending transactions in ledger"
            >
              Pending
            </button>
          ) : (
            <Link
              to={buildTransactionsHref({ pending: true })}
              className="rv-pending rv-pending-btn"
              onClick={onClose}
              title="Filter pending transactions in ledger"
            >
              Pending
            </Link>
          )
        ) : null}
        <span aria-hidden="true">·</span>
        <Link
          to={buildBudgetHref({
            tab: 'categories',
            category: tx.category,
            month: tx.date.slice(0, 7),
          })}
          className="rv-current rv-meta-link"
          onClick={onClose}
          title={`View "${tx.category}" in Budget`}
        >
          <span>Currently: {tx.category}</span>
          <ArrowUpRight size={11} aria-hidden="true" />
        </Link>
      </div>

      <div className="rv-section-label">Suggested category</div>
      {item.suggestions.length > 0 ? (
        <div className="rv-chips" role="radiogroup" aria-label="Suggested categories">
          {item.suggestions.map((s, idx) => {
            const selected = selection.manual === null && selection.chip === idx;
            return (
              <button
                key={`${s.category}-${idx}`}
                type="button"
                role="radio"
                aria-checked={selected}
                className={`rv-chip is-${s.confidence} ${selected ? 'is-selected' : ''}`}
                title={s.reason}
                onClick={() => onSelectChip(idx)}
              >
                {idx < 9 ? <kbd className="rv-chip-key">{idx + 1}</kbd> : null}
                <span className="rv-chip-label">{s.category}</span>
                <span className="rv-chip-conf">{s.confidence}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <p className="rv-hint">No suggestions yet — pick a category below.</p>
      )}
      {selectedSuggestion ? <p className="rv-reason">{selectedSuggestion.reason}</p> : null}

      <div className="rv-manual">
        <span className="rv-section-label">Or choose another</span>
        <SearchableSelect
          value={selection.manual ?? ''}
          options={categoryOptions}
          optionMeta={categoryOptionMeta}
          onChange={onManualCategory}
          placeholder="Choose a category…"
          searchPlaceholder="Search categories…"
          ariaLabel="Choose a different category"
        />
      </div>

      <div className="rv-actions">
        <button
          type="button"
          className="btn btn-primary rv-accept"
          disabled={busy || !canAccept}
          onClick={onAccept}
        >
          <Check size={15} />
          <span>
            {busy
              ? 'Saving…'
              : `Accept${selection.manual ?? selectedSuggestion?.category ? ` · ${selection.manual ?? selectedSuggestion?.category}` : ''}`}
          </span>
        </button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onSkip}>
          <SkipForward size={14} />
          <span>Skip</span>
        </button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onSplit}>
          <Split size={14} />
          <span>Split</span>
        </button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onEdit}>
          <Pencil size={14} />
          <span>Edit</span>
        </button>
        {onMarkTransfer ? (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={onMarkTransfer}
            title="Mark as internal transfer and clear from review queue"
          >
            <ArrowLeftRight size={14} />
            <span>Mark Transfer</span>
          </button>
        ) : null}
        <Link
          to={buildTransactionHref(tx)}
          className="btn btn-ghost"
          onClick={onClose}
          title="Highlight this transaction in the ledger"
        >
          <ExternalLink size={14} />
          <span>View in ledger</span>
        </Link>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Always-do-this prompt                                               */
/* ------------------------------------------------------------------ */

export interface RulePromptState {
  merchant: string;
  bucket: TransactionBucket;
  pattern: string;
  category: string;
  matchCount: number;
}

export function RulePromptBar({
  prompt,
  busy,
  onCreate,
  onDismiss,
  onPreviewMatches,
  onOpenRules,
}: {
  prompt: RulePromptState;
  busy: boolean;
  onCreate: () => void;
  onDismiss: () => void;
  onPreviewMatches?: () => void;
  onOpenRules?: () => void;
}) {
  return (
    <div className="rule-prompt" role="status" aria-live="polite">
      <div className="rule-prompt-text">
        Always categorize <strong>{prompt.merchant}</strong> as <strong>{prompt.category}</strong>?
        {prompt.matchCount > 0 ? (
          <>
            {' '}
            {onPreviewMatches ? (
              <button
                type="button"
                className="rule-prompt-sub-btn"
                onClick={onPreviewMatches}
                title={`Filter ledger to transactions matching "${prompt.pattern}"`}
              >
                Also fixes {prompt.matchCount} past transaction{prompt.matchCount === 1 ? '' : 's'}.
              </button>
            ) : (
              <Link
                to={buildTransactionsHref({ search: prompt.pattern })}
                className="rule-prompt-sub-btn"
                title={`Filter ledger to transactions matching "${prompt.pattern}"`}
              >
                Also fixes {prompt.matchCount} past transaction{prompt.matchCount === 1 ? '' : 's'}.
              </Link>
            )}
          </>
        ) : null}
      </div>
      <div className="rule-prompt-actions">
        {onOpenRules ? (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={busy}
            onClick={onOpenRules}
          >
            Manage Rules
          </button>
        ) : (
          <Link to={buildTransactionsHref({ rules: true })} className="btn btn-secondary btn-sm">
            Manage Rules
          </Link>
        )}
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={onCreate}>
          {busy ? 'Creating…' : 'Create rule'}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={onDismiss}>
          Not now
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Shortcut cheat-sheet                                                */
/* ------------------------------------------------------------------ */

const SHORTCUTS: Array<[string, string]> = [
  ['J / K', 'Next / previous'],
  ['1–9', 'Pick Nth suggestion'],
  ['Enter', 'Accept'],
  ['S', 'Split'],
  ['E', 'Edit'],
  ['X', 'Skip'],
  ['?', 'Toggle this sheet'],
];

export function ShortcutSheet({ onClose }: { onClose: () => void }) {
  return (
    <div className="kbd-sheet" role="dialog" aria-label="Keyboard shortcuts">
      <div className="kbd-sheet-head">
        <strong>Shortcuts</strong>
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-sm"
          onClick={onClose}
          aria-label="Close shortcuts"
        >
          <X size={14} />
        </button>
      </div>
      <dl className="kbd-sheet-list">
        {SHORTCUTS.map(([k, label]) => (
          <div key={k} className="kbd-sheet-row">
            <dt>
              <kbd>{k}</kbd>
            </dt>
            <dd>{label}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Saved views menu                                                    */
/* ------------------------------------------------------------------ */

export function ViewsMenu({
  views,
  activeViewId,
  onApply,
  onSaveCurrent,
  onRename,
  onDelete,
}: {
  views: SavedTransactionView[];
  activeViewId: string | null;
  onApply: (view: SavedTransactionView) => void;
  onSaveCurrent: () => void;
  onRename: (view: SavedTransactionView) => void;
  onDelete: (view: SavedTransactionView) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const active = views.find((v) => v.id === activeViewId);

  return (
    <div className="views-menu" ref={wrapRef}>
      <button
        type="button"
        className={`btn btn-secondary btn-sm views-trigger ${active ? 'is-active' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Bookmark size={14} />
        <span>{active ? active.name : 'Views'}</span>
        <ChevronDown size={13} />
      </button>
      {open ? (
        <div className="views-popover" role="menu">
          {views.map((view) => (
            <div
              key={view.id}
              className={`views-item ${view.id === activeViewId ? 'is-active' : ''}`}
              role="none"
            >
              <button
                type="button"
                role="menuitem"
                className="views-item-main"
                onClick={() => {
                  onApply(view);
                  setOpen(false);
                }}
              >
                {view.id === activeViewId ? <Check size={13} /> : <span className="views-spacer" />}
                <span className="views-item-name">{view.name}</span>
              </button>
              {!view.builtIn ? (
                <span className="views-item-tools">
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm"
                    aria-label={`Rename ${view.name}`}
                    title="Rename"
                    onClick={() => {
                      setOpen(false);
                      onRename(view);
                    }}
                  >
                    <Pencil size={12} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm text-negative"
                    aria-label={`Delete ${view.name}`}
                    title="Delete"
                    onClick={() => {
                      setOpen(false);
                      onDelete(view);
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </span>
              ) : null}
            </div>
          ))}
          <div className="views-divider" />
          <button
            type="button"
            role="menuitem"
            className="views-save"
            onClick={() => {
              setOpen(false);
              onSaveCurrent();
            }}
          >
            + Save current view…
          </button>
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Duplicates list                                                     */
/* ------------------------------------------------------------------ */

function DuplicateSide({
  tx,
  accountName,
  onDelete,
  onEdit,
  onFilterAccount,
  onClose,
}: {
  tx: Transaction;
  accountName: string;
  onDelete: () => void;
  onEdit?: (tx: Transaction) => void;
  onFilterAccount?: (accountId: string) => void;
  onClose?: () => void;
}) {
  const srcMeta = sourceBadgeMeta(tx.source);
  const fullDesc = txOriginalText(tx);
  const display = txDisplayName(tx);

  return (
    <div className="dup-side">
      <div className="dup-head-row">
        <div className="dup-name" title={fullDesc}>
          {display}
        </div>
        <StatusBadge tone={srcMeta.tone} label={srcMeta.label} />
      </div>
      {fullDesc ? (
        <div className="dup-description" title={fullDesc}>
          {fullDesc}
        </div>
      ) : null}
      <div className="dup-meta">
        <span>{formatDate(tx.date, 'medium')}</span>
        <span aria-hidden="true">·</span>
        {onFilterAccount ? (
          <button
            type="button"
            className="dup-meta-link"
            onClick={() => onFilterAccount(tx.accountId)}
            title={`Filter ledger to ${accountName}`}
          >
            {accountName}
          </button>
        ) : (
          <Link
            to={buildTransactionsHref({ accountId: tx.accountId })}
            className="dup-meta-link"
            onClick={onClose}
          >
            {accountName}
          </Link>
        )}
      </div>
      <div className="dup-amount tabular-nums">
        <MoneyText amount={tx.amount} currency={tx.currency} signed colorize={!tx.isTransfer} />
      </div>
      <div className="dup-meta">
        <Link
          to={buildBudgetHref({
            tab: 'categories',
            category: tx.category,
            month: tx.date.slice(0, 7),
          })}
          className="dup-meta-link"
          onClick={onClose}
          title={`View "${tx.category}" in Budget`}
        >
          <span>{tx.category}</span>
          <ArrowUpRight size={11} aria-hidden="true" />
        </Link>
      </div>
      <div className="dup-side-actions">
        <Link
          to={buildTransactionHref(tx)}
          className="btn btn-ghost btn-sm"
          onClick={onClose}
          title="Highlight this copy in ledger"
        >
          <ExternalLink size={13} />
          <span>View in ledger</span>
        </Link>
        {onEdit ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => onEdit(tx)}
          >
            <Pencil size={13} />
            <span>Edit</span>
          </button>
        ) : null}
        <button type="button" className="btn btn-ghost btn-sm text-negative" onClick={onDelete}>
          <Trash2 size={13} />
          <span>Delete this one</span>
        </button>
      </div>
    </div>
  );
}

export function DuplicatesList({
  pairs,
  accountName,
  busyPairId,
  onKeepBoth,
  onDelete,
  onEdit,
  onFilterAccount,
  onClose,
}: {
  pairs: DuplicatePair[];
  accountName: (accountId: string) => string;
  busyPairId: string | null;
  onKeepBoth: (pair: DuplicatePair) => void;
  onDelete: (tx: Transaction) => void;
  onEdit?: (tx: Transaction) => void;
  onFilterAccount?: (accountId: string) => void;
  onClose?: () => void;
}) {
  if (pairs.length === 0) {
    return (
      <div className="rv-empty">
        <span className="rv-empty-icon">
          <Check size={22} />
        </span>
        <strong>No possible duplicates</strong>
        <p>We didn&apos;t find any matching pairs in your ledger.</p>
      </div>
    );
  }
  return (
    <div className="dup-list">
      {pairs.map((pair) => (
        <div key={pair.id} className="dup-pair">
          <div className="dup-sides">
            <DuplicateSide
              tx={pair.a}
              accountName={accountName(pair.a.accountId)}
              onDelete={() => onDelete(pair.a)}
              onEdit={onEdit}
              onFilterAccount={onFilterAccount}
              onClose={onClose}
            />
            <DuplicateSide
              tx={pair.b}
              accountName={accountName(pair.b.accountId)}
              onDelete={() => onDelete(pair.b)}
              onEdit={onEdit}
              onFilterAccount={onFilterAccount}
              onClose={onClose}
            />
          </div>
          <div className="dup-footer">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busyPairId === pair.id}
              onClick={() => onKeepBoth(pair)}
            >
              {busyPairId === pair.id ? 'Saving…' : 'Keep both'}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

