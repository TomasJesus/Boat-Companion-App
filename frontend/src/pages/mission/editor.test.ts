import { describe, expect, it } from "vitest";
import { goodPlan, S } from "../../test/fixtures";
import { edit, emptyPlan } from "../../route/model";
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
    expect(b.tool).toBe("ends"); // end still missing
    expect(b.endTarget).toBe("end");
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
