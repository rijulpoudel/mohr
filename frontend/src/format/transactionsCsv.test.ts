import { describe, expect, it } from 'vitest'
import type { Transaction } from '../api/transactions'
import { transactionsToCsv } from './transactionsCsv'

const BOM = '\uFEFF'
const CRLF = '\r\n'

const HEADER =
  BOM +
  '"Date","Type","Amount (USD)","Account","Category","Note","Bank description","Source","Planned","Pending","Transaction import pending","Account import pending","Transfer","Refund category"' +
  CRLF

const ACCOUNTS = [{ id: 10, name: 'Checking', sync_pending: false }]
const CATEGORIES = [{ id: 20, name: 'Groceries' }]

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 1,
    account: 10,
    category: 20,
    transaction_type: 'expense',
    amount: '12.34',
    date: '2026-03-04',
    note: '',
    source: 'manual',
    provider_name: '',
    is_planned: false,
    is_pending: false,
    is_pending_initial_import: false,
    is_transfer: false,
    refund_category: null,
    created_at: '2026-03-04T00:00:00Z',
    updated_at: '2026-03-04T00:00:00Z',
    ...overrides,
  }
}

function rowOf(csv: string): string {
  return csv.slice(HEADER.length)
}

describe('transactionsToCsv', () => {
  it('emits a BOM, the exact header, quoted cells, CRLF and a final CRLF', () => {
    const csv = transactionsToCsv([transaction()], ACCOUNTS, CATEGORIES)
    expect(csv).toBe(
      HEADER +
        '"2026-03-04","expense","12.34","Checking","Groceries","","","manual","no","no","no","no","no",""' +
        CRLF,
    )
    expect(csv.startsWith(BOM)).toBe(true)
    expect(csv.endsWith(CRLF)).toBe(true)
  })

  it('preserves the raw amount and ISO date, including the maximum length', () => {
    const csv = transactionsToCsv(
      [transaction({ amount: '9999999999.99', date: '1999-12-31' })],
      ACCOUNTS,
      CATEGORIES,
    )
    expect(rowOf(csv)).toContain('"1999-12-31"')
    expect(rowOf(csv)).toContain('"9999999999.99"')
  })

  it('keeps raw type and source values instead of converting them', () => {
    const csv = transactionsToCsv(
      [transaction({ transaction_type: 'income', source: 'plaid' })],
      ACCOUNTS,
      CATEGORIES,
    )
    expect(rowOf(csv)).toContain('"income"')
    expect(rowOf(csv)).toContain('"plaid"')
  })

  it('retains the original inflow and identifies the expense category for refunds', () => {
    const rows = [
      transaction({ transaction_type: 'income', category: 21, refund_category: 20 }),
    ]
    const csv = transactionsToCsv(rows, ACCOUNTS, [
      ...CATEGORIES,
      { id: 21, name: 'Other income' },
    ])
    expect(rowOf(csv)).toContain('"income","12.34","Checking","Other income"')
    expect(rowOf(csv)).toContain('"no","Groceries"' + CRLF)
    expect(rowOf(transactionsToCsv(rows, ACCOUNTS, []))).toContain(
      '"no","Category #20"' + CRLF,
    )
  })

  it('preserves Unicode text after the BOM', () => {
    const csv = transactionsToCsv(
      [transaction({ note: 'Café ☕' })],
      [{ id: 10, name: 'École', sync_pending: false }],
      CATEGORIES,
    )
    expect(rowOf(csv)).toContain('"Café ☕"')
    expect(rowOf(csv)).toContain('"École"')
  })

  it('quotes commas, embedded quotes and newlines without splitting the record', () => {
    const csv = transactionsToCsv(
      [transaction({ note: 'a"b,c\nd' })],
      ACCOUNTS,
      CATEGORIES,
    )
    expect(rowOf(csv)).toContain('"a""b,c\nd"')
  })

  it('distinguishes a manual plan from a pending bank transaction', () => {
    const csv = transactionsToCsv(
      [transaction({ is_planned: true })],
      ACCOUNTS,
      CATEGORIES,
    )
    expect(rowOf(csv)).toContain('"manual","yes","no","no","no","no"')
  })

  it('marks pending, importing, account-pending and transfer rows', () => {
    const csv = transactionsToCsv(
      [transaction({ is_pending: true, is_transfer: true })],
      [{ id: 10, name: 'Checking', sync_pending: true }],
      CATEGORIES,
    )
    expect(rowOf(csv)).toBe(
      '"2026-03-04","expense","12.34","Checking","Groceries","","","manual","no","yes","no","yes","yes",""' +
        CRLF,
    )

    const importing = transactionsToCsv(
      [transaction({ source: 'plaid', provider_name: 'ACME', is_pending_initial_import: true })],
      ACCOUNTS,
      CATEGORIES,
    )
    expect(rowOf(importing)).toBe(
      '"2026-03-04","expense","12.34","Checking","Groceries","","ACME","plaid","no","no","yes","no","no",""' +
        CRLF,
    )
  })

  it('falls back to a placeholder account and Uncategorized, leaving a missing account import flag blank', () => {
    const csv = transactionsToCsv([transaction()], [], [])
    expect(rowOf(csv)).toBe(
      '"2026-03-04","expense","12.34","Account #10","Uncategorized","","","manual","no","no","no","","no",""' +
        CRLF,
    )
  })

  it('preserves input order and does not mutate the inputs', () => {
    const rows = Object.freeze([
      Object.freeze(transaction({ id: 1, date: '2026-01-02' })),
      Object.freeze(transaction({ id: 2, date: '2026-01-01' })),
    ])
    const accounts = Object.freeze([Object.freeze({ ...ACCOUNTS[0] })])
    const categories = Object.freeze([Object.freeze({ ...CATEGORIES[0] })])

    const csv = transactionsToCsv(rows, accounts, categories)

    expect(rows.map((row) => row.id)).toEqual([1, 2])
    expect(accounts[0].name).toBe('Checking')
    expect(categories[0].name).toBe('Groceries')
    expect(csv.indexOf('"2026-01-02"')).toBeLessThan(csv.indexOf('"2026-01-01"'))
  })
})

const DANGEROUS = [
  '=1+1',
  '+1',
  '-1',
  '@SUM(A1)',
  '＝cmd',
  '＋1',
  '－1',
  '＠x',
  ' =1+1',
  '\u00a0=1+1',
  '\u0001=1+1',
  '\t=1+1',
  '\tcmd',
  '\rcmd',
  '\ncmd',
  ' \tcmd',
  '\u00a0\tcmd',
  '\u0001\u0002\tcmd',
  '\u0001 \u0002 =1+1',
] as const

type UntrustedColumn = 'account' | 'category' | 'note' | 'provider_name' | 'refund_category'

function render(column: UntrustedColumn, value: string): string {
  if (column === 'account') {
    return transactionsToCsv(
      [transaction()],
      [{ id: 10, name: value, sync_pending: false }],
      CATEGORIES,
    )
  }
  if (column === 'category') {
    return transactionsToCsv([transaction()], ACCOUNTS, [{ id: 20, name: value }])
  }
  if (column === 'note') {
    return transactionsToCsv([transaction({ note: value })], ACCOUNTS, CATEGORIES)
  }
  if (column === 'refund_category') {
    return transactionsToCsv(
      [transaction({ transaction_type: 'income', category: 21, refund_category: 20 })],
      ACCOUNTS,
      [{ id: 20, name: value }],
    )
  }
  return transactionsToCsv(
    [transaction({ provider_name: value })],
    ACCOUNTS,
    CATEGORIES,
  )
}

describe.each<UntrustedColumn>(['account', 'category', 'note', 'provider_name', 'refund_category'])(
  'spreadsheet formula mitigation in the %s column',
  (column) => {
    it.each(DANGEROUS)('prefixes a tab before %j', (value) => {
      expect(render(column, value)).toContain(`"\t${value}"`)
    })

    it('leaves ordinary text and decimals unprefixed with exact content', () => {
      expect(render(column, 'Groceries')).toContain('"Groceries"')
      expect(render(column, '99.95')).toContain('"99.95"')
      expect(render(column, ' hello')).toContain('" hello"')
      expect(render(column, ' hello')).not.toContain('"\t hello"')
      expect(render(column, "'=1")).toContain('"\'=1"')
      expect(render(column, 'a\tb')).toContain('"a\tb"')
    })
  },
)
