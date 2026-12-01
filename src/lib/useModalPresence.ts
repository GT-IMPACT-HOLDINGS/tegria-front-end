import { useEffect, useState, type CSSProperties } from "react";

/** Fade duration for cockpit ↔ modal transitions. */
export const MODAL_FADE_MS = 2000;

/** Playfield content dims into the surface background before a modal opens. */
export const PLAYFIELD_DIM_MS = 2000;

/**
 * Keep a modal mounted through open/close so opacity can ease in and out.
 * Returns `mounted` (keep in DOM) and styles for the overlay root.
 */
export function useModalPresence(open: boolean, durationMs = MODAL_FADE_MS) {
  const [mounted, setMounted] = useState(open);
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    if (open) {
      setMounted(true);
      setEntered(false);
      const id = requestAnimationFrame(() => {
        requestAnimationFrame(() => setEntered(true));
      });
      return () => cancelAnimationFrame(id);
    }

    setEntered(false);
    const t = window.setTimeout(() => setMounted(false), durationMs);
    return () => clearTimeout(t);
  }, [open, durationMs]);

  const style: CSSProperties = {
    opacity: entered ? 1 : 0,
    transition: `opacity ${durationMs}ms ease`,
    pointerEvents: open ? "auto" : "none",
  };

  return { mounted, style };
}
