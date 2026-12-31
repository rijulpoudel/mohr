import { MohrMark } from './MohrMark'

export function MohrSeal({ className }: { className: string }) {
  return (
    <div className={className} aria-hidden="true">
      <svg viewBox="-120 -120 240 240" fill="none" focusable="false">
        <g stroke="currentColor" strokeWidth="0.7">
          {Array.from({ length: 36 }, (_, i) => (
            <ellipse key={i} rx="60" ry="110" transform={`rotate(${i * 5})`} />
          ))}
          <circle r="115" />
        </g>
      </svg>
      <MohrMark size={92} />
    </div>
  )
}
