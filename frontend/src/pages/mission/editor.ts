// The plan being edited: undo / redo, the active tool, the selected point.
// A copy lives in localStorage so a reload does not lose work. "unsaved" = differs from
// the last file saved or opened.

import type { Step } from "../../route/checks";
import { deletePoint, emptyPlan, pointAt, sameRef, type Plan, type PointRef } from "../../route/model";

/** What a click on the map does. null = nothing (pan / select only). */
export type Tool = "start" | "end" | "route" | "area" | "fence";

export const TOOL_STEP: Record<Tool, Step> = { start: "ends", end: "ends", route: "route", area: "route", fence: "fence" };

const STORAGE_KEY = "boatcompanion.plan.v1";
const MAX_UNDO = 100;

interface Stored {
  plan: Plan;
  saved: string | null;
}

/** A stored plan, filled up to the current shape; null if unusable. */
function readPlan(v: unknown): Plan | null {
  const p = v as Plan;
  if (!p || typeof p.name !== "string" || !Array.isArray(p.wp) || !Array.isArray(p.fence) || typeof p.margin !== "number") return null;
  return { ...p, area: Array.isArray(p.area) ? p.area : [] };
}

type Listener = () => void;

export class Editor {
  plan: Plan;
  tool: Tool | null = null;
  selected: PointRef | null = null;
  private saved: string | null; // JSON of the plan as last saved / opened
  private undoStack: Plan[] = [];
  private redoStack: Plan[] = [];
  private listeners = new Set<Listener>();

  constructor(private storage: Storage | null = typeof localStorage === "undefined" ? null : localStorage) {
    const stored = this.read();
    this.plan = stored?.plan ?? emptyPlan();
    this.saved = stored?.saved ?? null;
  }

  onChange(listener: Listener): void {
    this.listeners.add(listener);
  }

  private notify(): void {
    for (const l of this.listeners) l();
  }

  /** Replace the plan (one undo step). */
  change(next: Plan): void {
    if (next === this.plan) return;
    this.push(this.undoStack, this.plan);
    this.redoStack = [];
    this.set(next);
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): void {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.push(this.redoStack, this.plan);
    this.set(prev);
  }

  redo(): void {
    const next = this.redoStack.pop();
    if (!next) return;
    this.push(this.undoStack, this.plan);
    this.set(next);
  }

  setTool(tool: Tool | null): void {
    if (tool === this.tool) return;
    this.tool = tool;
    this.notify();
  }

  select(ref: PointRef | null): void {
    if (ref === this.selected) return;
    this.selected = ref && pointAt(this.plan, ref) ? ref : null;
    this.notify();
  }

  /** Delete a point; the selection follows its point (or goes if it was this one). */
  remove(ref: PointRef): void {
    const sel = this.selected;
    if (sameRef(sel, ref)) this.selected = null;
    else if (sel && "i" in sel && "i" in ref && sel.kind === ref.kind && sel.i > ref.i) this.selected = { ...sel, i: sel.i - 1 };
    this.change(deletePoint(this.plan, ref));
  }

  /** A plan opened from a file, or a new one. Undo brings the previous one back. */
  replace(plan: Plan, fromFile: boolean): void {
    this.saved = fromFile ? JSON.stringify(plan) : null;
    this.tool = null;
    this.change(plan);
  }

  markSaved(): void {
    this.saved = JSON.stringify(this.plan);
    this.write();
    this.notify();
  }

  /** True when the plan has points that are not in a saved file. */
  get unsaved(): boolean {
    const p = this.plan;
    const empty = !p.start && !p.end && !p.wp.length && !p.fence.length && !p.area.length;
    if (this.saved === null) return !empty;
    return JSON.stringify(p) !== this.saved;
  }

  private push(stack: Plan[], plan: Plan): void {
    stack.push(plan);
    if (stack.length > MAX_UNDO) stack.shift();
  }

  private set(plan: Plan): void {
    this.plan = plan;
    if (this.selected && !pointAt(plan, this.selected)) this.selected = null;
    this.write();
    this.notify();
  }

  private read(): Stored | null {
    try {
      const data = JSON.parse(this.storage?.getItem(STORAGE_KEY) ?? "null") as Stored | null;
      const plan = readPlan(data?.plan);
      return data && plan ? { plan, saved: data.saved } : null;
    } catch {
      return null; // a broken copy is ignored
    }
  }

  private write(): void {
    try {
      this.storage?.setItem(STORAGE_KEY, JSON.stringify({ plan: this.plan, saved: this.saved } satisfies Stored));
    } catch {
      // storage full or blocked: the plan still lives in memory
    }
  }
}
