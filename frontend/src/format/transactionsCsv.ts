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

// Mitigation for spreadsheet import, not a universal safety guarantee and not
// a lossless backup: OWASP states no CSV sanitization is universal and quoted
// cells can still be re-interpreted on re-save. The original JSON export
// remains the source for exact originals. A single leading tab is used because
// it is Excel-resistant on re-save, and it preserves the stored text verbatim
// so nothing is stripped or trimmed. Pairing this with RFC 4180 quoting is
// required but not sufficient.
function needsFormulaPrefix(text: string): boolean {
  return FORMULA_PATTERN.test(text)
}

function encodeCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`
}

function encodeTextCell(value: string): string {
  return encodeCell(needsFormulaPrefix(value) ? `\t${value}` : value)
}

function flag(value: boolean): string {
  return value ? 'yes' : 'no'
}

// Ponytail: exports the already-loaded in-memory page, so its ceiling is one
// API response; a large or paginated export needs a server-side streaming
// upgrade rather than growing this pure formatter. Inputs are trusted as the
// runtime API parser already validated them, not arbitrary values.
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
