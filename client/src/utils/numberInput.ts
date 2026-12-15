const nativeValueSetter =
  typeof HTMLInputElement !== 'undefined'
    ? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    : undefined;

/**
 * Removes redundant leading zeros from a numeric string while keeping
 * "0", "-0", "0.x", and "-0.x" intact.
 */
export function stripLeadingZeros(raw: string): string {
  if (!raw) return raw;
  return raw.replace(/^(-?)0+(?=\d)/, '$1');
}

function normalizeNumberInputElement(el: HTMLInputElement): void {
  if (el.type !== 'number') return;
  const raw = el.value;
  if (!raw) return;
  const cleaned = stripLeadingZeros(raw);
  if (cleaned === raw) return;
  if (nativeValueSetter) {
    nativeValueSetter.call(el, cleaned);
  } else {
    el.value = cleaned;
  }
}

function isAutoSelectableNumberInput(el: HTMLInputElement): boolean {
  if (el.disabled || el.readOnly) return false;
  if (el.type === 'number') return true;
  if (el.type === 'text' && (el.inputMode === 'decimal' || el.inputMode === 'numeric')) return true;
  return false;
}

let installed = false;

/**
 * Installs app-wide capture-phase listeners so every <input type="number">
 * automatically strips leading zeros while typing/blurring and selects all
 * text on focus or first click.
 */
export function installGlobalNumberInputNormalization(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;

  const normalizeHandler = (event: Event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.type === 'number') {
      normalizeNumberInputElement(target);
    }
  };

  let pendingSelectEl: HTMLInputElement | null = null;

  const focusHandler = (event: FocusEvent) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || !isAutoSelectableNumberInput(target)) {
      return;
    }
    pendingSelectEl = target;
    try {
      target.select();
    } catch {
      // Ignore unsupported selection errors
    }
    window.requestAnimationFrame(() => {
      if (document.activeElement === target) {
        try {
          target.select();
        } catch {
          // Ignore unsupported selection errors
        }
      }
    });
  };

  const mouseUpHandler = (event: MouseEvent) => {
    if (!pendingSelectEl) return;
    const target = event.target;
    const el = pendingSelectEl;
    pendingSelectEl = null;
    if (target === el && document.activeElement === el) {
      // Prevent the browser's click-to-caret step from clearing the auto-selected value
      event.preventDefault();
      try {
        el.select();
      } catch {
        // Ignore unsupported selection errors
      }
    }
  };

  document.addEventListener('input', normalizeHandler, true);
  document.addEventListener('blur', normalizeHandler, true);
  document.addEventListener('focusin', focusHandler, true);
  document.addEventListener('mouseup', mouseUpHandler, true);
}
