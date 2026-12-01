import { useLayoutEffect, useState } from "react";
import {
  measurePlayfieldPanelBox,
  PLAYFIELD_SELECTOR,
  PLAYFIELD_SHELL_SELECTOR,
  type PlayfieldPanelBox,
} from "./playfieldBounds";

/**
 * Live box for a modal panel locked to the DocumentView surface card
 * (with the same proportional inset as today's 90% viewport modal).
 */
export function usePlayfieldPanelBox(active: boolean): PlayfieldPanelBox | null {
  const [box, setBox] = useState<PlayfieldPanelBox | null>(null);

  useLayoutEffect(() => {
    if (!active) {
      setBox(null);
      return;
    }

    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        setBox(measurePlayfieldPanelBox());
      });
    };

    update();

    const ro =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    const shell = document.querySelector(PLAYFIELD_SHELL_SELECTOR);
    const card = document.querySelector(PLAYFIELD_SELECTOR);
    if (shell instanceof HTMLElement) ro?.observe(shell);
    if (card instanceof HTMLElement) ro?.observe(card);

    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);

    return () => {
      cancelAnimationFrame(frame);
      ro?.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [active]);

  return box;
}
