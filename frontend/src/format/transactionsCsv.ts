import type { Account } from '../api/accounts'
import type { Category } from '../api/categories'
import type { Transaction } from '../api/transactions'

const BOM = '\uFEFF'
const RECORD_SEPARATOR = '\r\n'

const HEADER = [
  'Date',
  'Type',
  'Amount (USD)',
  'Account',
  'Category',
  'Note',
  'Bank description',
  'Source',
  'Planned',
  'Pending',
  'Transaction import pending',
  'Account import pending',
  'Transfer',
  'Refund category',
] as const

// Leading whitespace or Unicode control characters (Cc) followed by a formula
// character, or followed by tab/CR/LF, can be read as a formula once a
// spreadsheet strips insignificant leading characters. Includes the full-width
// forms of = + - @; \p{Cc} avoids literal control bytes in the pattern.
const FORMULA_PATTERN = /^[\s\p{Cc}]*[=+\-@＝＋－＠\t\r\n]/u

function encodeCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`
}

function encodeTextCell(value: string): string {
  // Quoting alone can leave a spreadsheet formula active on import.
  return encodeCell(FORMULA_PATTERN.test(value) ? `\t${value}` : value)
}

function flag(value: boolean): string {
  return value ? 'yes' : 'no'
}

// Export the validated snapshot in display order, including pending rows.
export function transactionsToCsv(
  transactions: readonly Transaction[],
  accounts: readonly Pick<Account, 'id' | 'name' | 'sync_pending'>[],
  categories: readonly Pick<Category, 'id' | 'name'>[],
): string {
  const accountById = new Map(accounts.map((account) => [account.id, account]))
  const categoryById = new Map(
    categories.map((category) => [category.id, category]),
  )

  let csv = BOM + HEADER.map(encodeCell).join(',') + RECORD_SEPARATOR
  for (const transaction of transactions) {
    const account = accountById.get(transaction.account)
    const category = categoryById.get(transaction.category)
    const cells = [
      encodeCell(transaction.date),
      encodeCell(transaction.transaction_type),
      encodeCell(transaction.amount),
      encodeTextCell(account?.name ?? `Account #${transaction.account}`),
      encodeTextCell(category?.name ?? 'Uncategorized'),
      encodeTextCell(transaction.note),
      encodeTextCell(transaction.provider_name),
      encodeCell(transaction.source),
      encodeCell(flag(transaction.is_planned)),
      encodeCell(flag(transaction.is_pending)),
      encodeCell(flag(transaction.is_pending_initial_import)),
      // A missing account must not imply a known settled account, so its
      // import flag stays blank instead of reading as "no".
      encodeCell(account === undefined ? '' : flag(account.sync_pending)),
      encodeCell(flag(transaction.is_transfer)),
      encodeTextCell(
        transaction.refund_category === null
          ? ''
          : categoryById.get(transaction.refund_category)?.name ??
              `Category #${transaction.refund_category}`,
      ),
    ]
    csv += cells.join(',') + RECORD_SEPARATOR
  }
  return csv
}
