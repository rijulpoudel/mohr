import { describe, expect, it } from 'vitest'
import { addDays, datesThrough, dueDate, formatDay, isCalendarDate } from './calendar'
import type { BillInput } from './types'

const bill: BillInput = {
  name: 'Rent', kind: 'bill', account: 1, amount: '900.00', paused: false,
  start_date: '2027-01-31', frequency: 'monthly', next_index: 0,
}

describe('calendar dates', () => {
  it('requires a real day in the supported, four-digit year range', () => {
    for (const day of ['0001-01-01', '0096-02-29', '2000-02-29', '9999-12-31']) {
      expect(isCalendarDate(day)).toBe(true)
    }
    for (const day of [
      null, 20270101, '0000-01-01', '10000-01-01', '1900-02-29', '2027-02-29',
      '2027-04-31', '2027-13-01', '2027-02-00', '2027-2-01', '2027-01-01T00:00:00Z',
    ]) {
      expect(isCalendarDate(day)).toBe(false)
    }
  })

  it('keeps the selected calendar day across daylight saving changes', () => {
    expect(addDays('2027-03-13', 2)).toBe('2027-03-15')
    expect(addDays('2027-11-08', -2)).toBe('2027-11-06')
    expect(addDays('0099-12-31', 1)).toBe('0100-01-01')
    expect(formatDay('2027-03-14')).toBe('Mar 14, 2027')
  })

  it('does not normalize malformed or out-of-range dates into real days', () => {
    expect(addDays('9999-12-31', 1)).toBe('')
    expect(addDays('0001-01-01', -1)).toBe('')
    expect(addDays('2027-02-29', 1)).toBe('')
    expect(addDays('2027-01-01', 1.5)).toBe('')
    expect(formatDay('bad')).toBe('')
  })
})

describe('recurring due dates', () => {
  it('clips only the short month and resumes the original monthly anchor', () => {
    expect(datesThrough(bill, '2027-05-01')).toEqual([
      '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30',
    ])
    expect(dueDate({ ...bill, start_date: '2028-01-30' }, 1)).toBe('2028-02-29')
    expect(dueDate({ ...bill, start_date: '2028-01-30' }, 2)).toBe('2028-03-30')
  })

  it('preserves quarterly and leap-year anchors across years', () => {
    const quarterly = { ...bill, frequency: 'quarterly' as const, start_date: '2027-11-30' }
    expect(dueDate(quarterly, 1)).toBe('2028-02-29')
    expect(dueDate(quarterly, 2)).toBe('2028-05-30')
    const yearly = { ...bill, frequency: 'yearly' as const, start_date: '2028-02-29' }
    expect(dueDate(yearly, 1)).toBe('2029-02-28')
    expect(dueDate(yearly, 4)).toBe('2032-02-29')
  })

  it('counts unpaid dues including the cutoff and skips handled or paused ones', () => {
    const weekly = { ...bill, frequency: 'weekly' as const, next_index: 2 }
    expect(dueDate(weekly)).toBe('2027-02-14')
    expect(datesThrough(weekly, '2027-02-21')).toEqual(['2027-02-14', '2027-02-21'])
    expect(datesThrough(weekly, '2027-02-13')).toEqual([])
    expect(datesThrough({ ...weekly, paused: true }, '2027-02-21')).toEqual([])
    expect(dueDate({ ...weekly, frequency: 'biweekly' })).toBe('2027-02-28')
  })

  it('bounds enumeration and stops before calendar or index overflow', () => {
    expect(datesThrough(bill, '9999-12-31')).toHaveLength(400)
    expect(datesThrough(bill, '9999-12-31', 1)).toEqual([bill.start_date])
    expect(datesThrough(bill, '9999-12-31', 0)).toEqual([])
    expect(datesThrough(bill, '2027-02-29')).toEqual([])
    expect(datesThrough({ ...bill, start_date: '9999-12-31' }, '9999-12-31')).toEqual(['9999-12-31'])
    expect(dueDate({ ...bill, start_date: '9999-12-31' }, 1)).toBeNull()
    expect(dueDate({ ...bill, start_date: '2027-02-29' })).toBeNull()
    expect(dueDate({ ...bill, frequency: 'weekly' }, 52000)).not.toBeNull()
    for (const index of [-1, 0.5, NaN, 52001]) expect(dueDate(bill, index)).toBeNull()
  })
})
