// Resizable side columns for a page grid: | left | bar | middle | bar | right |.
// Widths live in CSS variables (--left-w, --right-w) and are kept in localStorage.

import { splitter } from "./splitter";

export interface PaneOptions {
  key: string; // localStorage key, one per page
  left?: number; // default width in px (no left column when missing)
  right?: number;
  min?: number; // smallest side column, px
  middle?: number; // smallest middle column, px
}

type Widths = { left: number; right: number };

/** Sets the widths on `grid` and returns the bars to put between its columns. */
export function sidePanes(grid: HTMLElement, o: PaneOptions): { left: HTMLElement | null; right: HTMLElement | null } {
  const defaults: Widths = { left: o.left ?? 0, right: o.right ?? 0 };
  let widths: Widths = { ...defaults };
  try {
    widths = { ...widths, ...(JSON.parse(localStorage.getItem(o.key) ?? "{}") as Partial<Widths>) };
  } catch {
    // defaults
  }
  const min = o.min ?? 180;
  const middle = o.middle ?? 320;

  const apply = () => {
    if (o.left !== undefined) grid.style.setProperty("--left-w", `${widths.left}px`);
    if (o.right !== undefined) grid.style.setProperty("--right-w", `${widths.right}px`);
  };
  const set = (side: keyof Widths, px: number) => {
    const other = side === "left" ? widths.right : widths.left;
    const room = grid.clientWidth - other - middle - 12; // 12: the two bars
    widths = { ...widths, [side]: Math.round(Math.max(min, Math.min(px, room))) };
    apply();
    try {
      localStorage.setItem(o.key, JSON.stringify(widths));
    } catch {
      // not kept; fine
    }
  };
  apply();

  const bar = (side: keyof Widths) => splitter({
    axis: "x",
    size: () => widths[side],
    resize: (px) => set(side, px),
    reset: () => set(side, defaults[side]),
    sign: () => (side === "left" ? 1 : -1),
  });
  return { left: o.left !== undefined ? bar("left") : null, right: o.right !== undefined ? bar("right") : null };
}
