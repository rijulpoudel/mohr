import type { Transaction } from '../api/transactions'
import { normalizeTransactionAmount } from '../format/transactionAmount'
import { DemoError, nextId, type DemoLedger, type DemoMethod } from './model'

function calendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) {
    return false
  }
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function writeTransaction(
  ledger: DemoLedger,
  method: DemoMethod,
  id: number | null,
  body: Record<string, unknown>,
  today: string,
): Transaction | null {
  const { transactions } = ledger
  const index = transactions.findIndex((entry) => entry.id === id)
  const previous = transactions[index]
  if ((method === 'POST' && id !== null) || (method !== 'POST' && !previous)) {
    throw new DemoError('Not found.', undefined, 404)
  }
  if (method === 'DELETE') {
    transactions.splice(index, 1)
    return null
  }

  // Use the full proposed entry for validation, but keep archived references on unrelated edits.
  const fields: Record<string, unknown> = { ...previous, ...body }
  const account = ledger.accounts.find((row) => row.id === fields.account)
  const category = ledger.categories.find((row) => row.id === fields.category)
  if (!account || (account.is_archived && 'account' in body)) {
    throw new DemoError('Choose an active account.', 'account')
  }
  if (!category || (category.is_archived && 'category' in body)) {
    throw new DemoError('Choose an active category.', 'category')
  }
  if (fields.transaction_type !== category.category_type) {
    throw new DemoError('Category type must match the transaction type.', 'category')
  }

  const amount = typeof fields.amount === 'string' && normalizeTransactionAmount(fields.amount)
  if (!amount) throw new DemoError('Enter a positive amount with up to two decimal places.', 'amount')
  const { note = '', date, is_planned = false, is_transfer = false, refund_category = null } = fields
  if (typeof note !== 'string' || note.includes('\u0000') || /[\uD800-\uDFFF]/u.test(note)) {
    throw new DemoError('Enter a valid note.', 'note')
  }
  if (!calendarDate(date)) throw new DemoError('Enter a valid date.', 'date')
  if (typeof is_transfer !== 'boolean') throw new DemoError('Invalid transfer choice.', 'is_transfer')
  if (typeof is_planned !== 'boolean') throw new DemoError('Invalid posting choice.', 'is_planned')
  if (date > today && body.is_planned === false) {
    throw new DemoError('To post this transaction, choose today or an earlier date.', 'date')
  }
  // A plan stays a plan until explicitly posted, even when its date has passed.
  const planned = is_planned || ('date' in body && date > today)
  if (refund_category !== null) {
    const refund = ledger.categories.find((row) => row.id === refund_category)
    if (
      typeof refund_category !== 'number' ||
      refund?.category_type !== 'expense' ||
      (refund.is_archived && 'refund_category' in body)
    ) {
      throw new DemoError('Choose an active expense category.', 'refund_category')
    }
    if (category.category_type !== 'income' || planned || is_transfer || account.sync_pending) {
      throw new DemoError('Choose a posted inflow that is not a transfer.', 'refund_category')
    }
  }

  const now = new Date().toISOString()
  const saved: Transaction = {
    id: previous?.id ?? nextId(transactions),
    account: account.id,
    category: category.id,
    transaction_type: category.category_type,
    amount,
    date,
    note: note.trim(),
    source: 'manual',
    provider_name: '',
    is_planned: planned,
    is_pending: false,
    is_pending_initial_import: false,
    is_transfer,
    refund_category,
    created_at: previous?.created_at ?? now,
    updated_at: now,
  }
  if (previous) transactions[index] = saved
  else transactions.push(saved)
  return saved
}
