/**
 * Exact unchanged Silverdesk blue faceted diamond SVG mark (Section 02).
 */
export function DiamondMark({ size = 44, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 44 44"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <g fillRule="evenodd">
        <path d="M1 15.4 10.3 4h10L11 15.4z" fill="#3b7aff" />
        <path d="M14 15.4 22.5 4h10L24 15.4z" fill="#669aff" />
        <path d="M27 15.4 34.2 5.7 43 15.4z" fill="#235aff" />
        <path d="M1 17.6h10.2L20.8 40z" fill="#2256ec" />
        <path d="M13.8 17.6H30L22 39z" fill="#1652f2" />
        <path d="M32.7 17.6H43L23 40z" fill="#4b87ff" />
      </g>
    </svg>
  );
}
