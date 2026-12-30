import type { DoeMark } from "../../lib/packSession";

interface EvidenceMarkIconProps {
  mark: DoeMark;
  stale?: boolean;
  size?: number;
  className?: string;
}

/** Compact DoE glyph: blank / empty rect / check / reject. Grey when stale or none. */
export function EvidenceMarkIcon({
  mark,
  stale = false,
  size = 16,
  className,
}: EvidenceMarkIconProps) {
  const muted = stale || mark === "none";
  const color = muted ? "var(--color-text-muted)" : "var(--color-text-primary)";
  const opacity = muted ? 0.55 : 1;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      className={className}
      style={{ color, opacity }}
      aria-hidden
    >
      {mark === "none" ? null : (
        <>
          <rect
            x="3.25"
            y="3.25"
            width="9.5"
            height="9.5"
            rx="1.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          {mark === "approved" ? (
            <path
              d="M5 8.2l2 2 4-4.2"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : null}
          {mark === "rejected" ? (
            <path
              d="M5.4 5.4l5.2 5.2M10.6 5.4l-5.2 5.2"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          ) : null}
        </>
      )}
    </svg>
  );
}
