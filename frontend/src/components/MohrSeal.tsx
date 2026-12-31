import plate from '../assets/mohar.svg'

// Use the engraving directly. WebKit can ignore a mask on an SVG rectangle.
export function MohrSeal({ className }: { className: string }) {
  return <img className={className} src={plate} width={512} height={512} alt="" aria-hidden="true" />
}
