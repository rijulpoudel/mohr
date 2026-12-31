import { afterEach, describe, expect, it, vi } from 'vitest'
import { reportingDate, reportingMonth, reportingTimeZone } from './reporting'

function useBrowserZone(timeZone: string) {
  const options = Intl.DateTimeFormat().resolvedOptions()
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
    ...options,
    timeZone,
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('reporting calendar', () => {
  it.each([
    ['America/Chicago', '2027-01-01T05:59:59Z', '2026-12-31'],
    ['America/Chicago', '2027-01-01T06:00:00Z', '2027-01-01'],
    ['America/Chicago', '2026-03-08T05:30:00Z', '2026-03-07'],
    ['America/Chicago', '2026-03-09T05:30:00Z', '2026-03-09'],
    ['Asia/Kathmandu', '2026-12-31T18:15:00Z', '2027-01-01'],
  ])('resolves %s at %s', (zone, instant, date) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(instant))
    useBrowserZone(zone)
    expect(reportingTimeZone()).toBe(zone)
    expect(reportingDate()).toBe(date)
    expect(reportingMonth()).toBe(date.slice(0, 7))
  })

  it.each(['', 'Unknown/Zone', '+02:00'])('falls back to UTC for %j', (zone) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-01-01T01:00:00Z'))
    useBrowserZone(zone)
    expect(reportingTimeZone()).toBe('UTC')
    expect(reportingDate()).toBe('2027-01-01')
  })
})
