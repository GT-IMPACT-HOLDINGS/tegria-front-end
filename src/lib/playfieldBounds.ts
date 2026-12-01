/** DocumentView surface card — both modals lock to this rectangle. */
export const PLAYFIELD_SELECTOR = "[data-tegria-playfield]";
/** Stable center column; ResizeObserver target when the card remounts. */
export const PLAYFIELD_SHELL_SELECTOR = "[data-tegria-playfield-shell]";

export type PlayfieldPanelBox = {
  top: number;
  left: number;
  width: number;
  height: number;
};

/** Match today's ~90% box: 5% inset on each side of the playfield card. */
export function insetPlayfieldBox(
  rect: DOMRectReadOnly,
  fraction = 0.05
): PlayfieldPanelBox {
  const ix = rect.width * fraction;
  const iy = rect.height * fraction;
  return {
    top: rect.top + iy,
    left: rect.left + ix,
    width: Math.max(0, rect.width - ix * 2),
    height: Math.max(0, rect.height - iy * 2),
  };
}

export function measurePlayfieldPanelBox(): PlayfieldPanelBox | null {
  const el = document.querySelector(PLAYFIELD_SELECTOR);
  if (!(el instanceof HTMLElement)) return null;
  return insetPlayfieldBox(el.getBoundingClientRect());
}
