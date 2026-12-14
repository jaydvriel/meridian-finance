import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import './SearchableSelect.css';

export interface SearchableSelectOptionMeta {
  isSubcategory?: boolean;
  parentName?: string;
}

export interface SearchableSelectProps {
  id?: string;
  value: string;
  options: string[];
  optionMeta?: Record<string, SearchableSelectOptionMeta>;
  onChange: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  ariaLabel?: string;
  className?: string;
}

const ESTIMATED_MENU_HEIGHT = 260;

export function SearchableSelect({
  id,
  value,
  options,
  optionMeta,
  onChange,
  placeholder = 'Select…',
  searchPlaceholder = 'Search categories…',
  ariaLabel,
  className = '',
}: SearchableSelectProps) {
  const [open, setOpen] = useState(false);
  const [direction, setDirection] = useState<'bottom' | 'top'>('bottom');
  const [query, setQuery] = useState('');

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => {
      if (opt.toLowerCase().includes(q)) return true;
      const parentName = optionMeta?.[opt]?.parentName;
      return Boolean(parentName && parentName.toLowerCase().includes(q));
    });
  }, [options, optionMeta, query]);

  const toggleOpen = () => {
    if (!open && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;
      setDirection(
        spaceBelow >= ESTIMATED_MENU_HEIGHT || spaceBelow >= spaceAbove ? 'bottom' : 'top',
      );
      setQuery('');
    }
    setOpen((prev) => !prev);
  };

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      searchRef.current?.focus();
    });

    const handlePointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleSelect = (opt: string) => {
    onChange(opt);
    setOpen(false);
    setQuery('');
  };

  const searchBar = (
    <div className="searchable-select-search-wrap">
      <Search size={13} className="searchable-select-search-icon" />
      <input
        ref={searchRef}
        type="text"
        className="searchable-select-search-input"
        placeholder={searchPlaceholder}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-label={searchPlaceholder}
      />
    </div>
  );

  const optionsList = (
    <div className="searchable-select-list" role="listbox" aria-label={ariaLabel ?? placeholder}>
      {filteredOptions.length === 0 ? (
        <div className="searchable-select-empty">No matching categories</div>
      ) : (
        filteredOptions.map((opt) => {
          const isSelected = opt === value;
          const isSub = Boolean(optionMeta?.[opt]?.isSubcategory);
          return (
            <button
              key={opt}
              type="button"
              role="option"
              aria-selected={isSelected}
              className={`searchable-select-option${isSelected ? ' is-selected' : ''}${isSub ? ' is-subcategory' : ''}`}
              onClick={() => handleSelect(opt)}
            >
              <span className="searchable-select-option-label">
                {isSub ? (
                  <span className="searchable-select-sub-mark" aria-hidden="true">
                    ↳
                  </span>
                ) : null}
                <span>{opt}</span>
              </span>
              {isSelected ? <Check size={13} /> : null}
            </button>
          );
        })
      )}
    </div>
  );

  return (
    <div className={`searchable-select-wrap ${className}`.trim()} ref={wrapRef}>
      <button
        id={id}
        ref={triggerRef}
        type="button"
        className="input input-sm searchable-select-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={toggleOpen}
      >
        <span
          className={`searchable-select-value${value ? '' : ' searchable-select-placeholder'}`}
        >
          {value || placeholder}
        </span>
        <ChevronDown size={14} className="searchable-select-chevron" />
      </button>

      {open ? (
        <div className={`searchable-select-menu searchable-select-menu--${direction}`}>
          {direction === 'bottom' ? (
            <>
              {searchBar}
              {optionsList}
            </>
          ) : (
            <>
              {optionsList}
              {searchBar}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
