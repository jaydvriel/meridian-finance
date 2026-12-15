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

let installed = false;

/**
 * Installs app-wide capture-phase listeners so every <input type="number">
 * automatically strips leading zeros while typing and on blur.
 */
export function installGlobalNumberInputNormalization(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;

  const handler = (event: Event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.type === 'number') {
      normalizeNumberInputElement(target);
    }
  };

  document.addEventListener('input', handler, true);
  document.addEventListener('blur', handler, true);
}
