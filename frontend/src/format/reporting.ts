// Resolve per request or screen entry. A change of device zone must not leave
// a previous zone cached in the browser across sessions.
export function reportingTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    // Some browsers provide a numeric offset. It cannot describe DST.
    if (!zone || zone.length > 128 || !/^[A-Za-z]/.test(zone)) return 'UTC'
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return zone
  } catch {
    return 'UTC'
  }
}

export function reportingDate(zone = reportingTimeZone()): string {
  const now = new Date()
  if (zone === 'UTC') return now.toISOString().slice(0, 10)
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const part = (type: string) => parts.find((item) => item.type === type)?.value
  return `${part('year')}-${part('month')}-${part('day')}`
}

export function reportingMonth(zone = reportingTimeZone()): string {
  return reportingDate(zone).slice(0, 7)
}
