import { describe, expect, it } from 'vitest'
import { datesThrough, dueDate } from './calendar'
import { detectRecurring, isSpecificMerchant, type Charge } from './detection'
import type { Bill } from './types'

const monthEnds = ['2026-11-30', '2026-12-31', '2027-01-31']

function history(dates: string[] = monthEnds, name = 'Canopy Music'): Charge[] {
  return dates.map((date, index) => ({
    id: index + 1, account: 1, date, name, amount: '12.99', review: null,
  }))
}

describe('recurring charges', () => {
  it('distinguishes merchant descriptions from generic memos for payment matching', () => {
    expect(isSpecificMerchant('POS PURCHASE Ridge Mobile #4321')).toBe(true)
    expect(isSpecificMerchant('DEBIT CARD PURCHASE Groceries')).toBe(false)
    expect(isSpecificMerchant('Card Payment')).toBe(false)
    expect(isSpecificMerchant('12345')).toBe(false)
  })

  it('uses posted evidence in order and keeps a clipped month anchored to the 31st', () => {
    const rows = history().reverse()
    rows[1].name = '  CANOPY   music '
    rows[2].name = 'POS PURCHASE Canopy-Music #0891'
    const [suggestion] = detectRecurring(rows, [], '2027-02-02')
    expect(suggestion).toMatchObject({
      input: {
        name: 'Canopy Music', amount: '12.99', account: 1, kind: 'subscription',
        frequency: 'monthly', paused: false,
      },
      charges: [...rows].reverse(), dismissed: false, sourceId: 1,
    })
    expect(datesThrough(suggestion.input, '2027-04-30')).toEqual([
      '2027-02-28', '2027-03-31', '2027-04-30',
    ])
    expect(rows[0].id).toBe(3)
  })

  it('recognizes the last day of each month even when the evidence begins in February', () => {
    const ends = Array.from({ length: 18 }, (_, index) =>
      new Date(Date.UTC(2027, index + 9, 0)).toISOString().slice(0, 10))
    for (let i = 6; i < ends.length; i++) {
      const [match] = detectRecurring(history(ends.slice(i - 6, i)), [], ends[i])
      expect(match.charges).toHaveLength(6)
      expect(dueDate(match.input)).toBe(ends[i])
    }
  })

  it.each([
    ['weekly', ['2027-03-07', '2027-03-14', '2027-03-21'], '2027-03-28'],
    ['biweekly', ['2027-03-05', '2027-03-19', '2027-04-02'], '2027-04-16'],
    ['monthly', ['2027-01-15', '2027-02-17', '2027-03-15'], '2027-04-15'],
    ['quarterly', ['2027-08-31', '2027-11-30', '2028-02-29'], '2028-05-31'],
    ['yearly', ['2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28'], '2032-02-29'],
  ] as const)('fits %s payments to a calendar schedule', (frequency, dates, next) => {
    const [match] = detectRecurring(history([...dates], 'Home insurance'), [], next)
    expect(match.input).toMatchObject({ frequency, kind: 'bill' })
    expect(dueDate(match.input)).toBe(next)
  })

  it('uses the latest charge as an estimate within a 10% spread, calculated in cents', () => {
    const rows = history()
    rows[0].amount = '12.00'
    rows[2].amount = '13.20'
    expect(detectRecurring(rows, [], '2027-02-05')[0].input.amount).toBe('13.20')
    rows[2].amount = '13.21'
    expect(detectRecurring(rows, [], '2027-02-05')).toEqual([])
  })

  it('allows two posting days of grace without inventing an extra cycle', () => {
    const [match] = detectRecurring(history(), [], '2027-03-02')
    expect(dueDate(match.input)).toBe('2027-02-28')
    expect(detectRecurring(history(), [], '2027-03-03')).toEqual([])
  })

  it.each([
    ['too few charges', monthEnds.slice(1)],
    ['same-day copies', ['2026-12-31', '2026-12-31', '2027-01-31']],
    ['an intervening purchase', [...monthEnds, '2027-01-14']],
    ['a missed payment', ['2026-10-31', '2026-11-30', '2027-01-31']],
    ['drifting dates', ['2026-11-12', '2026-12-16', '2027-01-20']],
  ] as const)('ignores %s', (_, dates) => {
    expect(detectRecurring(history([...dates]), [], '2027-02-01')).toEqual([])
  })

  it('omits a schedule with no representable next date', () => {
    const rows = history(['9999-10-01', '9999-11-01', '9999-12-01'])
    expect(detectRecurring(rows, [], '9999-12-01')).toEqual([])
  })

  it.each(['', '  ', '#01234', 'ATM Withdrawal', 'Cash', 'Groceries', 'Debit Card Purchase', 'Payment'])(
    'skips an unidentified merchant or generic memo "%s"', name => {
      expect(detectRecurring(history(monthEnds, name), [], '2027-02-01')).toEqual([])
    },
  )

  it('never infers a pattern across accounts, merchants or future dates', () => {
    const rows = history()
    rows[0].account = 2
    expect(detectRecurring(rows, [], '2027-02-01')).toEqual([])
    rows[0].account = 1
    rows[0].name = 'Canopy Music 2'
    expect(detectRecurring(rows, [], '2027-02-01')).toEqual([])
    expect(detectRecurring(history(), [], '2027-01-30')).toEqual([])
  })

  it('suppresses a matching bill even if paused, without hiding another account', () => {
    const rows = history()
    rows[0].name = 'Canopy Music*03417'
    const other = rows.map(row => ({ ...row, account: 2, id: row.id + 3 }))
    const bill: Bill = {
      id: 1, account: 1, name: 'canopy-music', amount: '11.99', kind: 'bill', frequency: 'monthly',
      start_date: '2027-02-18', next_index: 0, paused: true,
    }
    const matches = detectRecurring([...rows, ...other], [bill], '2027-02-01')
    expect(matches).toHaveLength(1)
    expect(matches[0].input.account).toBe(2)
  })

  it('keeps the same review key when a later bank sync imports earlier charges', () => {
    const rows = history()
    const [before] = detectRecurring(rows, [], '2027-02-01')
    rows.push({ ...rows[0], id: 4, date: '2026-10-31' })
    const [after] = detectRecurring(rows, [], '2027-02-01')
    expect(after.charges).toHaveLength(4)
    expect(after.sourceId).toBe(before.sourceId)
  })

  it('retains an earlier decision even after a price change or a renamed schedule', () => {
    const rows = history(['2026-10-31', ...monthEnds])
    rows[0].amount = '7.49'
    const [suggestion] = detectRecurring(rows, [], '2027-02-01')
    expect(suggestion.charges).toEqual(rows.slice(1))
    expect(suggestion.sourceId).toBe(1)
    rows[0].review = 'dismissed'
    expect(detectRecurring(rows, [], '2027-02-01')).toMatchObject([{ sourceId: 1, dismissed: true }])
    rows[0].review = 'tracked'
    expect(detectRecurring(rows, [], '2027-02-01')).toEqual([])
  })
})
