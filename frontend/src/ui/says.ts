// What the boat says about a sample, as a badge: a coloured dot + the word (never colour alone).
// The same colours mark the samples on the Runs map: cyano red, algae green, clear blue,
// uncertain yellow. Display only: `says` comes from the boat (PROTOCOL.md section 9).

import { h } from "./dom";

const SAYS: Record<string, { word: string; icon: string }> = {
  cyano: { word: "CYANO", icon: "●" },
  algae: { word: "ALGAE", icon: "●" },
  clear: { word: "CLEAR", icon: "●" },
  uncertain: { word: "UNCERTAIN", icon: "●" },
  none: { word: "NO RESULT", icon: "·" }, // a run without an answer (srun only)
};

/** The CSS suffix for a state: says-<x> (text), dot-<x> (map dot). "none" is grey like unknown ones. */
export function saysClass(state: string): string {
  return SAYS[state] && state !== "none" ? state : "other";
}

export function saysWord(state: string): string {
  return SAYS[state]?.word ?? state.toUpperCase();
}

/** A small inline badge, e.g. in tables. */
export function saysBadge(state: string): HTMLElement {
  const s = SAYS[state] ?? { word: state.toUpperCase(), icon: "·" };
  return h("span", { class: `says says-${saysClass(state)}` }, h("i", {}, s.icon), s.word);
}
