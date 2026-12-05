// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { h, setEnabled } from "./dom";
import { help, shownTip } from "./help";

describe("dom helpers", () => {
  it("builds elements with attributes, listeners and children", () => {
    let clicked = 0;
    const b = h("button", { class: "btn", disabled: false, onclick: () => clicked++ }, "ARM", 2, null);
    b.click();
    expect(b.outerHTML).toBe('<button class="btn">ARM2</button>');
    expect(clicked).toBe(1);
  });

  it("puts the reason for a disabled button in its tooltip", () => {
    const b = h("button");
    setEnabled(b, false, "arm the boat first");
    expect(b.disabled).toBe(true);
    expect(b.title).toBe("arm the boat first");
    setEnabled(b, true, "ignored");
    expect(b.title).toBe("");
  });
});

describe("help button", () => {
  it("pins its tip open on click and closes on a click elsewhere", () => {
    const el = help("Explains things");
    document.body.append(el);
    expect(shownTip()).toBeNull();
    el.click();
    expect(el.classList.contains("open")).toBe(true);
    expect(shownTip()).toBe("Explains things");
    el.dispatchEvent(new MouseEvent("mouseleave"));
    expect(shownTip()).toBe("Explains things"); // pinned
    document.body.click();
    expect(el.classList.contains("open")).toBe(false);
    expect(shownTip()).toBeNull();
  });
});
