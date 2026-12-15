// Display scale of the channel chart: which count sits at the top of the bars (like the
// bench rig's fs / fs/2 / fs/4 / fs/8). Display only: the counts themselves never change.

export interface ScaleChoice {
  key: string;
  label: string;
  divisor: number | "fit"; // top = full scale / divisor, or "fit": just above the largest bar
}

export const SCALES: readonly ScaleChoice[] = [
  { key: "1", label: "Full scale", divisor: 1 },
  { key: "2", label: "1/2", divisor: 2 },
  { key: "4", label: "1/4", divisor: 4 },
  { key: "8", label: "1/8", divisor: 8 },
  { key: "16", label: "1/16", divisor: 16 },
  { key: "64", label: "1/64", divisor: 64 },
  { key: "256", label: "1/256", divisor: 256 },
  { key: "fit", label: "Fit largest bar", divisor: "fit" },
];

export const DEFAULT_SCALE = "1";

export function scaleChoice(key: string): ScaleChoice {
  return SCALES.find((c) => c.key === key) ?? SCALES[0];
}

/** The next "round" number (1, 2, 5 × 10^k) at or above v, so the axis reads easily. */
export function niceCeil(v: number): number {
  if (!(v > 1)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** The count at the top of the bars (at least 1, never above full scale). */
export function scaleTop(choice: ScaleChoice, fs: number, counts: readonly number[]): number {
  const full = Math.max(1, fs);
  if (choice.divisor === "fit") return Math.min(full, niceCeil(Math.max(1, ...counts)));
  return Math.max(1, Math.floor(full / choice.divisor));
}

/** Bar height as a share of the plot, 0 … 1; above the top it is clipped at 1. */
export function barShare(count: number, top: number, log: boolean): number {
  const v = Math.max(0, count);
  const f = log ? Math.log1p(v) / Math.log1p(top) : v / top;
  return Math.min(1, f);
}

/** The count at a share of the plot height (inverse of barShare), for the axis labels. */
export function countAt(share: number, top: number, log: boolean): number {
  return log ? Math.expm1(share * Math.log1p(top)) : share * top;
}

/** Compact count for axis labels: 950, 1.2k, 65k. */
export function fmtCount(v: number): string {
  const r = Math.round(v);
  if (r < 1000) return String(r);
  const k = r / 1000;
  return `${k < 10 ? k.toFixed(1).replace(/\.0$/, "") : Math.round(k)}k`;
}
