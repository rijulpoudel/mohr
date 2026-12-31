// The API stores 12 digits, including two cents digits. Keep the draft
// untouched until submission so people can still type the decimal point.
export function normalizeTransactionAmount(input: string): string | null {
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(input)) return null
  const [whole, fraction = ''] = input.split('.')
  const dollars = whole.replace(/^0+(?=\d)/, '')
  const cents = fraction.padEnd(2, '0')
  if (dollars === '0' && cents === '00') return null
  return `${dollars}.${cents}`
}
