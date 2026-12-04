// What every page offers the shell. Pages are built once and kept; switching pages only
// hides them, so the map, its zoom and the plan being edited survive a page change.

export interface Page {
  el: HTMLElement;
  show(): void;
  hide(): void;
  /** Called every 0.5 s: ages and timers change even when no message arrives. */
  tick(now: number): void;
}
