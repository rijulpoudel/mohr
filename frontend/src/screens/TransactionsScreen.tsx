import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react'
import { fetchAccounts, type Account } from '../api/accounts'
import { fetchCategories, type Category } from '../api/categories'
import {
  createTransaction,
  deleteTransaction,
  fetchTransactions,
  resetTransactionsRequest,
  updateTransaction,
  validateTransactionSearch,
  type Transaction,
  type TransactionFilters,
  type TransactionPatch,
  type TransactionType,
} from '../api/transactions'
import { ApiError, userMessage, type FieldErrors } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { CategoryMark } from '../components/CategoryMark'
import { EntrySheet } from '../components/EntrySheet'
import './TransactionsScreen.css'
import SegmentedControl from '../components/arc/SegmentedControl'
import { FuturePlanHint, PlanBadge, PlanPosting } from '../components/PlanPosting'
import {
  groupByMonth,
  isSettledRow,
  summarizeTransactions,
  type LedgerRow,
} from '../format/ledger'
import { decimalToCents, formatMoney, formatSignedMoney } from '../format/money'
import { formatMonthLabel } from '../format/month'
import { normalizeTransactionAmount } from '../format/transactionAmount'
import { transactionsToCsv } from '../format/transactionsCsv'
import { reportingDate as getLocalToday } from '../format/reporting'
import RefundCategoryField from './RefundCategoryField'
import { TransactionSetup } from './TransactionSetup'

const GENERIC_ERROR_MESSAGE = 'Something went wrong. Please try again.'
const EXPORT_FAILURE_MESSAGE = 'Could not prepare the CSV download.'
const CSV_FILENAME = 'mohr-transactions.csv'
const FIELD_ERROR_SUMMARY = 'Please check the highlighted fields.'
const REVERSED_RANGE_MESSAGE = 'Start date must not be after end date.'
const SEARCH_LIMIT_MESSAGE = 'Search must be 200 characters or fewer.'
const SEARCH_INVALID_MESSAGE =
  'Search contains characters that cannot be used.'
const SEARCH_HINT = 'Search notes and bank descriptions.'
const SEARCH_HINT_ID = 'transactions-search-hint'
const SEARCH_ERROR_ID = 'transactions-search-error'
const COMPACT_LEDGER_QUERY = '(max-width: 64rem)'

function subscribeToLedgerWidth(onChange: () => void) {
  const query = window.matchMedia?.(COMPACT_LEDGER_QUERY)
  query?.addEventListener('change', onChange)
  return () => query?.removeEventListener('change', onChange)
}

function isCompactLedger() {
  return window.matchMedia?.(COMPACT_LEDGER_QUERY).matches ?? false
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

const CREATE_ACCOUNT_REQUIRED = 'Choose an account.'
const CREATE_ACCOUNT_INVALID = 'Choose an active account.'
const CREATE_CATEGORY_REQUIRED = 'Choose a category.'
const CREATE_CATEGORY_INVALID =
  'Choose an active category matching the transaction type.'
const CREATE_TYPE_REQUIRED = 'Choose a transaction type.'
const CREATE_AMOUNT_ERROR =
  'Enter a positive amount with up to 10 whole digits and up to 2 decimal places.'
const CREATE_DATE_ERROR = 'Enter a real date in YYYY-MM-DD format.'

const PLAN_SAVED_MESSAGE = 'Plan saved. Choose “Edit plan” to mark it as posted.'
const NO_CHANGES_MESSAGE = 'Make at least one change before saving.'

const TRANSFER_LABEL = 'Mark as transfer or card payment'
const TRANSFER_HINT =
  'Only this transaction is marked. The other side is not verified.'
const TRANSFER_LOCKED_HINT = 'Wait for posting or history import before marking.'

// The two money figures count only settled rows. Plans, pending and
// still-importing bank rows, and every row on an account whose Plaid anchor
// is still pending (Account.sync_pending), are visible in the list but never
// counted, so the scope is always stated instead of implied. Confirming a
// transfer changes reporting only, never account direction, so a marked row
// still appears in these direction totals.
const SUMMARY_CAPTION =
  'Totals include settled transfers and exclude pending and importing activity. Plans stay out of totals until you mark them as posted. Refunds count as money in here. Dashboard, Cash Flow, and budgets exclude transfers and subtract refunds from spending.'
const UNCATEGORIZED_LABEL = 'Uncategorized'
const dayLabel = new Intl.DateTimeFormat('en-US', {
  day: 'numeric', month: 'short', timeZone: 'UTC',
})

function monthSubtotal(
  rows: readonly LedgerRow[],
  syncPendingAccountIds: ReadonlySet<number>,
): string {
  const summary = summarizeTransactions(rows, syncPendingAccountIds)
  return `In ${formatMoney(summary.moneyIn)} · Out ${formatMoney(summary.moneyOut)}`
}

function ResultSummary({
  transactions,
  syncPendingAccountIds,
  hasSyncedTransactions,
}: {
  transactions: readonly LedgerRow[]
  syncPendingAccountIds: ReadonlySet<number>
  hasSyncedTransactions: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const summary = summarizeTransactions(transactions, syncPendingAccountIds)
  const incoming = decimalToCents(summary.moneyIn)
  const outgoing = decimalToCents(summary.moneyOut)
  const total = incoming + outgoing
  // Only the relative width is rounded. The two labels use exact values.
  const inShare = total > 0n ? Number((incoming * 10000n + total / 2n) / total) / 100 : 0
  const countLabel = summary.shown === 1
    ? '1 transaction shown'
    : `${summary.shown} transactions shown`
  return (
    <div
      className="transactions-summary"
      data-wide={formatMoney(summary.moneyIn).length > 10 || formatMoney(summary.moneyOut).length > 10}
    >
      <div className="transactions-figure">
        <svg aria-hidden="true" viewBox="0 0 20 20"><path d="M15 5 5 15m0-9v9h9" /></svg>
        <p className={incoming > 0n ? 'transactions-summary-money-in' : undefined}>
          Money in{' '}<br />{formatMoney(summary.moneyIn)}
        </p>
      </div>
      <div className="transactions-figure">
        <svg aria-hidden="true" viewBox="0 0 20 20"><path d="M5 15 15 5m-9 0h9v9" /></svg>
        <p className={outgoing > 0n ? 'transactions-summary-money-out' : undefined}>
          Money out{' '}<br />{formatMoney(summary.moneyOut)}
        </p>
      </div>
      <div className="transactions-balance">
        <p className="transactions-summary-count">{countLabel}</p>
        <button
          type="button"
          className="transactions-summary-info"
          aria-label="How totals work"
          title="How totals work"
          aria-controls="transactions-summary-caption"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20">
            <circle cx="10" cy="10" r="8" />
            <path d="M10 9v5M10 6h.01" />
          </svg>
        </button>
        {total > 0n && (
          <div className="transactions-ratio" aria-hidden="true">
            {incoming > 0n && <span style={{ width: `${inShare}%` }} />}
          </div>
        )}
      </div>
      <div id="transactions-summary-caption" hidden={!expanded}>
        <p>{SUMMARY_CAPTION}</p>
        {hasSyncedTransactions && (
          <p>Bank-synced transactions are kept for the audit trail and cannot be deleted.</p>
        )}
      </div>
    </div>
  )
}

const KNOWN_CREATE_FIELDS = [
  'account',
  'category',
  'transaction_type',
  'amount',
  'date',
  'note',
] as const

// The create form does not submit reporting classifications.
const KNOWN_EDIT_FIELDS = [...KNOWN_CREATE_FIELDS, 'is_transfer', 'refund_category'] as const

type TransactionsState =
  | { status: 'loading' }
  | { status: 'ready'; transactions: Transaction[] }
  | { status: 'error'; message: string }

interface FilterDraft {
  account: string
  category: string
  type: string
  start: string
  end: string
}

const EMPTY_DRAFT: FilterDraft = {
  account: '',
  category: '',
  type: '',
  start: '',
  end: '',
}

const TYPE_FILTER_OPTIONS = [
  { value: '', label: 'All' },
  { value: 'income', label: 'Income' },
  { value: 'expense', label: 'Expense' },
] as const

function isStrictDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function validateCreateFields(
  account: string,
  category: string,
  transactionType: string,
  amount: string | null,
  date: string,
  accounts: Account[],
  categories: Category[],
): FieldErrors {
  const errors: FieldErrors = {}
  if (account === '') {
    errors.account = [CREATE_ACCOUNT_REQUIRED]
  } else {
    const selected = accounts.find((item) => String(item.id) === account)
    if (selected === undefined || selected.is_archived) {
      errors.account = [CREATE_ACCOUNT_INVALID]
    }
  }
  if (
    transactionType !== 'income' &&
    transactionType !== 'expense'
  ) {
    errors.transaction_type = [CREATE_TYPE_REQUIRED]
  }
  if (category === '') {
    errors.category = [CREATE_CATEGORY_REQUIRED]
  } else {
    const selected = categories.find((item) => String(item.id) === category)
    if (
      selected === undefined ||
      selected.is_archived ||
      (transactionType === 'income' || transactionType === 'expense'
        ? selected.category_type !== transactionType
        : true)
    ) {
      errors.category = [CREATE_CATEGORY_INVALID]
    }
  }
  if (amount === null) {
    errors.amount = [CREATE_AMOUNT_ERROR]
  }
  if (!isStrictDate(date)) {
    errors.date = [CREATE_DATE_ERROR]
  }
  return errors
}

function firstCreateError(
  fieldErrors: FieldErrors | null,
  field: string,
): string | null {
  const messages = fieldErrors?.[field]
  return messages !== undefined && messages.length > 0 ? messages[0] : null
}

function validateEditFields(
  account: string,
  category: string,
  transactionType: string,
  amount: string | null,
  date: string,
  accounts: Account[],
  categories: Category[],
  original: Transaction,
  accountDirty = false,
  categoryDirty = false,
): FieldErrors {
  const errors: FieldErrors = {}
  if (account === '') {
    errors.account = [CREATE_ACCOUNT_REQUIRED]
  } else if (account !== String(original.account)) {
    const selected = accounts.find((item) => String(item.id) === account)
    if (selected === undefined || selected.is_archived) {
      errors.account = [CREATE_ACCOUNT_INVALID]
    }
  } else if (accountDirty) {
    const selected = accounts.find((item) => String(item.id) === account)
    if (selected === undefined || selected.is_archived) {
      errors.account = [CREATE_ACCOUNT_INVALID]
    }
  }
  if (transactionType !== 'income' && transactionType !== 'expense') {
    errors.transaction_type = [CREATE_TYPE_REQUIRED]
  }
  if (category === '') {
    errors.category = [CREATE_CATEGORY_REQUIRED]
  } else if (
    category !== String(original.category) ||
    transactionType !== original.transaction_type
  ) {
    const selected = categories.find((item) => String(item.id) === category)
    if (
      selected === undefined ||
      selected.is_archived ||
      (transactionType === 'income' || transactionType === 'expense'
        ? selected.category_type !== transactionType
        : true)
    ) {
      errors.category = [CREATE_CATEGORY_INVALID]
    }
  } else if (categoryDirty) {
    const selected = categories.find((item) => String(item.id) === category)
    if (
      selected === undefined ||
      selected.is_archived ||
      (transactionType === 'income' || transactionType === 'expense'
        ? selected.category_type !== transactionType
        : true)
    ) {
      errors.category = [CREATE_CATEGORY_INVALID]
    }
  }
  if (amount === null) {
    errors.amount = [CREATE_AMOUNT_ERROR]
  }
  if (!isStrictDate(date)) {
    errors.date = [CREATE_DATE_ERROR]
  }
  return errors
}

function buildEditPatch(
  original: Transaction,
  account: string,
  category: string,
  transactionType: string,
  amount: string,
  date: string,
  note: string,
  isTransfer: boolean,
  refundCategory: number | null,
): TransactionPatch {
  const patch: TransactionPatch = {}
  if (account !== String(original.account)) {
    patch.account = Number(account)
  }
  if (category !== String(original.category)) {
    patch.category = Number(category)
  }
  if (transactionType !== original.transaction_type) {
    patch.transaction_type = transactionType as TransactionType
  }
  if (amount !== original.amount) {
    patch.amount = amount
  }
  if (date !== original.date) {
    patch.date = date
  }
  if (note !== original.note) {
    patch.note = note
  }
  if (isTransfer !== original.is_transfer) {
    patch.is_transfer = isTransfer
  }
  if (refundCategory !== original.refund_category) {
    patch.refund_category = refundCategory
  }
  return patch
}

function reportingCategory(transaction: Transaction): number {
  return transaction.refund_category ?? transaction.category
}

// Normalize the offset but preserve Django's microseconds beyond JS Date precision.
function creationKey(timestamp: string): string {
  const seconds = new Date(timestamp).toISOString().slice(0, 19)
  const fraction = timestamp.match(/\.(\d+)/)?.[1] ?? ''
  return seconds + fraction.padEnd(6, '0')
}

function replaceTransaction(rows: Transaction[], updated: Transaction): Transaction[] {
  const previous = rows.findIndex((row) => row.id === updated.id)
  if (previous < 0) return rows
  const next = rows.slice()
  if (next[previous].date === updated.date) {
    next[previous] = updated
    return next
  }

  // Match Transaction.Meta.ordering (-date, -created_at, -id) while leaving
  // every other row in server order. The list and CSV share this snapshot.
  next.splice(previous, 1)
  const created = creationKey(updated.created_at)
  const position = next.findIndex((row) => {
    if (row.date !== updated.date) return row.date < updated.date
    const other = creationKey(row.created_at)
    return other === created ? row.id < updated.id : other < created
  })
  next.splice(position < 0 ? next.length : position, 0, updated)
  return next
}

function transactionMatchesFilters(
  transaction: Transaction,
  filters: TransactionFilters,
): boolean {
  if (filters.account !== undefined && transaction.account !== filters.account) {
    return false
  }
  if (filters.category !== undefined && reportingCategory(transaction) !== filters.category) {
    return false
  }
  if (
    filters.transaction_type !== undefined &&
    transaction.transaction_type !== filters.transaction_type
  ) {
    return false
  }
  if (filters.start_date !== undefined && transaction.date < filters.start_date) {
    return false
  }
  if (filters.end_date !== undefined && transaction.date > filters.end_date) {
    return false
  }
  return true
}

// Accessible action names carry the row's visible facts so screen-reader users
// can tell similar rows apart. Focus is restored by native id, never by matching
// this copy, so this wording can change without breaking the focus lookup.
function transactionContext(
  transaction: Transaction,
  categoryName: string | undefined,
  accountName: string | undefined,
): string {
  const parts = [
    categoryName ?? UNCATEGORIZED_LABEL,
    formatSignedMoney(transaction.amount, transaction.transaction_type),
    transaction.date,
  ]
  if (transaction.refund_category !== null) parts.unshift('Refund')
  if (accountName !== undefined) parts.push(accountName)
  return parts.join(', ')
}

function TransactionItem({
  transaction,
  accountById,
  categoryById,
  editDisabled,
  deleteDisabled,
  onEdit,
  onDelete,
}: {
  transaction: Transaction
  accountById: Map<number, Account>
  categoryById: Map<number, Category>
  editDisabled: boolean
  deleteDisabled: boolean
  onEdit: () => void
  onDelete: () => void
}) {
  const accountName = accountById.get(transaction.account)?.name
  const categoryName = categoryById.get(reportingCategory(transaction))?.name
  const context = transactionContext(transaction, categoryName, accountName)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const hasNote = transaction.note.trim() !== ''
  const bankDescription = transaction.provider_name.trim()
  const title = hasNote ? transaction.note : bankDescription || categoryName || UNCATEGORIZED_LABEL
  // Keep the sign of the bank movement, even when it offsets spending.
  const classification = transaction.refund_category !== null
    ? 'refund'
    : transaction.is_transfer
      ? 'transfer'
      : transaction.transaction_type
  const tone = transaction.is_planned ? 'planned' : classification
  const label = {
    transfer: 'Transfer',
    refund: 'Refund',
    income: 'Income',
    expense: 'Expense',
  }[classification]
  const editLabel = transaction.is_planned ? 'Edit plan' : 'Edit transaction'
  const deleteLabel = transaction.is_planned ? 'Delete plan' : 'Delete transaction'
  return (
    <li className="transaction-item ledger-entry">
      <time dateTime={transaction.date} aria-label={transaction.date}>
        {dayLabel.format(new Date(transaction.date + 'T00:00:00Z'))}
      </time>
      <span className={`transaction-mark transaction-mark-${tone}`} aria-hidden="true">
        <CategoryMark name={categoryName ?? ''} kind={classification} />
      </span>
      <div className="transactions-identity">
        {bankDescription && bankDescription === title && (
          <span className="transactions-visually-hidden">Bank description</span>
        )}
        <span className="transactions-title">{title}</span>
        <span className={`transaction-type transaction-type-${tone}`}>{label}</span>
        {transaction.is_transfer && <span>Other side unverified</span>}
        {transaction.is_planned && <PlanBadge />}
        {bankDescription && bankDescription !== title && (
          <span className="bank-description">
            Bank description: {transaction.provider_name}
          </span>
        )}
        {transaction.is_pending && (
          <span className="transaction-source transactions-badge transactions-badge-pending">Pending</span>
        )}
        {transaction.is_pending_initial_import && (
          <span className="transaction-source transactions-badge transactions-badge-importing">
            History still importing
          </span>
        )}
      </div>
      <div className="transaction-meta">
        <span className="ledger-category">
          {hasNote || bankDescription ? categoryName ?? UNCATEGORIZED_LABEL : null}
        </span>
        <span className="ledger-account">
          {accountName !== undefined && <span>{accountName}</span>}
          {transaction.source === 'plaid' && (
            <span className="transaction-source">From your bank</span>
          )}
        </span>
      </div>
      <span className={`transaction-amount transaction-amount-${tone}`}>
        {formatSignedMoney(transaction.amount, transaction.transaction_type)}
      </span>
      <button
        type="button"
        id={`transaction-actions-${transaction.id}`}
        className="transaction-disclose"
        aria-label={`Actions for ${context}`}
        aria-controls={`transaction-options-${transaction.id}`}
        aria-expanded={detailsOpen}
        onClick={() => setDetailsOpen(!detailsOpen)}
      >
        <svg aria-hidden="true" viewBox="0 0 20 20">
          <path strokeWidth="3" d="M4 10h.01M10 10h.01M16 10h.01" />
        </svg>
      </button>
      <div id={`transaction-options-${transaction.id}`} className="transaction-actions">
        <button
          type="button"
          id={`transaction-edit-${transaction.id}`}
          className="btn-edit"
          title={editLabel}
          aria-label={`${editLabel} ${context}`}
          onClick={onEdit}
          disabled={editDisabled}
        >
          <svg aria-hidden="true" viewBox="0 0 20 20">
            <path d="m3 13 10.5-10.5a2.82 2.82 0 0 1 4 4L7 17l-5 1 1-5ZM12 4l4 4" />
          </svg>
          <span>{transaction.is_planned ? 'Edit plan' : 'Edit'}</span>
        </button>
        {transaction.source !== 'plaid' && (
          <button
            type="button"
            id={`transaction-delete-${transaction.id}`}
            className="btn-delete"
            title={deleteLabel}
            aria-label={`${deleteLabel} ${context}`}
            onClick={onDelete}
            disabled={deleteDisabled}
          >
            <svg aria-hidden="true" viewBox="0 0 20 20">
              <path d="M2 5h16m-14 0 1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M7 5V2h6v3M8 9v5m4-5v5" />
            </svg>
            <span>Delete</span>
          </button>
        )}
      </div>
    </li>
  )
}

function DeleteTransactionConfirm({
  transaction,
  accountName,
  categoryName,
  onCancel,
  onDeleted,
  onPendingChange,
}: {
  transaction: Transaction
  accountName: string | undefined
  categoryName: string | undefined
  onCancel: () => void
  onDeleted: (id: number) => void
  onPendingChange: (pending: boolean) => void
}) {
  const { clearSession } = useAuth()
  const [pending, setPending] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const submittingRef = useRef(false)
  const keepRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    mountedRef.current = true
    keepRef.current?.focus()
    return () => {
      mountedRef.current = false
      onPendingChange(false)
    }
  }, [onPendingChange])

  async function handleConfirm() {
    if (submittingRef.current) return
    if (pending) return
    setSubmitError(null)
    submittingRef.current = true
    setPending(true)
    onPendingChange(true)
    try {
      await deleteTransaction(transaction.id)
      if (mountedRef.current) {
        onDeleted(transaction.id)
      }
    } catch (caught) {
      if (!mountedRef.current) return
      if (caught instanceof ApiError && caught.status === 401) {
        clearSession()
        return
      }
      if (caught instanceof ApiError) {
        setSubmitError(userMessage(caught))
        return
      }
      setSubmitError(GENERIC_ERROR_MESSAGE)
    } finally {
      if (mountedRef.current) {
        submittingRef.current = false
        setPending(false)
        onPendingChange(false)
      }
    }
  }

  const permanenceId = `delete-permanence-${transaction.id}`
  const context = transactionContext(transaction, categoryName, accountName)

  return (
    <li className="transaction-item transaction-delete">
      {pending && (
        <p role="status" className="notice">
          Deleting transaction…
        </p>
      )}
      {submitError !== null && (
        <div className="error-summary" role="alert">
          {submitError}
        </div>
      )}
      <div
        role="group"
        aria-label={`Delete transaction ${context} confirmation`}
      >
        <div className="transaction-meta">
          <time dateTime={transaction.date}>{transaction.date}</time>
          <span>
            {formatSignedMoney(transaction.amount, transaction.transaction_type)}
          </span>
          {accountName !== undefined && <span>{accountName}</span>}
          {transaction.refund_category !== null && <span>Refund</span>}
          {categoryName !== undefined && <span>{categoryName}</span>}
          {transaction.is_planned && <PlanBadge />}
        </div>
        <p id={permanenceId}>Deleting is permanent and cannot be undone.</p>
        <div className="transaction-delete-actions">
          <button
            type="button"
            className="btn"
            ref={keepRef}
            onClick={onCancel}
            disabled={pending}
          >
            Keep transaction
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={handleConfirm}
            disabled={pending}
            aria-describedby={permanenceId}
          >
            Delete transaction
          </button>
        </div>
      </div>
    </li>
  )
}

function EditTransactionForm({
  transaction,
  accounts,
  categories,
  syncPendingAccountIds,
  onCancel,
  onUpdated,
  onPendingChange,
}: {
  transaction: Transaction
  accounts: Account[]
  categories: Category[]
  syncPendingAccountIds: ReadonlySet<number>
  onCancel: () => void
  onUpdated: (updated: Transaction, wasPlanned: boolean) => void
  onPendingChange: (pending: boolean) => void
}) {
  const { clearSession } = useAuth()
  const [account, setAccount] = useState(String(transaction.account))
  const [category, setCategory] = useState(String(transaction.category))
  const [transactionType, setTransactionType] = useState<string>(
    transaction.transaction_type,
  )
  const [amount, setAmount] = useState(transaction.amount)
  const bankSynced = transaction.source === 'plaid'
  const [date, setDate] = useState(transaction.date)
  const [postPlan, setPostPlan] = useState(false)
  const [note, setNote] = useState(transaction.note)
  const [isTransfer, setIsTransfer] = useState(transaction.is_transfer)
  const [refundCategory, setRefundCategory] = useState(transaction.refund_category)
  const [pending, setPending] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const submittingRef = useRef(false)
  const initialAccountRef = useRef(String(transaction.account))
  const initialCategoryRef = useRef(String(transaction.category))
  const initialTypeRef = useRef(transaction.transaction_type)
  const accountDirtyRef = useRef(false)
  const categoryDirtyRef = useRef(false)
  const firstFieldRef = useRef<HTMLSelectElement>(null)

  useEffect(() => {
    mountedRef.current = true
    firstFieldRef.current?.focus()
    return () => {
      mountedRef.current = false
      onPendingChange(false)
    }
  }, [onPendingChange])

  function clearEditFieldError(field: string): void {
    setFieldErrors((current) => {
      if (current === null || current[field] === undefined) return current
      const next = { ...current }
      delete next[field]
      return next
    })
  }

  const activeAccounts = accounts.filter((item) => !item.is_archived)
  const originalAccount = accounts.find((item) => item.id === transaction.account)
  const accountOptions =
    originalAccount !== undefined && originalAccount.is_archived
      ? [...activeAccounts, originalAccount]
      : activeAccounts
  // Only pending or still-importing bank rows are ineligible. Manual rows
  // remain markable even if their account is importing bank history.
  const transferLocked =
    transaction.is_pending || transaction.is_pending_initial_import
  const today = getLocalToday()
  const futureDate = !bankSynced && isStrictDate(date) && date > today
  const refundSettled =
    isSettledRow(transaction, syncPendingAccountIds) &&
    !syncPendingAccountIds.has(Number(account))
  const originalCategory = categories.find(
    (item) => item.id === transaction.category,
  )
  const visibleCategories = categories.filter(
    (item) => !item.is_archived && item.category_type === transactionType,
  )
  if (
    originalCategory !== undefined &&
    originalCategory.is_archived &&
    originalCategory.category_type === transactionType &&
    !visibleCategories.some((item) => item.id === originalCategory.id)
  ) {
    visibleCategories.push(originalCategory)
  }

  function handleTypeChange(value: string): void {
    if (bankSynced || refundCategory !== null) return
    if (value !== initialTypeRef.current) {
      categoryDirtyRef.current = true
    }
    setTransactionType(value)
    clearEditFieldError('transaction_type')
    clearEditFieldError('category')
    setCategory((current) => {
      if (current === '') return current
      const selected = categories.find((item) => String(item.id) === current)
      if (selected !== undefined && selected.category_type !== value) return ''
      return current
    })
  }

  function handleAccountChange(value: string): void {
    if (bankSynced) return
    if (value !== initialAccountRef.current) {
      accountDirtyRef.current = true
    }
    setAccount(value)
    clearEditFieldError('account')
    clearEditFieldError('refund_category')
  }

  function handleCategoryChange(value: string): void {
    if (value !== initialCategoryRef.current) {
      categoryDirtyRef.current = true
    }
    setCategory(value)
    clearEditFieldError('category')
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submittingRef.current) return
    if (pending) return
    setSubmitError(null)

    const normalizedAmount = bankSynced
      ? transaction.amount
      : normalizeTransactionAmount(amount)
    const clientErrors = validateEditFields(
      account,
      category,
      transactionType,
      normalizedAmount,
      date,
      accounts,
      categories,
      transaction,
      accountDirtyRef.current,
      categoryDirtyRef.current,
    )
    // A bank may return a previously posted refund to pending status.
    // A note-only edit must leave that classification untouched.
    const refundChanged =
      refundCategory !== transaction.refund_category ||
      account !== String(transaction.account) ||
      date !== transaction.date
    if (
      refundCategory !== null &&
      (isTransfer ||
        transactionType !== 'income' ||
        (refundChanged && (!refundSettled || futureDate)))
    ) {
      clientErrors.refund_category = [
        futureDate
          ? 'A plan cannot be a refund.'
          : 'Choose a settled inflow to record a refund.',
      ]
    }
    if (normalizedAmount === null || Object.keys(clientErrors).length > 0) {
      setFieldErrors(clientErrors)
      return
    }

    setFieldErrors(null)
    const patch = buildEditPatch(
      transaction,
      account,
      category,
      transactionType,
      normalizedAmount,
      date,
      note,
      isTransfer,
      refundCategory,
    )
    if (transaction.is_planned && postPlan) {
      if (date > getLocalToday()) {
        setFieldErrors({ date: ['Enter today or an earlier date to post this plan.'] })
        return
      }
      patch.is_planned = false
    }
    if (Object.keys(patch).length === 0) {
      setSubmitError(NO_CHANGES_MESSAGE)
      return
    }
    submittingRef.current = true
    setPending(true)
    onPendingChange(true)
    try {
      const updated = await updateTransaction(transaction.id, patch)
      if (mountedRef.current) {
        onUpdated(updated, transaction.is_planned)
      }
    } catch (caught) {
      if (!mountedRef.current) return
      if (caught instanceof ApiError && caught.status === 401) {
        clearSession()
        return
      }
      if (caught instanceof ApiError) {
        const backendFields = caught.fieldErrors ?? {}
        const known: FieldErrors = {}
        for (const field of KNOWN_EDIT_FIELDS) {
          const messages = backendFields[field]
          if (messages !== undefined && messages.length > 0) {
            known[field] = [...messages]
          }
        }
        const nonFieldMessage = backendFields.non_field_errors?.[0]
        if (Object.keys(known).length > 0 || nonFieldMessage !== undefined) {
          setFieldErrors(Object.keys(known).length > 0 ? known : null)
          setSubmitError(nonFieldMessage ?? null)
          return
        }
        setSubmitError(userMessage(caught))
        return
      }
      setSubmitError(GENERIC_ERROR_MESSAGE)
    } finally {
      if (mountedRef.current) {
        submittingRef.current = false
        setPending(false)
        onPendingChange(false)
      }
    }
  }

  const accountError = firstCreateError(fieldErrors, 'account')
  const categoryError = firstCreateError(fieldErrors, 'category')
  const typeError = firstCreateError(fieldErrors, 'transaction_type')
  const amountError = firstCreateError(fieldErrors, 'amount')
  const dateError = firstCreateError(fieldErrors, 'date')
  const noteError = firstCreateError(fieldErrors, 'note')
  const isTransferError = firstCreateError(fieldErrors, 'is_transfer')
  const hasFieldErrors =
    accountError !== null ||
    categoryError !== null ||
    typeError !== null ||
    amountError !== null ||
    dateError !== null ||
    noteError !== null ||
    isTransferError !== null ||
    firstCreateError(fieldErrors, 'refund_category') !== null
  const summary = submitError ?? (hasFieldErrors ? FIELD_ERROR_SUMMARY : null)
  const base = `edit-transaction-${transaction.id}`
  const bankDetailsHint = bankSynced ? `${base}-bank-details-hint` : undefined
  const showPlanHint =
    futureDate &&
    !transaction.is_planned &&
    refundCategory === null &&
    date !== transaction.date &&
    dateError === null
  const futureRefund = futureDate && refundCategory !== null
  const dateHint = futureRefund ? `${base}-refund-category-hint` : bankDetailsHint
  const isTransferDescriptionId = `${base}-is-transfer-hint`
  const isTransferDescribedBy =
    isTransferError !== null
      ? `${isTransferDescriptionId} ${base}-is-transfer-error`
      : isTransferDescriptionId

  return (
    <li className="transaction-item transaction-edit">
      <h4 className="edit-label">Edit transaction</h4>
      {pending && (
        <p role="status" className="notice">
          Updating transaction…
        </p>
      )}
      {summary !== null && (
        <div className="error-summary" role="alert">
          {summary}
        </div>
      )}
      <form className="form" onSubmit={handleSubmit} noValidate>
        <div className="form-field">
          <label htmlFor={`${base}-account`}>
            <span className="field-context">Edit transaction </span>
            <span className="field-name">account</span>
          </label>
          <select
            id={`${base}-account`}
            ref={bankSynced ? undefined : firstFieldRef}
            className="select"
            name="account"
            value={account}
            onChange={(event) => {
              handleAccountChange(event.target.value)
            }}
            disabled={pending || bankSynced}
            required={!bankSynced}
            aria-invalid={accountError !== null}
            aria-describedby={
              accountError !== null ? `${base}-account-error` : bankDetailsHint
            }
          >
            {accountOptions.map((item) => (
              <option
                key={item.id}
                value={item.id}
                disabled={refundCategory !== null && item.sync_pending}
              >
                {item.is_archived ? `${item.name} (archived, current)` : item.name}
              </option>
            ))}
          </select>
          {accountError !== null && (
            <ul id={`${base}-account-error`} className="field-errors">
              {fieldErrors?.account?.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="form-field">
          <label htmlFor={`${base}-type`}>
            <span className="field-context">Edit transaction </span>
            <span className="field-name">type</span>
          </label>
          <select
            id={`${base}-type`}
            className="select"
            name="transaction_type"
            value={transactionType}
            onChange={(event) => handleTypeChange(event.target.value)}
            disabled={pending || bankSynced || refundCategory !== null}
            required={!bankSynced}
            aria-invalid={typeError !== null}
            aria-describedby={
              typeError !== null ? `${base}-type-error` : bankDetailsHint
            }
          >
            <option value="income">Income</option>
            <option value="expense">Expense</option>
          </select>
          {typeError !== null && (
            <ul id={`${base}-type-error`} className="field-errors">
              {fieldErrors?.transaction_type?.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="form-field">
          <label htmlFor={`${base}-category`}>
            <span className="field-context">Edit transaction </span>
            <span className="field-name">category</span>
          </label>
          <select
            id={`${base}-category`}
            ref={bankSynced ? firstFieldRef : undefined}
            className="select"
            name="category"
            value={category}
            onChange={(event) => {
              handleCategoryChange(event.target.value)
            }}
            disabled={pending}
            required
            aria-invalid={categoryError !== null}
            aria-describedby={
              categoryError !== null ? `${base}-category-error` : undefined
            }
          >
            <option value="">Select a category</option>
            {visibleCategories.map((item) => (
              <option key={item.id} value={item.id}>
                {item.is_archived ? `${item.name} (archived, current)` : item.name}
              </option>
            ))}
          </select>
          {categoryError !== null && (
            <ul id={`${base}-category-error`} className="field-errors">
              {fieldErrors?.category?.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="form-field">
          <label htmlFor={`${base}-amount`}>
            <span className="field-context">Edit transaction </span>
            <span className="field-name">amount</span>
          </label>
          <input
            id={`${base}-amount`}
            className="input"
            type="text"
            inputMode="decimal"
            name="amount"
            readOnly={bankSynced}
            autoComplete="off"
            value={amount}
            onChange={(event) => {
              if (bankSynced) return
              setAmount(event.target.value)
              clearEditFieldError('amount')
            }}
            disabled={pending}
            required={!bankSynced}
            aria-invalid={amountError !== null}
            aria-describedby={
              amountError !== null ? `${base}-amount-error` : bankDetailsHint
            }
          />
          {bankSynced && (
            <p id={bankDetailsHint} className="field-hint">
              Your bank provides the account, type, amount and date.
            </p>
          )}
          {amountError !== null && (
            <ul id={`${base}-amount-error`} className="field-errors">
              {fieldErrors?.amount?.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="form-field">
          <label htmlFor={`${base}-date`}>
            <span className="field-context">Edit transaction </span>
            <span className="field-name">date</span>
          </label>
          <input
            id={`${base}-date`}
            className="input"
            type="date"
            name="date"
            value={date}
            onChange={(event) => {
              if (bankSynced) return
              setDate(event.target.value)
              setPostPlan(false)
              clearEditFieldError('date')
              clearEditFieldError('refund_category')
            }}
            disabled={pending}
            readOnly={bankSynced}
            required={!bankSynced}
            aria-invalid={dateError !== null || futureRefund}
            aria-describedby={
              dateError !== null
                ? `${base}-date-error`
                : showPlanHint
                  ? `${base}-plan-hint`
                  : dateHint
            }
          />
          {showPlanHint && <FuturePlanHint id={`${base}-plan-hint`} />}
          {dateError !== null && (
            <ul id={`${base}-date-error`} className="field-errors">
              {fieldErrors?.date?.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        {transaction.is_planned && (
          <PlanPosting
            id={`${base}-post-hint`}
            canPost={isStrictDate(date) && date <= today}
            checked={postPlan}
            pending={pending}
            onChange={setPostPlan}
          />
        )}
        <div className="form-field">
          <label htmlFor={`${base}-note`}>
            <span className="field-context">Edit transaction </span>
            <span className="field-name">note</span>
          </label>
          <input
            id={`${base}-note`}
            className="input"
            type="text"
            name="note"
            autoComplete="off"
            value={note}
            onChange={(event) => {
              setNote(event.target.value)
              clearEditFieldError('note')
            }}
            disabled={pending}
            aria-invalid={noteError !== null}
            aria-describedby={
              noteError !== null ? `${base}-note-error` : undefined
            }
          />
          {noteError !== null && (
            <ul id={`${base}-note-error`} className="field-errors">
              {fieldErrors?.note?.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        {transaction.transaction_type === 'income' && transactionType === 'income' && (
          <RefundCategoryField
            id={`${base}-refund-category`}
            categories={categories}
            value={refundCategory}
            onChange={(value) => {
              setRefundCategory(value)
              clearEditFieldError('refund_category')
            }}
            settled={refundSettled}
            futureDate={futureDate}
            pending={pending}
            transfer={isTransfer}
            errors={fieldErrors?.refund_category}
          />
        )}
        <div className="form-field">
          <label htmlFor={`${base}-is-transfer`}>
            <input
              id={`${base}-is-transfer`}
              type="checkbox"
              name="is_transfer"
              checked={isTransfer}
              onChange={(event) => {
                setIsTransfer(event.target.checked)
                clearEditFieldError('is_transfer')
              }}
              disabled={pending || transferLocked || refundCategory !== null}
              aria-invalid={isTransferError !== null}
              aria-describedby={isTransferDescribedBy}
            />{' '}
            {TRANSFER_LABEL}
          </label>
          <p id={isTransferDescriptionId} className="field-hint">
            {transferLocked
              ? TRANSFER_LOCKED_HINT
              : refundCategory !== null
                ? 'Choose “No refund” to mark a transfer.'
                : TRANSFER_HINT}
          </p>
          {isTransferError !== null && (
            <ul id={`${base}-is-transfer-error`} className="field-errors">
              {fieldErrors?.is_transfer?.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="transaction-edit-actions">
          <button type="submit" className="btn" disabled={pending}>
            {pending
              ? 'Updating transaction…'
              : postPlan
                ? 'Save and post'
                : 'Save changes'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={onCancel}
            disabled={pending}
          >
            Cancel
          </button>
        </div>
      </form>
    </li>
  )
}

function CreateTransactionForm({
  accounts,
  categories,
  pending,
  setPending,
  setupLoaded,
  setupPending,
  setupRefreshing,
  onSetupPendingChange,
  onSetupAdded,
  onCreated,
  submitLocked,
}: {
  accounts: Account[]
  categories: Category[]
  pending: boolean
  setPending: (saving: boolean) => void
  setupLoaded: boolean
  setupPending: boolean
  setupRefreshing: boolean
  onSetupPendingChange: (pending: boolean) => void
  onSetupAdded: (created: Account | Category) => void
  onCreated: (message: string) => void
  submitLocked: boolean
}) {
  const { clearSession } = useAuth()
  const [account, setAccount] = useState('')
  const [category, setCategory] = useState('')
  const [transactionType, setTransactionType] =
    useState<TransactionType>('expense')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(() => getLocalToday())
  const [note, setNote] = useState('')
  const [fieldErrors, setFieldErrors] = useState<FieldErrors | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const initialJump = useRef(window.location.hash === '#transaction-create-heading')
  const nextField = useRef<string | null>(null)
  const mountedRef = useRef(true)
  const submittingRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!setupLoaded) return
    if (initialJump.current) {
      initialJump.current = false
      // WebKit can leave focus on the shared main landmark after a tap.
      // Respect anyone who has already moved to a control while setup loaded.
      const active = document.activeElement
      if (active === document.body || active?.id === 'main') {
        const heading = document.getElementById('transaction-create-heading')
        heading?.focus()
        heading?.scrollIntoView?.({ block: 'start' })
      }
    }
    if (nextField.current) {
      document.getElementById(nextField.current)?.focus()
      nextField.current = null
    }
  }, [setupLoaded, accounts, categories])

  function clearCreateFieldError(field: string): void {
    setFieldErrors((current) => {
      if (current === null || current[field] === undefined) return current
      const next = { ...current }
      delete next[field]
      return next
    })
  }

  const activeAccounts = accounts.filter((item) => !item.is_archived)
  const visibleCategories = categories.filter(
    (item) => !item.is_archived && item.category_type === transactionType,
  )

  function handleTypeChange(value: string): void {
    if (setupPending) return
    const next = value as TransactionType
    setTransactionType(next)
    clearCreateFieldError('transaction_type')
    clearCreateFieldError('category')
    setCategory((current) => {
      if (current === '') return current
      const selected = categories.find((item) => String(item.id) === current)
      if (selected !== undefined && selected.category_type !== next) return ''
      return current
    })
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitLocked) return
    if (submittingRef.current) return
    if (pending) return
    setSubmitError(null)

    const normalizedAmount = normalizeTransactionAmount(amount)
    const clientErrors = validateCreateFields(
      account,
      category,
      transactionType,
      normalizedAmount,
      date,
      accounts,
      categories,
    )
    if (normalizedAmount === null || Object.keys(clientErrors).length > 0) {
      setFieldErrors(clientErrors)
      return
    }

    setFieldErrors(null)
    submittingRef.current = true
    setPending(true)
    try {
      const saved = await createTransaction({
        account: Number(account),
        category: Number(category),
        transaction_type: transactionType as TransactionType,
        amount: normalizedAmount,
        date,
        note,
      })
      if (mountedRef.current) {
        setAccount('')
        setCategory('')
        setTransactionType('expense')
        setAmount('')
        setDate(getLocalToday())
        setNote('')
        // A failed list refresh must not erase confirmation of a successful write.
        onCreated(saved.is_planned ? PLAN_SAVED_MESSAGE : 'Transaction created.')
      }
    } catch (caught) {
      if (!mountedRef.current) return
      if (caught instanceof ApiError && caught.status === 401) {
        clearSession()
        return
      }
      if (caught instanceof ApiError) {
        const backendFields = caught.fieldErrors ?? {}
        const known: FieldErrors = {}
        for (const field of KNOWN_CREATE_FIELDS) {
          const messages = backendFields[field]
          if (messages !== undefined && messages.length > 0) {
            known[field] = [...messages]
          }
        }
        const nonFieldMessage = backendFields.non_field_errors?.[0]
        if (Object.keys(known).length > 0 || nonFieldMessage !== undefined) {
          setFieldErrors(Object.keys(known).length > 0 ? known : null)
          setSubmitError(nonFieldMessage ?? null)
          return
        }
        setSubmitError(userMessage(caught))
        return
      }
      setSubmitError(GENERIC_ERROR_MESSAGE)
    } finally {
      if (mountedRef.current) {
        submittingRef.current = false
        setPending(false)
      }
    }
  }

  const accountError = firstCreateError(fieldErrors, 'account')
  const categoryError = firstCreateError(fieldErrors, 'category')
  const typeError = firstCreateError(fieldErrors, 'transaction_type')
  const amountError = firstCreateError(fieldErrors, 'amount')
  const dateError = firstCreateError(fieldErrors, 'date')
  const noteError = firstCreateError(fieldErrors, 'note')
  const hasFieldErrors =
    accountError !== null ||
    categoryError !== null ||
    typeError !== null ||
    amountError !== null ||
    dateError !== null ||
    noteError !== null
  const summary = submitError ?? (hasFieldErrors ? FIELD_ERROR_SUMMARY : null)
  const showPlanHint =
    dateError === null && isStrictDate(date) && date > getLocalToday()

  function handleSetupAdded(item: Account | Category) {
    const nextAccount = 'account_type' in item
      ? String(item.id)
      : account || (activeAccounts.length === 1 ? String(activeAccounts[0].id) : '')
    const nextCategory = 'category_type' in item
      ? String(item.id)
      : category || (visibleCategories.length === 1 ? String(visibleCategories[0].id) : '')
    setAccount(nextAccount)
    setCategory(nextCategory)
    if (nextAccount) clearCreateFieldError('account')
    if (nextCategory) clearCreateFieldError('category')
    if (!nextAccount) nextField.current = 'create-transaction-account'
    else if (!nextCategory) {
      nextField.current = visibleCategories.length ? 'create-transaction-category' : 'setup-category-name'
    } else nextField.current = 'create-transaction-amount'
    onSetupAdded(item)
  }

  const hasActiveAccounts = activeAccounts.length > 0
  const hasVisibleCategories = visibleCategories.length > 0
  const submitDisabled =
    pending || submitLocked || !hasActiveAccounts || !hasVisibleCategories

  return (
    <section
      className="transaction-create transactions-create"
      aria-labelledby="transaction-create-heading"
    >
      <h3 id="transaction-create-heading" tabIndex={-1}>
        Add transaction
      </h3>
      {pending && (
        <p role="status" className="notice">
          Creating transaction…
        </p>
      )}
      {summary !== null && (
        <div className="error-summary" role="alert">
          {summary}
        </div>
      )}
      {setupLoaded && (!hasActiveAccounts || !hasVisibleCategories) && (
        <TransactionSetup
          key={hasActiveAccounts ? transactionType : 'account'}
          accountNeeded={!hasActiveAccounts}
          categoryType={transactionType}
          categories={categories}
          locked={submitLocked || setupRefreshing || pending}
          pending={setupPending}
          onPendingChange={onSetupPendingChange}
          onAdded={handleSetupAdded}
        />
      )}
      <form className="form" onSubmit={handleSubmit} noValidate>
        <div className="form-field">
          <label htmlFor="create-transaction-account">
            <span className="transactions-visually-hidden">New transaction</span>{' '}
            <span className="field-name">account</span>
          </label>
          <select
            id="create-transaction-account"
            className="select"
            name="account"
            value={account}
            onChange={(event) => {
              setAccount(event.target.value)
              clearCreateFieldError('account')
            }}
            disabled={pending || setupPending}
            required
            aria-invalid={accountError !== null}
            aria-describedby={
              accountError !== null
                ? 'create-transaction-account-error'
                : undefined
            }
          >
            <option value="">Select an account</option>
            {activeAccounts.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          {accountError !== null && (
            <ul id="create-transaction-account-error" className="field-errors">
              {fieldErrors?.account?.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="form-field">
          <label htmlFor="create-transaction-type">
            <span className="transactions-visually-hidden">New transaction</span>{' '}
            <span className="field-name">type</span>
          </label>
          <select
            id="create-transaction-type"
            className="select"
            name="transaction_type"
            value={transactionType}
            onChange={(event) => handleTypeChange(event.target.value)}
            disabled={pending || setupPending}
            required
            aria-invalid={typeError !== null}
            aria-describedby={
              typeError !== null ? 'create-transaction-type-error' : undefined
            }
          >
            <option value="income">Income</option>
            <option value="expense">Expense</option>
          </select>
          {typeError !== null && (
            <ul id="create-transaction-type-error" className="field-errors">
              {fieldErrors?.transaction_type?.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="form-field">
          <label htmlFor="create-transaction-category">
            <span className="transactions-visually-hidden">New transaction</span>{' '}
            <span className="field-name">category</span>
          </label>
          <select
            id="create-transaction-category"
            className="select"
            name="category"
            value={category}
            onChange={(event) => {
              setCategory(event.target.value)
              clearCreateFieldError('category')
            }}
            disabled={pending || setupPending}
            required
            aria-invalid={categoryError !== null}
            aria-describedby={
              categoryError !== null
                ? 'create-transaction-category-error'
                : undefined
            }
          >
            <option value="">Select a category</option>
            {visibleCategories.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          {categoryError !== null && (
            <ul id="create-transaction-category-error" className="field-errors">
              {fieldErrors?.category?.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="form-field">
          <label htmlFor="create-transaction-amount">Amount</label>
          <input
            id="create-transaction-amount"
            className="input"
            type="text"
            inputMode="decimal"
            name="amount"
            autoComplete="off"
            value={amount}
            onChange={(event) => {
              setAmount(event.target.value)
              clearCreateFieldError('amount')
            }}
            disabled={pending}
            required
            aria-invalid={amountError !== null}
            aria-describedby={
              amountError !== null
                ? 'create-transaction-amount-error'
                : undefined
            }
          />
          {amountError !== null && (
            <ul id="create-transaction-amount-error" className="field-errors">
              {fieldErrors?.amount?.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="form-field">
          <label htmlFor="create-transaction-date">Date</label>
          <input
            id="create-transaction-date"
            className="input"
            type="date"
            name="date"
            value={date}
            onChange={(event) => {
              setDate(event.target.value)
              clearCreateFieldError('date')
            }}
            disabled={pending}
            required
            aria-invalid={dateError !== null}
            aria-describedby={
              dateError !== null
                ? 'create-transaction-date-error'
                : showPlanHint
                  ? 'create-transaction-plan-hint'
                  : undefined
            }
          />
          {showPlanHint && <FuturePlanHint id="create-transaction-plan-hint" />}
          {dateError !== null && (
            <ul id="create-transaction-date-error" className="field-errors">
              {fieldErrors?.date?.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="form-field">
          <label htmlFor="create-transaction-note">Note</label>
          <input
            id="create-transaction-note"
            className="input"
            type="text"
            name="note"
            autoComplete="off"
            value={note}
            onChange={(event) => {
              setNote(event.target.value)
              clearCreateFieldError('note')
            }}
            disabled={pending}
            aria-invalid={noteError !== null}
            aria-describedby={
              noteError !== null ? 'create-transaction-note-error' : undefined
            }
          />
          {noteError !== null && (
            <ul id="create-transaction-note-error" className="field-errors">
              {fieldErrors?.note?.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <button type="submit" className="btn" disabled={submitDisabled}>
          {pending ? 'Creating transaction…' : 'Create transaction'}
        </button>
      </form>
    </section>
  )
}

export function TransactionsScreen() {
  const [createPending, setCreatePending] = useState(false)
  const { clearSession } = useAuth()
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<TransactionsState>({ status: 'loading' })
  const [accounts, setAccounts] = useState<Account[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [draft, setDraft] = useState<FilterDraft>(EMPTY_DRAFT)
  const [dateError, setDateError] = useState<string | null>(null)
  const compact = useSyncExternalStore(subscribeToLedgerWidth, isCompactLedger)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [searchDraft, setSearchDraft] = useState('')
  const [searchError, setSearchError] = useState<string | null>(null)
  const [filters, setFilters] = useState<TransactionFilters>({})
  const [editingId, setEditingId] = useState<number | null>(null)
  const [updateNotice, setUpdateNotice] = useState<string | null>(null)
  const [createdCount, setCreatedCount] = useState(0)
  const [creationNotice, setCreationNotice] = useState<string | null>(null)
  const creationStatus = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (createdCount > 0) {
      creationStatus.current?.focus()
      creationStatus.current?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [createdCount])
  const [editPending, setEditPending] = useState(false)
  const [deletingId, setDeletingId] = useState<number | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const [setupPending, setSetupPending] = useState(false)
  const metaPromiseRef = useRef<Promise<[Account[], Category[]]> | null>(null)
  const requestSeqRef = useRef(0)
  const mountedRef = useRef(true)
  const filtersRef = useRef<TransactionFilters>({})
  const editingIdRef = useRef<number | null>(null)
  const stateRef = useRef<TransactionsState>({ status: 'loading' })
  type ReturnFocusTarget =
    | { kind: 'edit'; id: number }
    | { kind: 'delete'; id: number }
    | { kind: 'heading' }
  const returnFocusRef = useRef<ReturnFocusTarget | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    filtersRef.current = filters
  }, [filters])
  useEffect(() => {
    editingIdRef.current = editingId
  }, [editingId])
  useEffect(() => {
    stateRef.current = state
  }, [state])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (
      editingId === null &&
      deletingId === null &&
      returnFocusRef.current !== null
    ) {
      const target = returnFocusRef.current
      returnFocusRef.current = null
      if (target.kind === 'heading') {
        headingRef.current?.focus()
        return
      }
      // Native id keeps focus lookup independent of the visible label copy,
      // which now includes record context and can change freely.
      const element = document.getElementById(
        `transaction-${target.kind}-${target.id}`,
      )
      if (element instanceof HTMLElement) {
        element.focus()
        // The compact action strip closes when the editor unmounts.
        if (document.activeElement !== element) {
          document.getElementById(`transaction-actions-${target.id}`)?.focus()
        }
      }
    }
  }, [editingId, deletingId])

  useEffect(() => {
    let cancelled = false
    const seq = requestSeqRef.current + 1
    requestSeqRef.current = seq
    let metaPromise = metaPromiseRef.current
    if (metaPromise === null) {
      const created = Promise.all([fetchAccounts(), fetchCategories()])
      metaPromiseRef.current = created
      void created.catch(() => {
        if (metaPromiseRef.current === created) {
          metaPromiseRef.current = null
        }
      })
      metaPromise = created
    }
    void Promise.all([fetchTransactions(filters), metaPromise])
      .then(([transactions, meta]) => {
        if (cancelled || !mountedRef.current || seq !== requestSeqRef.current) {
          return
        }
        const [loadedAccounts, loadedCategories] = meta
        setAccounts(loadedAccounts)
        setCategories(loadedCategories)
        setState({ status: 'ready', transactions })
        setRefreshing(false)
        const currentEditingId = editingIdRef.current
        if (
          currentEditingId !== null &&
          !transactions.some((item) => item.id === currentEditingId)
        ) {
          editingIdRef.current = null
          setEditingId(null)
          setEditPending(false)
        }
      })
      .catch((error: unknown) => {
        if (cancelled || !mountedRef.current || seq !== requestSeqRef.current) {
          return
        }
        if (error instanceof ApiError && error.status === 401) {
          clearSession()
          return
        }
        setRefreshing(false)
        setUpdateNotice(null)
        setState({
          status: 'error',
          message:
            error instanceof ApiError ? userMessage(error) : GENERIC_ERROR_MESSAGE,
        })
      })
    return () => {
      cancelled = true
    }
  }, [attempt, filters, clearSession])

  function handleDraftChange(patch: Partial<FilterDraft>): void {
    const nextDraft = { ...draft, ...patch }
    setDraft(nextDraft)
    setCreationNotice(null)
    if (nextDraft.start !== '' && !isStrictDate(nextDraft.start)) return
    if (nextDraft.end !== '' && !isStrictDate(nextDraft.end)) return

    const next: TransactionFilters = {}
    if (nextDraft.account !== '') next.account = Number(nextDraft.account)
    if (nextDraft.category !== '') next.category = Number(nextDraft.category)
    if (nextDraft.type !== '') {
      next.transaction_type = nextDraft.type as TransactionType
    }
    if (nextDraft.start !== '') next.start_date = nextDraft.start
    if (nextDraft.end !== '') next.end_date = nextDraft.end
    // Live filter edits reuse the last applied search, never an unsaved draft.
    if (filtersRef.current.search !== undefined) {
      next.search = filtersRef.current.search
    }

    if (
      next.start_date !== undefined &&
      next.end_date !== undefined &&
      next.start_date > next.end_date
    ) {
      setDateError(REVERSED_RANGE_MESSAGE)
      return
    }
    setDateError(null)
    setUpdateNotice(null)
    if (stateRef.current.status === 'ready') {
      setRefreshing(true)
    } else {
      setState({ status: 'loading' })
    }
    filtersRef.current = next
    setFilters(next)
  }

  function handleSearchSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    if (searchDisabled) return
    setCreationNotice(null)
    const trimmed = searchDraft.trim()
    if (trimmed !== '') {
      const validation = validateTransactionSearch(trimmed)
      if (validation !== null) {
        setSearchError(
          validation === 'too_long' ? SEARCH_LIMIT_MESSAGE : SEARCH_INVALID_MESSAGE,
        )
        return
      }
    }
    setSearchError(null)
    const nextSearch = trimmed === '' ? undefined : trimmed
    if (nextSearch === filtersRef.current.search) return
    setUpdateNotice(null)
    if (stateRef.current.status === 'ready') {
      setRefreshing(true)
    } else {
      setState({ status: 'loading' })
    }
    const next: TransactionFilters = { ...filtersRef.current }
    if (nextSearch === undefined) {
      delete next.search
    } else {
      next.search = nextSearch
    }
    filtersRef.current = next
    setFilters(next)
  }

  function handleClearFilters(): void {
    if (filtersLocked) return
    searchInputRef.current?.focus()
    setDraft(EMPTY_DRAFT)
    setCreationNotice(null)
    setDateError(null)
    setSearchDraft('')
    setSearchError(null)
    setUpdateNotice(null)
    if (stateRef.current.status === 'ready') {
      setRefreshing(true)
    } else {
      setState({ status: 'loading' })
    }
    filtersRef.current = {}
    setFilters({})
  }

  const handleRetry = useCallback(() => {
    setUpdateNotice(null)
    if (stateRef.current.status === 'ready') {
      setRefreshing(true)
    } else {
      setState({ status: 'loading' })
    }
    setAttempt((current) => current + 1)
  }, [])

  function handleSetupAdded(item: Account | Category) {
    const nextAccounts = 'account_type' in item ? [...accounts, item] : accounts
    const nextCategories = 'category_type' in item ? [...categories, item] : categories
    // Filters and transaction refreshes reuse this metadata snapshot.
    metaPromiseRef.current = Promise.resolve([nextAccounts, nextCategories])
    setAccounts(nextAccounts)
    setCategories(nextCategories)
  }

  const handleTransactionCreated = useCallback((message: string) => {
    setCreationNotice(message)
    setCreatedCount((count) => count + 1)
    setUpdateNotice(null)
    if (stateRef.current.status === 'ready') {
      setRefreshing(true)
    }
    requestSeqRef.current += 1
    resetTransactionsRequest()
    setAttempt((current) => current + 1)
  }, [])

  const handleEditOpen = useCallback((id: number) => {
    setEditingId(id)
    setCreationNotice(null)
  }, [])

  const handleEditCancel = useCallback((id: number) => {
    returnFocusRef.current = { kind: 'edit', id }
    setEditingId(null)
    setEditPending(false)
  }, [])

  const handleEditPendingChange = useCallback((pending: boolean) => {
    setEditPending(pending)
  }, [])

  const handleDeleteOpen = useCallback((id: number) => {
    setDeletingId(id)
    setCreationNotice(null)
  }, [])

  const handleDeleteCancel = useCallback((id: number) => {
    returnFocusRef.current = { kind: 'delete', id }
    setDeletingId(null)
    setDeletePending(false)
  }, [])

  const handleDeletePendingChange = useCallback((pending: boolean) => {
    setDeletePending(pending)
  }, [])

  const handleDeleteDeleted = useCallback((id: number) => {
    setState((current) => {
      if (current.status !== 'ready') return current
      return {
        status: 'ready',
        transactions: current.transactions.filter((item) => item.id !== id),
      }
    })
    setDeletingId(null)
    setDeletePending(false)
    returnFocusRef.current = { kind: 'heading' }
    setUpdateNotice('Transaction deleted.')
  }, [])

  const handleEditUpdated = useCallback((updated: Transaction, wasPlanned: boolean) => {
    const notice = updated.is_planned
      ? PLAN_SAVED_MESSAGE
      : wasPlanned
        ? 'Transaction posted.'
        : 'Transaction updated.'
    const currentFilters = filtersRef.current
    if (currentFilters.search !== undefined) {
      // The browser cannot reproduce the database's collation, so let the
      // server decide membership by refetching the applied query instead of
      // guessing whether the edited row still matches. Focus moves to the
      // stable heading because the row may change or disappear.
      setEditingId(null)
      setEditPending(false)
      returnFocusRef.current = { kind: 'heading' }
      setUpdateNotice(notice)
      if (stateRef.current.status === 'ready') {
        setRefreshing(true)
      }
      requestSeqRef.current += 1
      resetTransactionsRequest()
      setAttempt((current) => current + 1)
      return
    }
    const matches = transactionMatchesFilters(updated, currentFilters)
    setState((current) => {
      if (current.status !== 'ready') return current
      if (!matches) {
        return {
          status: 'ready',
          transactions: current.transactions.filter(
            (item) => item.id !== updated.id,
          ),
        }
      }
      return {
        status: 'ready',
        transactions: replaceTransaction(current.transactions, updated),
      }
    })
    setEditingId(null)
    setEditPending(false)
    returnFocusRef.current = matches
      ? { kind: 'edit', id: updated.id }
      : { kind: 'heading' }
    setUpdateNotice(notice)
  }, [])

  const accountById = new Map(accounts.map((account) => [account.id, account]))
  const syncPendingAccountIds = new Set(
    accounts
      .filter((account) => account.sync_pending)
      .map((account) => account.id),
  )
  const categoryById = new Map(
    categories.map((category) => [category.id, category]),
  )
  const hasSyncedTransactions =
    state.status === 'ready' &&
    state.transactions.some((transaction) => transaction.source === 'plaid')
  const filtersLocked =
    setupPending || editPending || editingId !== null || deletePending || deletingId !== null
  const rowLocked = filtersLocked || refreshing
  // Invalid dates keep the last valid filters active, even when the user
  // changes accounts. Wait for a valid range before searching or exporting.
  const draftDateInvalid =
    dateError !== null ||
    (draft.start !== '' && !isStrictDate(draft.start)) ||
    (draft.end !== '' && !isStrictDate(draft.end))
  const searchDisabled = filtersLocked || draftDateInvalid
  const unappliedSearch = searchDraft.trim() !== (filters.search ?? '')
  const exportDisabled =
    rowLocked ||
    unappliedSearch ||
    draftDateInvalid ||
    state.status !== 'ready' ||
    state.transactions.length === 0

  function handleExportCsv(): void {
    if (exportDisabled) return
    if (state.status !== 'ready') return
    setExportError(null)
    let objectUrl: string | null = null
    let anchor: HTMLAnchorElement | null = null
    try {
      const csv = transactionsToCsv(state.transactions, accounts, categories)
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
      objectUrl = URL.createObjectURL(blob)
      anchor = document.createElement('a')
      anchor.href = objectUrl
      anchor.download = CSV_FILENAME
      document.body.appendChild(anchor)
      anchor.click()
    } catch {
      setExportError(EXPORT_FAILURE_MESSAGE)
    } finally {
      if (anchor !== null) anchor.remove()
      if (objectUrl !== null) {
        // Give the browser one task to start the native download before the
        // object URL is revoked. The browser alone decides whether a file is
        // written to disk, so no saved-to-disk claim is made.
        const url = objectUrl
        window.setTimeout(() => {
          URL.revokeObjectURL(url)
        }, 0)
      }
    }
  }
  const searchApplied = filters.search !== undefined
  const filterCount = Object.values(draft).filter(Boolean).length
  const showFilters = filtersOpen || draftDateInvalid
  const typeFilter = (
    <SegmentedControl
      options={TYPE_FILTER_OPTIONS}
      value={draft.type}
      onValueChange={(value) => handleDraftChange({ type: value })}
      label="Transaction type"
      disabled={filtersLocked}
    />
  )
  const hasQueryContext = filterCount > 0 || searchApplied
  const clearAllVisible = hasQueryContext || searchDraft.trim() !== ''

  return (
    <div className="screen ledger">
      <header className="page-heading transactions-header">
        <h2 ref={headingRef} tabIndex={-1}>
          Transactions
        </h2>
        <div className="transactions-header-actions">
          <button
            type="button"
            className="btn btn-secondary transactions-export"
            title="Export CSV"
            aria-label="Export CSV"
            onClick={handleExportCsv}
            disabled={exportDisabled}
            aria-describedby="transactions-export-hint"
          >
            <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20">
              <path d="M10 2v11m-4-4 4 4 4-4M3 14v3h14v-3" />
            </svg>
            <span>Export CSV</span>
          </button>
          <a
            className="btn transactions-add"
            href="#transaction-create-heading"
            aria-label="Add transaction"
            data-entry-trigger="transaction-create-heading"
          >
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
              <path d="M8 2v12M2 8h12" />
            </svg>
            <span>Add<span> transaction</span></span>
          </a>
        </div>
      </header>
      <p
        id="transactions-export-hint"
        className={unappliedSearch ? 'field-hint transactions-export-hint' : 'transactions-visually-hidden'}
      >
        {unappliedSearch && 'Apply your search before exporting. '}
        CSV includes only the results shown. Keep it private.
      </p>
      {exportError !== null && (
        <div className="error-summary" role="alert">
          {exportError}
        </div>
      )}
      {creationNotice && (
        <p ref={creationStatus} tabIndex={-1} role="status" className="notice transaction-created">
          {creationNotice}
        </p>
      )}
      <section
        className="transactions-history sheet"
        aria-label="Transaction history"
      >
        {state.status === 'ready' && state.transactions.length > 0 && (
          <ResultSummary
            hasSyncedTransactions={hasSyncedTransactions}
            transactions={state.transactions}
            syncPendingAccountIds={syncPendingAccountIds}
          />
        )}
        <section
          className="transaction-filters transactions-toolbar"
          aria-describedby={
            editingId !== null || deletingId !== null
              ? 'transactions-filters-locked-hint'
              : undefined
          }
        >
          {editingId !== null && (
            <p id="transactions-filters-locked-hint" className="notice">
              Finish or cancel your edit to change filters.
            </p>
          )}
          {editingId === null && deletingId !== null && (
            <p id="transactions-filters-locked-hint" className="notice">
              Finish or cancel your deletion to change filters.
            </p>
          )}
          <div className="transactions-tools">
            <form
              className="transaction-search"
              onSubmit={handleSearchSubmit}
              noValidate
            >
              <label className="transactions-visually-hidden" htmlFor="transactions-search">
                Search
              </label>
              <input
                ref={searchInputRef}
                id="transactions-search"
                className="input"
                type="search"
                name="search"
                autoComplete="off"
                placeholder={
                  compact ? 'Search' : 'Search notes and bank descriptions'
                }
                value={searchDraft}
                onChange={(event) => {
                  setSearchDraft(event.target.value)
                  if (searchError !== null) setSearchError(null)
                }}
                disabled={filtersLocked}
                aria-invalid={searchError !== null}
                aria-describedby={
                  searchError !== null ? SEARCH_ERROR_ID : SEARCH_HINT_ID
                }
              />
              <button
                type="submit"
                className="btn transactions-search-submit"
                disabled={searchDisabled}
              >
                <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20">
                  <circle cx="8.5" cy="8.5" r="6" /><path d="m13 13 4.5 4.5" />
                </svg>
                <span className="transactions-visually-hidden">Search</span>
              </button>
              <span id={SEARCH_HINT_ID} className="transactions-visually-hidden">
                {SEARCH_HINT}
              </span>
              {searchError !== null && (
                <ul id={SEARCH_ERROR_ID} className="field-errors" role="alert">
                  <li>{searchError}</li>
                </ul>
              )}
            </form>
            {!compact && <div className="transactions-type">{typeFilter}</div>}
            <button
              type="button"
              className="btn btn-secondary transactions-filter-toggle"
              aria-expanded={showFilters}
              aria-controls="transactions-advanced"
              aria-label={filterCount > 0 ? `Filters, ${filterCount} active` : 'Filters'}
              aria-describedby={dateError ? 'transactions-end-date-error' : undefined}
              onClick={() => setFiltersOpen(!filtersOpen)}
              disabled={filtersLocked || draftDateInvalid}
            >
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
                <path d="M2 5h3m3 0h6M2 11h6m3 0h3" />
                <circle cx="6.5" cy="5" r="1.5" />
                <circle cx="9.5" cy="11" r="1.5" />
              </svg>
              <span className="filter-label">Filters</span>
              {filterCount > 0 && (
                <span className="transactions-filter-count">{filterCount}</span>
              )}
              <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12">
                <path d="m2 4 4 4 4-4" />
              </svg>
            </button>
            {clearAllVisible && (
              <button
                type="button"
                className="btn transactions-clear-filters"
                onClick={handleClearFilters}
                disabled={filtersLocked}
              >
                Clear all filters
              </button>
            )}
          </div>
          <div
            id="transactions-advanced"
            className="transactions-advanced"
            hidden={!showFilters}
          >
            <div className="form-field">
              <label htmlFor="transactions-account">Account</label>
              <select
                id="transactions-account"
                className="select"
                name="account"
                value={draft.account}
                onChange={(event) => handleDraftChange({ account: event.target.value })}
                disabled={filtersLocked}
              >
                <option value="">All</option>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="transactions-category">Category</label>
              <select
                id="transactions-category"
                className="select"
                name="category"
                value={draft.category}
                onChange={(event) =>
                  handleDraftChange({ category: event.target.value })
                }
                disabled={filtersLocked}
              >
                <option value="">All</option>
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </select>
            </div>
            {compact && (
              <div className="form-field transactions-type">
                <label aria-hidden="true">Transaction type</label>
                {typeFilter}
              </div>
            )}
            <div className="form-field">
              <label htmlFor="transactions-start">Start date</label>
              <input
                id="transactions-start"
                className="input"
                type="date"
                name="start_date"
                value={draft.start}
                onChange={(event) => handleDraftChange({ start: event.target.value })}
                disabled={filtersLocked}
              />
            </div>
            <div className="form-field">
              <label htmlFor="transactions-end">End date</label>
              <input
                id="transactions-end"
                className="input"
                type="date"
                name="end_date"
                value={draft.end}
                onChange={(event) => handleDraftChange({ end: event.target.value })}
                disabled={filtersLocked}
                aria-invalid={dateError !== null}
                aria-describedby={
                  dateError !== null ? 'transactions-end-date-error' : undefined
                }
              />
              {dateError !== null && (
                <p id="transactions-end-date-error" className="field-errors" role="alert">
                  {dateError}
                </p>
              )}
            </div>
          </div>
        </section>
        {state.status === 'loading' && (
          <p role="status" className="transactions-status">
            Loading your transactions…
          </p>
        )}
        {refreshing && state.status === 'ready' && (
          <p role="status" className="transactions-status">
            Updating results…
          </p>
        )}
        {state.status === 'error' && (
          <div className="error-summary transactions-error" role="alert">
            <p>{state.message}</p>
            <button type="button" className="btn" onClick={handleRetry}>
              Retry
            </button>
          </div>
        )}
        {updateNotice !== null && state.status === 'ready' && (
          <p role="status" className="notice">
            {updateNotice}
          </p>
        )}
        {state.status === 'ready' &&
          (state.transactions.length === 0 ? (
            hasQueryContext ? (
              <p className="empty-state transactions-empty">
                No matches for these filters. Try clearing or changing a filter.
              </p>
            ) : (
              <p className="empty-state transactions-empty">
                No transactions yet. Transactions you add will appear here.
              </p>
            )
          ) : (
            <div className="transaction-list transactions-list">
              {groupByMonth(state.transactions).map((group, index) => (
                <section
                  key={`${group.month}-${index}`}
                  className="transactions-month"
                  aria-labelledby={`transactions-month-${index}`}
                >
                  <div className="ledger-period">
                    <h3 id={`transactions-month-${index}`}>
                      {formatMonthLabel(group.month)}
                    </h3>
                    <p className="transactions-month-subtotal">
                      {monthSubtotal(group.rows, syncPendingAccountIds)}
                    </p>
                  </div>
                  <ul>
                    {group.rows.map((transaction) =>
                      editingId === transaction.id ? (
                        <EditTransactionForm
                          key={transaction.id}
                          transaction={transaction}
                          accounts={accounts}
                          categories={categories}
                          syncPendingAccountIds={syncPendingAccountIds}
                          onCancel={() => handleEditCancel(transaction.id)}
                          onUpdated={handleEditUpdated}
                          onPendingChange={handleEditPendingChange}
                        />
                      ) : deletingId === transaction.id ? (
                        <DeleteTransactionConfirm
                          key={transaction.id}
                          transaction={transaction}
                          accountName={accountById.get(transaction.account)?.name}
                          categoryName={categoryById.get(reportingCategory(transaction))?.name}
                          onCancel={() => handleDeleteCancel(transaction.id)}
                          onDeleted={handleDeleteDeleted}
                          onPendingChange={handleDeletePendingChange}
                        />
                      ) : (
                        <TransactionItem
                          key={transaction.id}
                          transaction={transaction}
                          accountById={accountById}
                          categoryById={categoryById}
                          editDisabled={rowLocked}
                          deleteDisabled={rowLocked}
                          onEdit={() => handleEditOpen(transaction.id)}
                          onDelete={() => handleDeleteOpen(transaction.id)}
                        />
                      ),
                    )}
                  </ul>
                </section>
              ))}
            </div>
          ))}
      </section>
      <EntrySheet
        headingId="transaction-create-heading"
        label="Add transaction"
        busy={createPending || setupPending}
        completeKey={createdCount}
      >
        <CreateTransactionForm
          pending={createPending}
          setPending={setCreatePending}
          accounts={accounts}
          categories={categories}
          setupLoaded={state.status === 'ready'}
          setupPending={setupPending}
          setupRefreshing={refreshing}
          onSetupPendingChange={setSetupPending}
          onSetupAdded={handleSetupAdded}
          onCreated={handleTransactionCreated}
          submitLocked={filtersLocked}
        />
      </EntrySheet>
    </div>
  )
}
