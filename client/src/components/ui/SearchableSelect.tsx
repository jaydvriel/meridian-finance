import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [menuStyle, setMenuStyle] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxHeight: number;
  }>({ left: 0, width: 210, maxHeight: ESTIMATED_MENU_HEIGHT });

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => {
      if (opt.toLowerCase().includes(q)) return true;
      const parentName = optionMeta?.[opt]?.parentName;
      return Boolean(parentName && parentName.toLowerCase().includes(q));
    });
  }, [options, optionMeta, query]);

  const updateMenuPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const margin = 12;
    const gap = 4;
    const spaceBelow = window.innerHeight - rect.bottom - margin - gap;
    const spaceAbove = rect.top - margin - gap;
    const nextDir: 'bottom' | 'top' =
      spaceBelow >= ESTIMATED_MENU_HEIGHT || spaceBelow >= spaceAbove ? 'bottom' : 'top';
    const maxHeight = Math.max(120, Math.min(280, nextDir === 'bottom' ? spaceBelow : spaceAbove));
    const width = Math.max(rect.width, 210);
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));

    setDirection(nextDir);
    if (nextDir === 'bottom') {
      setMenuStyle({ top: rect.bottom + gap, left, width, maxHeight });
    } else {
      setMenuStyle({ bottom: window.innerHeight - rect.top + gap, left, width, maxHeight });
    }
  }, []);

  const toggleOpen = () => {
    if (!open) {
      updateMenuPosition();
      setQuery('');
    }
    setOpen((prev) => !prev);
  };

  useLayoutEffect(() => {
    if (!open) return;
    updateMenuPosition();
  }, [open, updateMenuPosition]);

  useEffect(() => {
    if (!open) return;
    const selectedIdx = filteredOptions.findIndex((opt) => opt === value);
    setActiveIndex(selectedIdx >= 0 ? selectedIdx : 0);
  }, [open, query, filteredOptions, value]);

  useEffect(() => {
    if (!open) return;
    optionRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      searchRef.current?.focus();
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        wrapRef.current &&
        !wrapRef.current.contains(target) &&
        (!menuRef.current || !menuRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (filteredOptions.length === 0) return;

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActiveIndex((prev) => (prev + 1) % filteredOptions.length);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveIndex((prev) => (prev - 1 + filteredOptions.length) % filteredOptions.length);
      } else if (event.key === 'Home') {
        event.preventDefault();
        setActiveIndex(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        setActiveIndex(filteredOptions.length - 1);
      } else if (event.key === 'Enter') {
        const picked = filteredOptions[activeIndex];
        if (picked !== undefined) {
          event.preventDefault();
          onChange(picked);
          setOpen(false);
          setQuery('');
          triggerRef.current?.focus();
        }
      }
    };

    const handleScrollOrResize = (event: Event) => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) {
        return;
      }
      updateMenuPosition();
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [open, updateMenuPosition, filteredOptions, activeIndex, onChange]);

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
        filteredOptions.map((opt, idx) => {
          const isSelected = opt === value;
          const isActive = idx === activeIndex;
          const isSub = Boolean(optionMeta?.[opt]?.isSubcategory);
          return (
            <button
              key={opt}
              ref={(el) => {
                optionRefs.current[idx] = el;
              }}
              type="button"
              role="option"
              aria-selected={isSelected}
              className={`searchable-select-option${isSelected ? ' is-selected' : ''}${
                isActive ? ' is-active' : ''
              }${isSub ? ' is-subcategory' : ''}`}
              onMouseEnter={() => setActiveIndex(idx)}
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
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            updateMenuPosition();
            setQuery('');
            setOpen(true);
          }
        }}
      >
        <span
          className={`searchable-select-value${value ? '' : ' searchable-select-placeholder'}`}
        >
          {value || placeholder}
        </span>
        <ChevronDown size={14} className="searchable-select-chevron" />
      </button>

      {open && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={menuRef}
              className={`searchable-select-menu searchable-select-menu--${direction}`}
              style={{
                top: menuStyle.top,
                bottom: menuStyle.bottom,
                left: menuStyle.left,
                width: menuStyle.width,
                maxHeight: menuStyle.maxHeight,
              }}
            >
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
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
