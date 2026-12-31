import { decimalToCents } from '../format/money'
import { isValidBudgetMonth } from '../format/month'
import { isValidAccountOrCategoryName } from '../format/name'
import { normalizeTransactionAmount } from '../format/transactionAmount'
import { DemoError, fromCents, nextId, type DemoLedger, type DemoMethod } from './model'

function openingBalance(value: unknown): string {
  if (typeof value !== 'string' || !/^-?\d{1,10}(?:\.\d{1,2})?$/.test(value)) {
    throw new DemoError('Enter a balance with up to two decimal places.', 'opening_balance')
  }
  const [whole, cents = ''] = value.split('.')
  return fromCents(decimalToCents(whole + '.' + cents.padEnd(2, '0')))
}

function save<T extends { id: number }>(rows: T[], row: T): number {
  const index = rows.findIndex(item => item.id === row.id)
  if (index < 0) rows.push(row)
  else rows[index] = row
  return row.id
}

export function writeCollection(
  ledger: DemoLedger,
  resource: 'accounts' | 'categories' | 'budgets',
  method: DemoMethod,
  id: number | null,
  body: Record<string, unknown>,
): number | null {
  const rows = ledger[resource]
  const current = rows.find(row => row.id === id)
  if ((method === 'POST') !== (id === null) || (id !== null && !current)) {
    throw new DemoError('Not found.', undefined, 404)
  }
  const now = new Date().toISOString()
  if (method === 'DELETE' && current) {
    if ('is_archived' in current) {
      current.is_archived = true
      current.updated_at = now
    } else {
      ledger.budgets = ledger.budgets.filter(row => row.id !== id)
    }
    return null
  }

  const record = { id: id ?? nextId(rows), created_at: current?.created_at ?? now, updated_at: now }
  const fields: Record<string, unknown> = { ...current, ...body }
  if (resource === 'budgets') {
    const { category, month } = fields
    const group = ledger.categories.find(row => row.id === category)
    // An archived category can stay on an existing budget during an amount-only edit.
    if (!group || group.category_type !== 'expense' || (group.is_archived && 'category' in body)) {
      throw new DemoError('Choose an active expense category.', 'category')
    }
    if (typeof month !== 'string' || !month.endsWith('-01') || !isValidBudgetMonth(month.slice(0, -3))) {
      throw new DemoError('Choose a valid month.', 'month')
    }
    const budgeted = typeof fields.budgeted === 'string' && normalizeTransactionAmount(fields.budgeted)
    if (!budgeted) throw new DemoError('Enter a positive budget amount.', 'budgeted')
    if (ledger.budgets.some(row => row.id !== id && row.category === category && row.month === month)) {
      throw new DemoError('A budget already exists for this category and month.', 'non_field_errors')
    }
    return save(ledger.budgets, { ...record, category: group.id, month, budgeted })
  }

  const name = typeof fields.name === 'string' ? fields.name.trim() : ''
  if (!isValidAccountOrCategoryName(name)) {
    throw new DemoError('Enter a name with 1 to 100 characters.', 'name')
  }
  const is_archived = current && 'is_archived' in current ? current.is_archived : false
  if (resource === 'accounts') {
    const type = fields.account_type
    if (type !== 'checking' && type !== 'savings' && type !== 'cash' && type !== 'credit_card') {
      throw new DemoError('Choose an account type.', 'account_type')
    }
    return save(ledger.accounts, {
      ...record, name, is_archived, account_type: type,
      opening_balance: openingBalance(fields.opening_balance),
      sync_pending: false,
    })
  }

  const type = current && 'category_type' in current ? current.category_type : body.category_type
  if (type !== 'income' && type !== 'expense') {
    throw new DemoError('Choose a category type.', 'category_type')
  }
  if (ledger.categories.some(row =>
    row.id !== id && row.category_type === type && row.name.toLowerCase() === name.toLowerCase()
  )) {
    throw new DemoError('A category with this name and type already exists.', 'name')
  }
  return save(ledger.categories, { ...record, name, is_archived, category_type: type })
}
