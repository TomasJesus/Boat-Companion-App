import { describe, expect, it } from "vitest";
import { goodPlan, S } from "../../test/fixtures";
import { deletePoint, edit, emptyPlan } from "../../route/model";
import { Editor } from "./editor";

/** In-memory stand-in for localStorage. */
function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, v),
  };
}

describe("plan editor", () => {
  it("keeps the plan in the browser's storage", () => {
    const storage = memoryStorage();
    const a = new Editor(storage);
    a.change(edit.setStart(a.plan, S));
    const b = new Editor(storage);
    expect(b.plan.start).toEqual(S);
    expect(b.tool).toBeNull(); // a click on the map does nothing until a tool is chosen
  });

  it("reads a stored plan from before the survey area existed", () => {
    const storage = memoryStorage();
    const { area: _, ...old } = { ...emptyPlan(), start: S };
    storage.setItem("boatcompanion.plan.v1", JSON.stringify({ plan: old, saved: null }));
    expect(new Editor(storage).plan.area).toEqual([]);
  });

  it("ignores a broken stored copy", () => {
    const storage = memoryStorage();
    storage.setItem("boatcompanion.plan.v1", "{broken");
    expect(new Editor(storage).plan).toEqual(emptyPlan());
  });

  it("undoes edits, also opening another plan", () => {
    const e = new Editor(memoryStorage());
    e.change(edit.setStart(e.plan, S));
    e.replace(goodPlan(), true);
    e.undo();
    expect(e.plan.start).toEqual(S);
    e.undo();
    expect(e.plan.start).toBeNull();
    expect(e.canUndo).toBe(false);
  });

  it("redoes what was undone until the next edit", () => {
    const e = new Editor(null);
    e.change(edit.setStart(e.plan, S));
    e.undo();
    expect(e.canRedo).toBe(true);
    e.redo();
    expect(e.plan.start).toEqual(S);
    e.undo();
    e.change(edit.addWaypoint(e.plan, S));
    expect(e.canRedo).toBe(false);
  });

  it("drops the selection when the selected point is gone", () => {
    const e = new Editor(null);
    e.change(goodPlan());
    e.select({ kind: "wp", i: 1 });
    expect(e.selected).toEqual({ kind: "wp", i: 1 });
    e.change(deletePoint(e.plan, { kind: "wp", i: 1 }));
    expect(e.selected).toBeNull();
    e.select({ kind: "wp", i: 0 });
    e.remove({ kind: "wp", i: 0 });
    expect(e.selected).toBeNull();
    e.select({ kind: "wp", i: 7 }); // no such point
    expect(e.selected).toBeNull();
  });

  it("knows unsaved work", () => {
    const e = new Editor(memoryStorage());
    expect(e.unsaved).toBe(false); // empty
    e.change(edit.setStart(e.plan, S));
    expect(e.unsaved).toBe(true);
    e.markSaved();
    expect(e.unsaved).toBe(false);
    e.replace(goodPlan(), true);
    expect(e.unsaved).toBe(false);
    e.change({ ...e.plan, name: "Other" });
    expect(e.unsaved).toBe(true);
  });

  it("tells listeners about changes", () => {
    const e = new Editor(null);
    let calls = 0;
    e.onChange(() => calls++);
    e.change(edit.setStart(e.plan, S));
    e.setTool("fence");
    e.change(e.plan); // same plan: nothing
    expect(calls).toBe(2);
  });
});

describe("removing points", () => {
  it("keeps the same point selected when one before it goes", () => {
    const e = new Editor(null);
    e.change(goodPlan());
    const second = e.plan.wp[1];
    e.select({ kind: "wp", i: 1 });
    e.remove({ kind: "wp", i: 0 });
    expect(e.selected).toEqual({ kind: "wp", i: 0 });
    expect(e.plan.wp[0]).toEqual(second);
  });
});
