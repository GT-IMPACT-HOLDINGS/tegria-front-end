interface IconProps {
  size?: number;
  className?: string;
}

export function PlayIcon({ size = 24, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="M8 5.5v13l11-6.5L8 5.5Z" fill="currentColor" stroke="none" />
    </svg>
  );
}
