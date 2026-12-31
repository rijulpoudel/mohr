import { describe, expect, it } from 'vitest'
import { dueDate } from './calendar'
import { nextUnpaid, unpaidDatesThrough } from './payments'
import type { Bill, Payment } from './types'

const bill: Bill = {
  id: 5, account: 1, name: 'Mobile plan', kind: 'subscription', amount: '12.99',
  start_date: '2028-01-31', next_index: 0, frequency: 'monthly', paused: false,
}
const january: Payment = {
  bill: 5, transaction: 18, index: 0, due_date: '2028-01-31', date: '2028-02-02',
  amount: '12.99', name: 'Ridge Mobile', ignored: false,
}
const february: Payment = {
  ...january, transaction: 29, index: 1, due_date: '2028-02-29', date: '2028-02-28',
}

describe('posted payments', () => {
  it('projects the next unpaid occurrence without moving the original calendar anchor', () => {
    const payments = [february, january]
    const next = nextUnpaid(bill, payments)
    expect(next).toEqual({ ...bill, next_index: 2 })
    expect(dueDate(next)).toBe('2028-03-31')
    expect(unpaidDatesThrough(bill, '2028-04-30', payments)).toEqual(['2028-03-31', '2028-04-30'])
    expect(bill.next_index).toBe(0)
    expect(dueDate(nextUnpaid(bill, [january]))).toBe('2028-02-29')
  })

  it('does not skip an older unpaid bill when a later payment clears first', () => {
    expect(nextUnpaid(bill, [february])).toEqual(bill)
    expect(unpaidDatesThrough(bill, '2028-04-30', [february])).toEqual([
      '2028-01-31', '2028-03-31', '2028-04-30',
    ])
    const advanced = { ...bill, next_index: 1 }
    expect(dueDate(nextUnpaid(advanced, [february, january]))).toBe('2028-03-31')
    expect(unpaidDatesThrough(advanced, '2028-03-31', [january])).toEqual(['2028-02-29', '2028-03-31'])
  })

  it.each([
    { ignored: true }, { bill: 6 }, { amount: '12.98' }, { index: 1 }, { due_date: '2028-01-30' },
  ])('keeps ignored, unrelated or stale matches in the schedule %#', patch => {
    const payments = [{ ...january, ...patch }, february]
    expect(nextUnpaid(bill, payments)).toEqual(bill)
    expect(unpaidDatesThrough(bill, '2028-02-29', payments)).toEqual(['2028-01-31'])
  })

  it('counts only unpaid dates against the limit and preserves calendar validation', () => {
    const payments = [january, february]
    expect(unpaidDatesThrough(bill, '2028-12-31', payments, 1)).toEqual(['2028-03-31'])
    expect(unpaidDatesThrough(bill, '2028-12-31', payments, 0)).toEqual([])
    expect(unpaidDatesThrough(bill, '2028-12-31', payments, -1)).toEqual([])
    expect(unpaidDatesThrough(bill, '2028-12-31', payments, 1.5)).toEqual([])
    expect(unpaidDatesThrough(bill, '2028-02-31', payments)).toEqual([])
    expect(unpaidDatesThrough(bill, '9999-12-31', payments)).toHaveLength(400)
    const paused = { ...bill, paused: true }
    expect(nextUnpaid(paused, payments)).toEqual(paused)
    expect(unpaidDatesThrough(paused, '2028-04-30', payments)).toEqual([])
  })
})
