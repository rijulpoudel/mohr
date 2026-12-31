import { useId } from 'react'

// The first syllable of मोहर, drawn as a continuous headline and three stems.
// The small mark keeps the same eight petals as the full coin without its beading.
export function MohrMark({ size = 32 }: { size?: number }) {
  const petal = 'petal-' + useId().replace(/[^a-zA-Z0-9]/g, '')
  return (
    <svg
      className="mohr-mark"
      width={size}
      height={size}
      viewBox="-50 -50 100 100"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <path id={petal} d="M-15 -28Q0 -54 15 -28Q0 -36 -15 -28Z" />
      </defs>
      <circle r="46" fill="none" stroke="currentColor" strokeWidth="5" />
      {Array.from({ length: 8 }, (_, i) => (
        <use key={i} href={'#' + petal} transform={'rotate(' + 45 * i + ')'} />
      ))}
      <circle r="27" stroke="currentColor" strokeWidth="3" fill="none" />
      <path d="M-3 -20Q4 -23 8 -15L12 -10H18L21 -5H15V18L9 14V-5H4V18L-2 14V7H-8V11Q-18 3 -14 1V-5H-18L-21 -10H9L5 -14Q3 -16 -1 -15ZM-8 -5V2H-2V-5Z" fillRule="evenodd" />
    </svg>
  )
}
