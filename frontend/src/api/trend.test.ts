import { describe, expect, it } from 'vitest'
import { deferred, installFetchMock, jsonResponse, requestLog } from '../test/testUtils'
import { fetchTrend } from './trend'
import { ApiError } from './types'

function zeroMonth(month: string) {
  return { month, income: '0.00', expenses: '0.00', transaction_count: 0 }
}

const months = [
  ...['2025-09', '2025-10', '2025-11', '2025-12', '2026-01'].map(zeroMonth),
  { month: '2026-02', income: '10000000000.01', expenses: '-12.00', transaction_count: 4 },
]

describe('fetchTrend', () => {
  it('requests one private report and preserves exact amounts and refunds', async () => {
    const mock = installFetchMock(() => jsonResponse({ months }))
    expect(await fetchTrend('2026-02')).toEqual(months)
    expect(requestLog(mock)).toEqual(['GET /api/dashboard/trend/?month=2026-02'])
    expect(mock.mock.calls[0][1]?.credentials).toBe('include')
  })

  it('allows a shorter range only before the first six supported months', async () => {
    const earliest = [zeroMonth('0001-01'), zeroMonth('0001-02')]
    installFetchMock(() => jsonResponse({ months: earliest }))
    expect(await fetchTrend('0001-02')).toEqual(earliest)
  })

  it.each(['0000-01', '2026-00', '2026-13', '2026-01&user=2', ''])(
    'rejects invalid month %s before fetching',
    async (month) => {
      const mock = installFetchMock(() => jsonResponse({ months }))
      await expect(fetchTrend(month)).rejects.toThrow('Invalid month.')
      expect(mock).not.toHaveBeenCalled()
    },
  )

  it.each([
    null,
    months,
    { months, user: 10 },
    { months: months.slice(1) },
    { months: [...months].reverse() },
    { months: [...months.slice(0, 5), zeroMonth('2026-01')] },
    { months: [...months.slice(0, 5), zeroMonth('2026-03')] },
  ])('rejects missing, duplicate or mismatched months %#', async (payload) => {
    installFetchMock(() => jsonResponse(payload))
    await expect(fetchTrend('2026-02')).rejects.toThrow('Unexpected server response.')
  })

  it.each([
    { extra: 10 },
    { income: '-1.00' },
    { income: '1.1' },
    { expenses: 10 },
    { expenses: '1.000' },
    { transaction_count: -1 },
    { transaction_count: 1.5 },
    { transaction_count: Number.MAX_SAFE_INTEGER + 1 },
  ])('rejects malformed amounts, counts and fields %#', async (override) => {
    const rows = [{ ...months[0], ...override }, ...months.slice(1)]
    installFetchMock(() => jsonResponse({ months: rows }))
    await expect(fetchTrend('2026-02')).rejects.toThrow('Unexpected server response.')
  })

  it('forwards cancellation when the selected month changes', async () => {
    const pending = deferred<Response>()
    const mock = installFetchMock(() => pending.promise)
    const controller = new AbortController()
    const result = fetchTrend('2026-02', controller.signal)
    controller.abort()
    await expect(result).rejects.toBeInstanceOf(ApiError)
    expect(mock.mock.calls[0][1]?.signal?.aborted).toBe(true)
    pending.resolve(jsonResponse({ months }))
  })

  it('preserves an authentication error', async () => {
    installFetchMock(() => jsonResponse({ detail: 'Sign in.' }, 401))
    await expect(fetchTrend('2026-02')).rejects.toMatchObject({ status: 401 })
  })
})
