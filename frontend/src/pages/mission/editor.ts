// The plan being edited on the Mission page, with undo and a copy in the browser's storage
// (so a reload or a crash does not lose the work). Saving to a file is separate: "unsaved"
// means the plan differs from the last file saved or opened.

import { emptyPlan, type Plan } from "../../route/model";

export type Tool = "ends" | "route" | "fence";
export type EndTarget = "start" | "end";

const STORAGE_KEY = "boatcompanion.plan.v1";
const MAX_UNDO = 100;

interface Stored {
  plan: Plan;
  saved: string | null;
}

function isPlan(v: unknown): v is Plan {
  const p = v as Plan;
  return !!p && typeof p.name === "string" && Array.isArray(p.wp) && Array.isArray(p.fence) && typeof p.margin === "number";
}

type Listener = () => void;

export class Editor {
  plan: Plan;
  tool: Tool = "ends";
  endTarget: EndTarget = "start";
  private saved: string | null; // JSON of the plan as last saved / opened
  private undoStack: Plan[] = [];
  private listeners = new Set<Listener>();

  constructor(private storage: Storage | null = typeof localStorage === "undefined" ? null : localStorage) {
    const stored = this.read();
    this.plan = stored?.plan ?? emptyPlan();
    this.saved = stored?.saved ?? null;
    this.tool = !this.plan.start || !this.plan.end ? "ends" : "route";
    this.endTarget = this.plan.start ? "end" : "start";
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
    this.undoStack.push(this.plan);
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    this.plan = next;
    this.write();
    this.notify();
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  undo(): void {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.plan = prev;
    this.write();
    this.notify();
  }

  setTool(tool: Tool): void {
    this.tool = tool;
    this.notify();
  }

  setEndTarget(target: EndTarget): void {
    this.endTarget = target;
    this.notify();
  }

  /** A plan opened from a file, or a new one. Undo brings the previous plan back. */
  replace(plan: Plan, fromFile: boolean): void {
    this.undoStack.push(this.plan);
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    this.plan = plan;
    this.saved = fromFile ? JSON.stringify(plan) : null;
    this.tool = !plan.start || !plan.end ? "ends" : "route";
    this.endTarget = plan.start ? "end" : "start";
    this.write();
    this.notify();
  }

  markSaved(): void {
    this.saved = JSON.stringify(this.plan);
    this.write();
    this.notify();
  }

  /** True when the plan has points that are not in a saved file. */
  get unsaved(): boolean {
    const empty = !this.plan.start && !this.plan.end && !this.plan.wp.length && !this.plan.fence.length;
    if (this.saved === null) return !empty;
    return JSON.stringify(this.plan) !== this.saved;
  }

  private read(): Stored | null {
    try {
      const data = JSON.parse(this.storage?.getItem(STORAGE_KEY) ?? "null") as Stored | null;
      return data && isPlan(data.plan) ? data : null;
    } catch {
      return null; // a broken copy is ignored, never a crash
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
