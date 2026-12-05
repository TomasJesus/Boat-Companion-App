// The right-click menu (one at a time). Closes on Escape, a click elsewhere or a choice.

import type { LatLon } from "../api/protocol";
import { parseCoords } from "../route/coords";
import { h } from "./dom";

export interface MenuItem {
  label: string;
  key?: string; // shortcut shown on the right
  disabled?: boolean;
  run: () => void;
}

let box: HTMLElement | null = null;

function onPointerDown(e: PointerEvent): void {
  if (box && !box.contains(e.target as Node)) closeMenu();
}

function onKey(e: KeyboardEvent): void {
  if (e.key === "Escape" && box) {
    e.stopPropagation(); // Escape closes the menu only, not the active tool too
    closeMenu();
  }
}

export function closeMenu(): void {
  if (!box) return;
  box.remove();
  box = null;
  document.removeEventListener("pointerdown", onPointerDown, true);
  document.removeEventListener("keydown", onKey, true);
  window.removeEventListener("blur", closeMenu);
}

function open(x: number, y: number, title: string, content: HTMLElement[]): HTMLElement {
  closeMenu();
  box = h("div", { class: "ctx-menu", role: "menu" }, h("div", { class: "ctx-title" }, title), ...content);
  box.addEventListener("contextmenu", (e) => e.preventDefault());
  document.body.append(box);
  box.style.left = `${Math.max(4, Math.min(x, window.innerWidth - box.offsetWidth - 4))}px`;
  box.style.top = `${Math.max(4, Math.min(y, window.innerHeight - box.offsetHeight - 4))}px`;
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", closeMenu);
  return box;
}

/** Items; null draws a separator. */
export function openMenu(x: number, y: number, title: string, items: (MenuItem | null)[]): void {
  const rows = items.map((item) => {
    if (!item) return h("hr");
    const b = h("button", { type: "button", role: "menuitem" }, h("span", {}, item.label), h("span", { class: "key" }, item.key ?? ""));
    b.disabled = !!item.disabled;
    b.addEventListener("click", () => {
      closeMenu();
      item.run();
    });
    return b;
  });
  open(x, y, title, rows);
  (box?.querySelector("button:not(:disabled)") as HTMLButtonElement | null)?.focus();
}

export function fmtLatLon(p: LatLon): string {
  return `${p[0].toFixed(6)}, ${p[1].toFixed(6)}`;
}

/** A small form in the menu: type or paste "lat, lon", Enter applies. */
export function openPositionForm(x: number, y: number, title: string, value: LatLon, apply: (p: LatLon) => void): void {
  const input = h("input", { class: "input mono", value: fmtLatLon(value), "aria-label": "Latitude, longitude", spellcheck: "false" });
  const note = h("div", { class: "note" }, "lat, lon (decimal or ° ' \")");
  const ok = () => {
    const p = parseCoords(input.value);
    if (!p) {
      input.classList.add("invalid");
      note.textContent = "Not a position, e.g. 54.911000, 9.785000";
      note.className = "note warn";
      return;
    }
    closeMenu();
    apply(p);
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") ok();
  });
  open(x, y, title, [
    h("div", { class: "ctx-form" }, input, note,
      h("div", { class: "row" }, h("span", { class: "spacer" }),
        h("button", { class: "btn small", type: "button", onclick: () => closeMenu() }, "Cancel"),
        h("button", { class: "btn small", type: "button", onclick: ok }, "Apply"))),
  ]);
  input.focus();
  input.select();
}
