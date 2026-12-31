const marks = [
  [/grocer|market|superstore/i, 'positive', 'M3 10h18l-2 10H5L3 10ZM7 10l3-6m7 6-3-6m-5 10 .5 2.5M15 14l-.5 2.5'],
  [/coffee|café|cafe/i, 'copper', 'M4 8h12v6a6 6 0 0 1-12 0V8Zm12 1h2a3 3 0 0 1 0 6h-2M8 3v1m4-1v1'],
  [/food|dining|restaurant|lunch|meals?|takeout/i, 'accent', 'M4 3v5a3 3 0 0 0 6 0V3M7 3v18m12 0V3c-3 1-4 5-4 10h4'],
  [/rent\b|mortgage|housing|home\b|property/i, 'info', 'm2 11 10-8 10 8M5 9v11h5v-6h4v6h5V9'],
  [/fuel|gas\b|transit|transport|auto|\bcar\b|rides?|parking/i, 'info', 'm4 10 2-5h12l2 5m-16 0h16l1 2v6H3v-6l1-2ZM5 18v2m14-2v2M6 14h2m8 0h2'],
  [/utilit|electric|energ|bills?/i, 'copper', 'M13 2 4 14h7l-1 8 10-13h-8l1-7Z'],
  [/medical|health|dent|pharm|insurance/i, 'positive', 'M9 4h6v5h5v6h-5v5H9v-5H4V9h5Z'],
  [/shopping|clothes|clothing|personal/i, 'accent', 'M5 8h14l1 13H4L5 8ZM9 10V6a3 3 0 0 1 6 0v4'],
  [/entertain|stream|subscription|movies?|music/i, 'info', 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM10 8l6 4-6 4Z'],
  [/education|books?|tuition|school/i, 'info', 'M3 5q5-2 9 1 4-3 9-1v14q-5-2-9 1-4-3-9-1ZM12 6v14'],
  [/travel|flights?|vacation/i, 'positive', 'M4 7h16v13H4ZM9 7V4h6v3M8 7v13m8-13v13'],
  [/gifts?|donat|giving/i, 'accent', 'M3 9h18v4H3Zm2 4v7h14v-7M12 9v11m0-11c-9 0-6-10 0-1 6-9 9 1 0 1Z'],
] as const

function symbol(name: string, kind: CategoryMarkProps['kind']) {
  if (kind === 'transfer') return ['info', 'M3 7h17l-4-4m5 14H4l4 4']
  if (kind === 'refund') return ['positive', 'm9 5-5 5 5 5M4 10h10a5 5 0 0 1 0 10h-3']
  if (kind === 'income') return ['positive', 'M3 7h18v13H3ZM8 7V4h8v3M3 11q9 4 18 0m-9 1v3']
  for (const [pattern, tone, path] of marks) {
    if (pattern.test(name)) return [tone, path]
  }
  return ['muted', 'M4 4h8l9 9-8 8-9-9ZM9 9h.01']
}

interface CategoryMarkProps {
  name: string
  kind?: 'income' | 'expense' | 'transfer' | 'refund'
  size?: number
}

export function CategoryMark({ name, kind = 'expense', size = 36 }: CategoryMarkProps) {
  const [tone, path] = symbol(name, kind)
  return (
    <span
      aria-hidden="true"
      style={{
        width: size, height: size, flexShrink: 0, borderRadius: '32%',
        display: 'inline-grid', placeItems: 'center',
        color: `var(--color-${tone})`,
        backgroundColor: 'color-mix(in srgb, currentColor 10%, var(--color-surface))',
      }}
    >
      <svg width="54%" height="54%" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round">
        <path d={path} />
      </svg>
    </span>
  )
}
