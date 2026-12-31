import plate from '../assets/mohar.svg'

// A single ink color keeps the engraving readable on paper and on dark panels.
export function MohrSeal({ className }: { className: string }) {
  return (
    <div className={className} aria-hidden="true">
      <svg viewBox="0 0 512 512" focusable="false">
        <rect
          width="512" height="512" fill="currentColor"
          style={{ mask: `url("${plate}") center / contain no-repeat` }}
        />
      </svg>
    </div>
  )
}
