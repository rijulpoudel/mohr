// Django counts Unicode code points. JavaScript string.length and input
// maxLength count UTF-16 code units and can split a final emoji.
export function isValidAccountOrCategoryName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    Array.from(value).length <= 100
  )
}
