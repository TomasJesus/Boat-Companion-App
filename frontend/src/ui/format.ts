// Number formatting for the screen. Display only: no rounding ever goes back into data.

export function fmtDistance(m: number): string {
  if (!Number.isFinite(m)) return "--";
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`;
}

export function fmtCoord(v: number): string {
  return Number.isFinite(v) ? v.toFixed(6) : "--";
}

/** 0..359 with leading zeros, like a compass: "007". */
export function fmtHeading(deg: number): string {
  if (!Number.isFinite(deg)) return "---";
  const d = ((Math.round(deg) % 360) + 360) % 360;
  return String(d).padStart(3, "0");
}

/** "mm:ss", or "h:mm:ss" from one hour. */
export function fmtDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mmss = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return h ? `${h}:${mmss}` : mmss;
}

export function fmtClock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour12: false });
}
