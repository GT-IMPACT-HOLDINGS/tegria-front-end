/**
 * Stable owner → color mapping and session selection for gallery title highlight.
 */

import type { StoreGarden } from "./osngStoreClient";

export type Rgb = { r: number; g: number; b: number };

/** Distinct non-empty owners in the garden, sorted A–Z. */
export function ownersFromGarden(garden: StoreGarden | null | undefined): string[] {
  if (!garden) return [];
  const set = new Set<string>();
  for (const n of garden.nodes || []) {
    const o = typeof n.owner === "string" ? n.owner.trim() : "";
    if (o) set.add(o);
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

function hashOwner(owner: string): number {
  let h = 2166136261;
  for (let i = 0; i < owner.length; i++) {
    h ^= owner.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** HSL → RGB (h in [0,360), s/l in [0,1]). */
function hslToRgb(h: number, s: number, l: number): Rgb {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = ((h % 360) + 360) % 360 / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hp < 1) {
    r = c;
    g = x;
  } else if (hp < 2) {
    r = x;
    g = c;
  } else if (hp < 3) {
    g = c;
    b = x;
  } else if (hp < 4) {
    g = x;
    b = c;
  } else if (hp < 5) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  const m = l - c / 2;
  return {
    r: Math.round((r + m) * 255),
    g: Math.round((g + m) * 255),
    b: Math.round((b + m) * 255),
  };
}

/** Same owner name → same color for the session / across remounts. */
export function colorForOwner(owner: string): Rgb {
  const h = hashOwner(owner) % 360;
  // Readable on dark gallery background.
  return hslToRgb(h, 0.62, 0.62);
}

export function rgbCss(rgb: Rgb, alpha = 1): string {
  if (alpha >= 1) return `rgb(${rgb.r},${rgb.g},${rgb.b})`;
  return `rgba(${rgb.r},${rgb.g},${rgb.b},${alpha})`;
}

/** Survives gallery modal unmount while Tegria stays open. */
const sessionSelectedOwners = new Set<string>();

export function getSessionSelectedOwners(): string[] {
  return [...sessionSelectedOwners].sort((a, b) => a.localeCompare(b));
}

export function setSessionSelectedOwners(owners: Iterable<string>): void {
  sessionSelectedOwners.clear();
  for (const o of owners) {
    const t = String(o || "").trim();
    if (t) sessionSelectedOwners.add(t);
  }
}

export function toggleSessionSelectedOwner(owner: string): string[] {
  const t = String(owner || "").trim();
  if (!t) return getSessionSelectedOwners();
  if (sessionSelectedOwners.has(t)) sessionSelectedOwners.delete(t);
  else sessionSelectedOwners.add(t);
  return getSessionSelectedOwners();
}
