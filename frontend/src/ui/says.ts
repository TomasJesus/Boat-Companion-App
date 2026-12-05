// What the boat says about a sample, as a badge: shape + word + colour (never colour alone).
// Display only: the state comes from the boat's "detect" message.

import { h } from "./dom";

const SAYS: Record<string, { word: string; icon: string }> = {
  cyano: { word: "CYANO", icon: "▲" },
  algae: { word: "ALGAE", icon: "●" },
  clear: { word: "CLEAR", icon: "◆" },
  uncertain: { word: "UNCERTAIN", icon: "?" },
  confirm: { word: "CHECKING", icon: "…" },
};

export function saysWord(state: string): string {
  return SAYS[state]?.word ?? state.toUpperCase();
}

/** A small inline badge, e.g. in tables. */
export function saysBadge(state: string): HTMLElement {
  const s = SAYS[state] ?? { word: state.toUpperCase(), icon: "·" };
  return h("span", { class: `says says-${SAYS[state] ? state : "other"}` }, h("i", {}, s.icon), s.word);
}
