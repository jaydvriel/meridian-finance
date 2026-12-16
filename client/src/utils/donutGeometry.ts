export interface DonutSliceInput {
  key: string;
  label: string;
  detail?: string;
  valueCad: number;
  pct: number;
  color: string;
}

export interface ComputedDonutSlice extends DonutSliceInput {
  startAngle: number;
  endAngle: number;
  midAngle: number;
  unitX: number;
  unitY: number;
  centroidX: number;
  centroidY: number;
  pathD: string;
  isFullCircle: boolean;
}

export interface DonutGeometryOptions {
  cx?: number;
  cy?: number;
  innerRadius?: number;
  outerRadius?: number;
  padAngleDeg?: number;
}

export type SliceVisualState = 'idle' | 'hover' | 'selected' | 'dimmed';

function round2(n: number): number {
  const r = Math.round((n + Number.EPSILON) * 100) / 100;
  return r === 0 ? 0 : r;
}

export function computeDonutSlices(
  inputs: readonly DonutSliceInput[],
  opts?: DonutGeometryOptions,
): ComputedDonutSlice[] {
  const cx = opts?.cx ?? 110;
  const cy = opts?.cy ?? 110;
  const innerRadius = opts?.innerRadius ?? 60;
  const outerRadius = opts?.outerRadius ?? 88;
  const padAngleDeg = opts?.padAngleDeg ?? 2.2;

  const valid = inputs.filter((s) => Number.isFinite(s.valueCad) && s.valueCad > 0);
  if (valid.length === 0) return [];

  const total = valid.reduce((sum, s) => sum + s.valueCad, 0);
  if (!Number.isFinite(total) || total <= 0) return [];

  const midR = (innerRadius + outerRadius) / 2;

  if (valid.length === 1) {
    const only = valid[0];
    const startAngle = -Math.PI / 2;
    const endAngle = (3 * Math.PI) / 2;
    const pathD = [
      `M ${round2(cx)} ${round2(cy - outerRadius)}`,
      `A ${outerRadius} ${outerRadius} 0 1 1 ${round2(cx)} ${round2(cy + outerRadius)}`,
      `A ${outerRadius} ${outerRadius} 0 1 1 ${round2(cx)} ${round2(cy - outerRadius)}`,
      'Z',
      `M ${round2(cx)} ${round2(cy - innerRadius)}`,
      `A ${innerRadius} ${innerRadius} 0 1 0 ${round2(cx)} ${round2(cy + innerRadius)}`,
      `A ${innerRadius} ${innerRadius} 0 1 0 ${round2(cx)} ${round2(cy - innerRadius)}`,
      'Z',
    ].join(' ');

    return [
      {
        ...only,
        startAngle,
        endAngle,
        midAngle: startAngle,
        unitX: 0,
        unitY: 0,
        centroidX: round2(cx),
        centroidY: round2(cy - midR),
        pathD,
        isFullCircle: true,
      },
    ];
  }

  const padRadBase = (padAngleDeg * Math.PI) / 180;
  const result: ComputedDonutSlice[] = [];
  let cursor = -Math.PI / 2;

  for (const slice of valid) {
    const rawSweep = (slice.valueCad / total) * Math.PI * 2;
    const pad = Math.min(padRadBase, rawSweep * 0.28);
    const startAngle = cursor + pad / 2;
    const endAngle = cursor + rawSweep - pad / 2;
    cursor += rawSweep;

    const midAngle = (startAngle + endAngle) / 2;
    const unitX = Math.cos(midAngle);
    const unitY = Math.sin(midAngle);
    const centroidX = round2(cx + unitX * midR);
    const centroidY = round2(cy + unitY * midR);

    const sweep = endAngle - startAngle;
    const largeArc = sweep > Math.PI ? 1 : 0;

    const ox1 = round2(cx + outerRadius * Math.cos(startAngle));
    const oy1 = round2(cy + outerRadius * Math.sin(startAngle));
    const ox2 = round2(cx + outerRadius * Math.cos(endAngle));
    const oy2 = round2(cy + outerRadius * Math.sin(endAngle));

    const ix1 = round2(cx + innerRadius * Math.cos(endAngle));
    const iy1 = round2(cy + innerRadius * Math.sin(endAngle));
    const ix2 = round2(cx + innerRadius * Math.cos(startAngle));
    const iy2 = round2(cy + innerRadius * Math.sin(startAngle));

    const pathD = [
      `M ${ox1} ${oy1}`,
      `A ${outerRadius} ${outerRadius} 0 ${largeArc} 1 ${ox2} ${oy2}`,
      `L ${ix1} ${iy1}`,
      `A ${innerRadius} ${innerRadius} 0 ${largeArc} 0 ${ix2} ${iy2}`,
      'Z',
    ].join(' ');

    result.push({
      ...slice,
      startAngle,
      endAngle,
      midAngle,
      unitX,
      unitY,
      centroidX,
      centroidY,
      pathD,
      isFullCircle: false,
    });
  }

  return result;
}

export function getSlicePopOffset(
  slice: Pick<ComputedDonutSlice, 'unitX' | 'unitY' | 'isFullCircle'>,
  state: SliceVisualState,
): { x: number; y: number; scale: number } {
  if (slice.isFullCircle) {
    if (state === 'selected') return { x: 0, y: 0, scale: 1.045 };
    if (state === 'hover') return { x: 0, y: 0, scale: 1.022 };
    return { x: 0, y: 0, scale: 1 };
  }

  switch (state) {
    case 'selected':
      return { x: round2(slice.unitX * 9), y: round2(slice.unitY * 9), scale: 1.045 };
    case 'hover':
      return { x: round2(slice.unitX * 4), y: round2(slice.unitY * 4), scale: 1.02 };
    case 'dimmed':
      return { x: round2(-slice.unitX * 1.2), y: round2(-slice.unitY * 1.2), scale: 0.975 };
    case 'idle':
      return { x: 0, y: 0, scale: 1 };
  }
}

export function getSlicePopTransform(
  slice: Pick<ComputedDonutSlice, 'unitX' | 'unitY' | 'isFullCircle'>,
  state: SliceVisualState,
): string {
  const { x, y, scale } = getSlicePopOffset(slice, state);
  return `translate(${x}px, ${y}px) scale(${scale})`;
}
