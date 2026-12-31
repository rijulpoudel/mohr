import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import {
  createBudget,
  deleteBudget,
  fetchBudgets,
  resetBudgetsRequest,
  updateBudget,
  type Budget,
  type BudgetPatch,
} from '../api/budgets'
import { fetchCategories, type Category } from '../api/categories'
import { ApiError, userMessage, type FieldErrors } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { CategoryMark } from '../components/CategoryMark'
import { EntrySheet } from '../components/EntrySheet'
import { formatMonthLabel, isValidBudgetMonth } from '../format/month'
import { reportingMonth } from '../format/reporting'
import {
  clampedPercent,
  decimalToCents,
  formatMoney,
  sumMoney,
} from '../format/money'
import styles from './BudgetsScreen.module.css'

const GENERIC_ERROR_MESSAGE = 'Something went wrong. Please try again.'
const FIELD_ERROR_SUMMARY = 'Please check the highlighted fields.'
const NO_CHANGES_MESSAGE = 'Make at least one change before saving.'

const AMOUNT_PATTERN = /^\d+\.\d{2}$/
const ZERO_AMOUNT_PATTERN = /^0+\.00$/
const SIGNED_ZERO_AMOUNT_PATTERN = /^-0+\.00$/

const CREATE_CATEGORY_REQUIRED = 'Choose a category.'
const CREATE_CATEGORY_INVALID = 'Choose an active expense category.'
const CREATE_MONTH_ERROR = 'Enter a real month in YYYY-MM format.'
const CREATE_BUDGETED_ERROR =
  'Enter an amount with exactly 2 decimals and at most 12 digits.'
const NO_ACTIVE_CATEGORIES_MESSAGE =
  'Create an active expense category before adding budgets.'
const EDIT_LOCKED_HINT =
  'Finish or cancel your edit before creating another budget.'
const DELETE_LOCKED_HINT =
  'Finish or cancel your deletion before creating another budget.'
const REFRESH_AFTER_SAVE_MESSAGE =
  'Your budget change was saved, but the current budget list could not be refreshed. Try again.'

const KNOWN_CREATE_FIELDS = ['category', 'month', 'budgeted'] as const

type BudgetsState =
  | { status: 'loading' }
  | { status: 'ready'; budgets: Budget[] }
  | { status: 'error'; message: string }

function isValidCreateBudgeted(value: string): boolean {
  if (!AMOUNT_PATTERN.test(value)) return false
  if (ZERO_AMOUNT_PATTERN.test(value)) return false
  return value.length - 1 <= 12
}

function validateCreateFields(
  category: string,
  month: string,
  budgeted: string,
  categories: Category[],
): FieldErrors {
  const errors: FieldErrors = {}
  if (category === '') {
    errors.category = [CREATE_CATEGORY_REQUIRED]
  } else {
    const selected = categories.find((item) => String(item.id) === category)
    if (
      selected === undefined ||
      selected.is_archived ||
      selected.category_type !== 'expense'
    ) {
      errors.category = [CREATE_CATEGORY_INVALID]
    }
  }
  if (!isValidBudgetMonth(month)) {
    errors.month = [CREATE_MONTH_ERROR]
  }
  if (!isValidCreateBudgeted(budgeted)) {
    errors.budgeted = [CREATE_BUDGETED_ERROR]
  }
  return errors
}

function validateEditFields(
  category: string,
  month: string,
  budgeted: string,
  categories: Category[],
  original: Budget,
  categoryDirty = false,
): FieldErrors {
  const errors: FieldErrors = {}
  if (category === '') {
    errors.category = [CREATE_CATEGORY_REQUIRED]
  } else if (category !== String(original.category) || categoryDirty) {
    const selected = categories.find((item) => String(item.id) === category)
    if (
      selected === undefined ||
      selected.is_archived ||
      selected.category_type !== 'expense'
    ) {
      errors.category = [CREATE_CATEGORY_INVALID]
    }
  }
  if (!isValidBudgetMonth(month)) {
    errors.month = [CREATE_MONTH_ERROR]
  }
  if (!isValidCreateBudgeted(budgeted)) {
    errors.budgeted = [CREATE_BUDGETED_ERROR]
  }
  return errors
}

function buildEditPatch(
  original: Budget,
  category: string,
  month: string,
  budgeted: string,
): BudgetPatch {
  const patch: BudgetPatch = {}
  if (category !== String(original.category)) {
    patch.category = Number(category)
  }
  if (month !== original.month.slice(0, 7)) {
    patch.month = `${month}-01`
  }
  if (budgeted !== original.budgeted) {
    patch.budgeted = budgeted
  }
  return patch
}

function isOverspent(remaining: string): boolean {
  return (
    remaining.startsWith('-') && !SIGNED_ZERO_AMOUNT_PATTERN.test(remaining)
  )
}

function describeBudget(
  budget: Budget,
  categoryName: string | undefined,
): string {
  return [
    categoryName,
    formatMonthLabel(budget.month),
    formatMoney(budget.budgeted),
  ]
    .filter((part) => part !== undefined)
    .join(', ')
}
function firstCreateError(
  fieldErrors: FieldErrors | null,
  field: string,
): string | null {
  const messages = fieldErrors?.[field]
  return messages !== undefined && messages.length > 0 ? messages[0] : null
}

function groupByMonth(budgets: Budget[]) {
  const groups = new Map<string, Budget[]>()
  for (const budget of budgets) {
    const rows = groups.get(budget.month)
    if (rows) rows.push(budget)
    else groups.set(budget.month, [budget])
  }
  return Array.from(groups)
}

// Keep the label on the correct side of the limit even when rounding cents.
function usageLabel(spent: bigint, budgeted: bigint) {
  const rounded = (spent * 100n + budgeted / 2n) / budgeted
  if (rounded === 0n && spent > 0n) return '<1%'
  if (rounded === 100n && spent !== budgeted) return spent > budgeted ? '>100%' : '>99%'
  return rounded > 999n ? '>999%' : `${rounded}%`
}

function MonthSummary({ month, budgets }: { month: string; budgets: Budget[] }) {
  const budgeted = sumMoney(budgets.map((row) => row.budgeted))
  const spent = sumMoney(budgets.map((row) => row.spent))
  const remaining = sumMoney(budgets.map((row) => row.remaining))
  const overspent = isOverspent(remaining)
  const spentCents = decimalToCents(spent)
  const netRefund = spentCents < 0n
  const [name, year] = formatMonthLabel(month).split(' ')

  return (
    <header className={styles.summary} data-overspent={overspent}>
      {netRefund ? (
        <div className={styles.refund}>
          <CategoryMark name="Refund" kind="refund" size={56} />
        </div>
      ) : (
        <UsageRing
          percent={clampedPercent(spent, budgeted)}
          label={usageLabel(spentCents, decimalToCents(budgeted))}
        />
      )}
      <div className={styles.period}>
        <h4 id={`budget-month-${month}`}>{name} <span>{year}</span></h4>
        <p>
          {netRefund
            ? `${formatMoney(spent.slice(1))} net refunds · ${formatMoney(budgeted)} budgeted`
            : `${formatMoney(spent)} spent of ${formatMoney(budgeted)}`}
        </p>
      </div>
      <p className={styles.balance}>
        {overspent
          ? `${formatMoney(remaining.slice(1))} over budget`
          : `${formatMoney(remaining)} left`}
      </p>
    </header>
  )
}

function UsageRing({ percent, label }: { percent: number; label: string }) {
  return (
    <div className={styles.ring} role="img" aria-label={`${label} of budget spent`}>
      <svg viewBox="0 0 60 60" fill="none" strokeWidth="5" aria-hidden="true">
        <circle cx="30" cy="30" r="26" stroke="var(--color-surface-muted)" />
        <circle
          cx="30"
          cy="30"
          r="26"
          pathLength="100"
          stroke="currentColor"
          strokeDasharray={`${percent} 100`}
          transform="rotate(-90 30 30)"
        />
      </svg>
      {label}
    </div>
  )
}

function BudgetItem({
  budget,
  category,
  locked,
  onEdit,
  onDelete,
}: {
  budget: Budget
  category: Category | undefined
  locked: boolean
  onEdit: () => void
  onDelete: () => void
}) {
  const overspent = isOverspent(budget.remaining)
  const description = describeBudget(budget, category?.name)
  const name = category?.name ?? 'Unknown category'
  const wideAmounts = [budget.spent, budget.budgeted, budget.remaining].some(
    (amount) => amount.length > 7,
  )
  return (
    <li className={`budget-row ${styles.row}`} data-overspent={overspent}>
      <div className={`budget-main ${styles.identity}`}>
        <CategoryMark name={name} kind="expense" size={36} />
        <div>
          <div className={styles.title}>
            <span className="budget-category">{name}</span>
            {category?.is_archived && <span className={styles.archived}>Archived</span>}
          </div>
          <time dateTime={budget.month} className={`budget-month ${styles.srOnly}`}>
            {formatMonthLabel(budget.month)}
          </time>
          {decimalToCents(budget.spent) < 0n ? (
            <p className={styles.refundNote}>Refunds exceeded purchases this month.</p>
          ) : (
            <div
              className={`${styles.bar} budget-use-bar${overspent ? ' budget-use-overspent' : ''}`}
              aria-hidden="true"
            >
              <span style={{ width: `${clampedPercent(budget.spent, budget.budgeted)}%` }} />
            </div>
          )}
        </div>
      </div>
      <dl className={styles.amounts} data-wide={wideAmounts}>
        <div>
          <dt>Budgeted</dt>
          <dd>{formatMoney(budget.budgeted)}</dd>
        </div>
        <div>
          <dt>Spent</dt>
          <dd>{formatMoney(budget.spent)}</dd>
        </div>
        <div>
          <dt>Remaining</dt>
          <dd>{formatMoney(budget.remaining)}</dd>
          {overspent && <dd className={styles.over}>Overspent</dd>}
        </div>
      </dl>
      <div className={styles.actions}>
        <button
          type="button"
          id={`budget-edit-${budget.id}`}
          aria-label={`Edit budget ${description}`}
          title="Edit budget"
          onClick={onEdit}
          disabled={locked}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m15 5 4 4M4 16 17 3a2.83 2.83 0 0 1 4 4L8 20l-5 1Z" />
          </svg>
        </button>
        <button
          type="button"
          id={`budget-delete-${budget.id}`}
          aria-label={`Delete budget ${description}`}
          title="Delete budget"
          onClick={onDelete}
          disabled={locked}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 6h18M9 6V3h6v3M5 6l1 14q0 1 1 1h10q1 0 1-1l1-14M10 10v7m4-7v7" />
          </svg>
        </button>
      </div>
    </li>
  )
}

function DeleteBudgetConfirm({
  budget,
  categoryName,
  onCancel,
  onDeleted,
  onPendingChange,
}: {
  budget: Budget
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
      await deleteBudget(budget.id)
      if (mountedRef.current) {
        onDeleted(budget.id)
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

  const permanenceId = `delete-budget-permanence-${budget.id}`
  const description = describeBudget(budget, categoryName)

  return (
    <li className={styles.change}>
      {pending && (
        <p role="status" className="notice">
          Deleting budget…
        </p>
      )}
      {submitError !== null && (
        <div className="error-summary" role="alert">
          {submitError}
        </div>
      )}
      <div
        role="group"
        aria-label={`Delete budget ${description} confirmation`}
      >
        <div className={styles.confirmTitle}>
          <strong>{categoryName ?? 'Unknown category'}</strong>
          <time dateTime={budget.month}>{formatMonthLabel(budget.month)}</time>
          <span>Budgeted <strong>{formatMoney(budget.budgeted)}</strong></span>
        </div>
        <p id={permanenceId}>
          Deleting is permanent and cannot be undone. It does not delete the
          category or any transactions.
        </p>
        <div className={styles.changeActions}>
          <button
            type="button"
            className="btn"
            ref={keepRef}
            onClick={onCancel}
            disabled={pending}
          >
            Keep budget
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={handleConfirm}
            disabled={pending}
            aria-describedby={permanenceId}
          >
            Delete budget
          </button>
        </div>
      </div>
    </li>
  )
}

function EditBudgetForm({
  budget,
  categories,
  onCancel,
  onUpdated,
  onPendingChange,
}: {
  budget: Budget
  categories: Category[]
  onCancel: () => void
  onUpdated: (updated: Budget) => void
  onPendingChange: (pending: boolean) => void
}) {
  const { clearSession } = useAuth()
  const [category, setCategory] = useState(String(budget.category))
  const [month, setMonth] = useState(budget.month.slice(0, 7))
  const [budgeted, setBudgeted] = useState(budget.budgeted)
  const [pending, setPending] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const submittingRef = useRef(false)
  const initialCategoryRef = useRef(String(budget.category))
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

  const activeExpenseCategories = categories.filter(
    (item) => !item.is_archived && item.category_type === 'expense',
  )
  const originalCategory = categories.find((item) => item.id === budget.category)
  const visibleCategories = [...activeExpenseCategories]
  if (
    originalCategory !== undefined &&
    originalCategory.is_archived &&
    originalCategory.category_type === 'expense' &&
    !visibleCategories.some((item) => item.id === originalCategory.id)
  ) {
    visibleCategories.push(originalCategory)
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

    const clientErrors = validateEditFields(
      category,
      month,
      budgeted,
      categories,
      budget,
      categoryDirtyRef.current,
    )
    if (Object.keys(clientErrors).length > 0) {
      setFieldErrors(clientErrors)
      return
    }

    setFieldErrors(null)
    const patch = buildEditPatch(budget, category, month, budgeted)
    if (Object.keys(patch).length === 0) {
      setSubmitError(NO_CHANGES_MESSAGE)
      return
    }
    submittingRef.current = true
    setPending(true)
    onPendingChange(true)
    try {
      const updated = await updateBudget(budget.id, patch)
      if (mountedRef.current) {
        onUpdated(updated)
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
        onPendingChange(false)
      }
    }
  }

  const categoryError = firstCreateError(fieldErrors, 'category')
  const monthError = firstCreateError(fieldErrors, 'month')
  const budgetedError = firstCreateError(fieldErrors, 'budgeted')
  const hasFieldErrors =
    categoryError !== null || monthError !== null || budgetedError !== null
  const summary = submitError ?? (hasFieldErrors ? FIELD_ERROR_SUMMARY : null)
  const base = `edit-budget-${budget.id}`

  return (
    <li className={styles.change}>
      <h4 className="edit-label">Edit budget</h4>
      {pending && (
        <p role="status" className="notice">
          Updating budget…
        </p>
      )}
      {summary !== null && (
        <div className="error-summary" role="alert">
          {summary}
        </div>
      )}
      <form className="form" onSubmit={handleSubmit} noValidate>
        <div className="form-field">
          <label htmlFor={`${base}-category`}>
            <span className="field-context">Edit budget </span>
            <span className="field-name">category</span>
          </label>
          <select
            id={`${base}-category`}
            ref={firstFieldRef}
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
            {category === '' && <option value="">Select a category</option>}
            {visibleCategories.map((item) => (
              <option key={item.id} value={item.id}>
                {item.is_archived
                  ? `${item.name} (archived, current)`
                  : item.name}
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
          <label htmlFor={`${base}-month`}>
            <span className="field-context">Edit budget </span>
            <span className="field-name">month</span>
          </label>
          <input
            id={`${base}-month`}
            className="input"
            type="month"
            name="month"
            autoComplete="off"
            value={month}
            onChange={(event) => {
              setMonth(event.target.value)
              clearEditFieldError('month')
            }}
            disabled={pending}
            required
            aria-invalid={monthError !== null}
            aria-describedby={
              monthError !== null ? `${base}-month-error` : undefined
            }
          />
          {monthError !== null && (
            <ul id={`${base}-month-error`} className="field-errors">
              {fieldErrors?.month?.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="form-field">
          <label htmlFor={`${base}-budgeted`}>
            <span className="field-context">Edit budget </span>
            <span className="field-name">amount</span>
          </label>
          <input
            id={`${base}-budgeted`}
            className="input"
            type="text"
            placeholder="0.00"
            inputMode="decimal"
            name="budgeted"
            autoComplete="off"
            value={budgeted}
            onChange={(event) => {
              setBudgeted(event.target.value)
              clearEditFieldError('budgeted')
            }}
            disabled={pending}
            required
            aria-invalid={budgetedError !== null}
            aria-describedby={
              budgetedError !== null ? `${base}-budgeted-error` : undefined
            }
          />
          {budgetedError !== null && (
            <ul id={`${base}-budgeted-error`} className="field-errors">
              {fieldErrors?.budgeted?.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <div className={styles.changeActions}>
          <button type="submit" className="btn" disabled={pending}>
            {pending ? 'Updating budget…' : 'Save changes'}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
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

function CreateBudgetForm({
  categories,
  selectedMonth,
  setupLoaded,
  submitLocked,
  deleteLocked,
  onCreateStart,
  onCreated,
  onPendingChange,
}: {
  categories: Category[]
  selectedMonth: string
  setupLoaded: boolean
  submitLocked: boolean
  deleteLocked: boolean
  onCreateStart: () => void
  onCreated: () => void
  onPendingChange: (pending: boolean) => void
}) {
  const { clearSession } = useAuth()
  const [category, setCategory] = useState('')
  // Follow the filter until the user types or clears their own draft month.
  const [draftMonth, setDraftMonth] = useState<string | null>(null)
  const [submittedMonth, setSubmittedMonth] = useState('')
  const month = draftMonth ?? selectedMonth
  const [budgeted, setBudgeted] = useState('')
  const [pending, setPending] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const submittingRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      onPendingChange(false)
    }
  }, [onPendingChange])

  function clearCreateFieldError(field: string): void {
    setFieldErrors((current) => {
      if (current === null || current[field] === undefined) return current
      const next = { ...current }
      delete next[field]
      return next
    })
  }

  const activeExpenseCategories = categories.filter(
    (item) => !item.is_archived && item.category_type === 'expense',
  )

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitLocked) return
    if (submittingRef.current) return
    if (pending) return
    setSubmitError(null)
    onCreateStart()
    setSubmittedMonth(month)

    const clientErrors = validateCreateFields(
      category,
      month,
      budgeted,
      categories,
    )
    if (Object.keys(clientErrors).length > 0) {
      setFieldErrors(clientErrors)
      return
    }

    setFieldErrors(null)
    submittingRef.current = true
    setPending(true)
    onPendingChange(true)
    try {
      await createBudget({
        category: Number(category),
        month: `${month}-01`,
        budgeted,
      })
      if (mountedRef.current) {
        setCategory('')
        setDraftMonth(null)
        setBudgeted('')
        onCreated()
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
        onPendingChange(false)
      }
    }
  }

  const categoryError = firstCreateError(fieldErrors, 'category')
  const monthError =
    month === submittedMonth ? firstCreateError(fieldErrors, 'month') : null
  const budgetedError = firstCreateError(fieldErrors, 'budgeted')
  const hasFieldErrors =
    categoryError !== null || monthError !== null || budgetedError !== null
  const summary = submitError ?? (hasFieldErrors ? FIELD_ERROR_SUMMARY : null)
  const hasActiveExpenseCategories = activeExpenseCategories.length > 0
  const submitDisabled =
    pending || submitLocked || !hasActiveExpenseCategories

  return (
    <section
      className={styles.create}
      aria-labelledby="budget-create-heading"
      aria-describedby={submitLocked ? 'budget-create-locked-hint' : undefined}
    >
      <h3 id="budget-create-heading" tabIndex={-1}>
        Add budget
      </h3>
      {submitLocked && (
        <p id="budget-create-locked-hint" className="notice">
          {deleteLocked ? DELETE_LOCKED_HINT : EDIT_LOCKED_HINT}
        </p>
      )}
      {pending && (
        <p role="status" className="notice">
          Creating budget…
        </p>
      )}
      {summary !== null && (
        <div className="error-summary" role="alert">
          {summary}
        </div>
      )}
      {setupLoaded && !hasActiveExpenseCategories && (
        <div className="notice">
          <p>{NO_ACTIVE_CATEGORIES_MESSAGE}</p>
          <Link to="/categories#add-category-heading">Add an expense category</Link>
        </div>
      )}
      <form className="form" onSubmit={handleSubmit} noValidate>
        <div className="form-field">
          <label htmlFor="create-budget-category">
            <span className="field-context">New budget </span>
            <span className="field-name">category</span>
          </label>
          <select
            id="create-budget-category"
            className="select"
            name="category"
            value={category}
            onChange={(event) => {
              setCategory(event.target.value)
              clearCreateFieldError('category')
            }}
            disabled={pending}
            required
            aria-invalid={categoryError !== null}
            aria-describedby={
              categoryError !== null ? 'create-budget-category-error' : undefined
            }
          >
            <option value="">Select a category</option>
            {activeExpenseCategories.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          {categoryError !== null && (
            <ul id="create-budget-category-error" className="field-errors">
              {fieldErrors?.category?.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="form-field">
          <label htmlFor="create-budget-month">Month</label>
          <input
            id="create-budget-month"
            className="input"
            type="month"
            name="month"
            autoComplete="off"
            value={month}
            onChange={(event) => {
              setDraftMonth(event.target.value)
              clearCreateFieldError('month')
            }}
            disabled={pending}
            required
            aria-invalid={monthError !== null}
            aria-describedby={
              monthError !== null ? 'create-budget-month-error' : undefined
            }
          />
          {monthError !== null && (
            <ul id="create-budget-month-error" className="field-errors">
              {fieldErrors?.month?.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="form-field">
          <label htmlFor="create-budget-budgeted">Budgeted amount</label>
          <input
            id="create-budget-budgeted"
            className="input"
            type="text"
            placeholder="0.00"
            inputMode="decimal"
            name="budgeted"
            autoComplete="off"
            value={budgeted}
            onChange={(event) => {
              setBudgeted(event.target.value)
              clearCreateFieldError('budgeted')
            }}
            disabled={pending}
            required
            aria-invalid={budgetedError !== null}
            aria-describedby={
              budgetedError !== null
                ? 'create-budget-budgeted-error'
                : undefined
            }
          />
          {budgetedError !== null && (
            <ul id="create-budget-budgeted-error" className="field-errors">
              {fieldErrors?.budgeted?.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <button type="submit" className="btn" disabled={submitDisabled}>
          {pending ? 'Creating budget…' : 'Create budget'}
        </button>
      </form>
    </section>
  )
}

export function BudgetsScreen() {
  const { clearSession } = useAuth()
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<BudgetsState>({ status: 'loading' })
  const [categories, setCategories] = useState<Category[]>([])
  const [createCount, setCreateCount] = useState(0)
  const [createdNotice, setCreatedNotice] = useState(false)
  const [updateNotice, setUpdateNotice] = useState(false)
  const [deletedNotice, setDeletedNotice] = useState(false)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editPending, setEditPending] = useState(false)
  const [deletingId, setDeletingId] = useState<number | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  const [createPending, setCreatePending] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [selectedMonth, setSelectedMonth] = useState('')
  const metaPromiseRef = useRef<Promise<Category[]> | null>(null)
  const requestSeqRef = useRef(0)
  const mutationSeqRef = useRef<number | null>(null)
  const stateRef = useRef<BudgetsState>({ status: 'loading' })
  type ReturnFocusTarget =
    | { kind: 'edit'; id: number }
    | { kind: 'delete'; id: number }
    | { kind: 'heading' }
  const returnFocusRef = useRef<ReturnFocusTarget | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    stateRef.current = state
  }, [state])

  useEffect(() => {
    if (editingId !== null) return
    if (deletingId !== null) return
    if (refreshing) return
    if (returnFocusRef.current === null) return
    const target = returnFocusRef.current
    returnFocusRef.current = null
    if (target.kind === 'heading') {
      headingRef.current?.focus()
      return
    }
    // Accessible copy is user-facing and may change; focus lookup must use the
    // stable native id instead of the aria-label text.
    const element = document.getElementById(
      `budget-${target.kind}-${target.id}`,
    )
    if (element instanceof HTMLElement) {
      element.focus()
    } else {
      headingRef.current?.focus()
    }
  }, [editingId, deletingId, refreshing, state])

  useEffect(() => {
    let cancelled = false
    const seq = requestSeqRef.current + 1
    requestSeqRef.current = seq
    let metaPromise = metaPromiseRef.current
    if (metaPromise === null) {
      const created = fetchCategories()
      metaPromiseRef.current = created
      void created.catch(() => {
        if (metaPromiseRef.current === created) {
          metaPromiseRef.current = null
        }
      })
      metaPromise = created
    }
    void Promise.all([fetchBudgets(), metaPromise])
      .then(([budgets, loadedCategories]) => {
        if (cancelled || seq !== requestSeqRef.current) {
          return
        }
        if (mutationSeqRef.current === seq) {
          mutationSeqRef.current = null
        }
        setCategories(loadedCategories)
        setState({ status: 'ready', budgets })
        setRefreshing(false)
      })
      .catch((error: unknown) => {
        if (cancelled || seq !== requestSeqRef.current) {
          return
        }
        setCreatedNotice(false)
        setUpdateNotice(false)
        setDeletedNotice(false)
        if (error instanceof ApiError && error.status === 401) {
          if (mutationSeqRef.current === seq) {
            mutationSeqRef.current = null
          }
          clearSession()
          return
        }
        const followedMutation = mutationSeqRef.current === seq
        if (followedMutation) {
          mutationSeqRef.current = null
        }
        setRefreshing(false)
        if (followedMutation) {
          setState({ status: 'error', message: REFRESH_AFTER_SAVE_MESSAGE })
          return
        }
        setState({
          status: 'error',
          message:
            error instanceof ApiError ? userMessage(error) : GENERIC_ERROR_MESSAGE,
        })
      })
    return () => {
      cancelled = true
    }
  }, [attempt, clearSession])

  const handleRetry = useCallback(() => {
    setCreatedNotice(false)
    setUpdateNotice(false)
    setDeletedNotice(false)
    mutationSeqRef.current = null
    if (stateRef.current.status === 'ready') {
      setRefreshing(true)
    } else {
      setState({ status: 'loading' })
    }
    setAttempt((current) => current + 1)
  }, [])

  const handleCreateStart = useCallback(() => {
    setCreatedNotice(false)
    setUpdateNotice(false)
    setDeletedNotice(false)
  }, [])

  const handleCreatePendingChange = useCallback((pending: boolean) => {
    setCreatePending(pending)
  }, [])

  const handleBudgetCreated = useCallback(() => {
    setCreateCount((count) => count + 1)
    setCreatedNotice(true)
    setUpdateNotice(false)
    setDeletedNotice(false)
    if (stateRef.current.status === 'ready') {
      setRefreshing(true)
    }
    requestSeqRef.current += 1
    mutationSeqRef.current = requestSeqRef.current + 1
    resetBudgetsRequest()
    setAttempt((current) => current + 1)
  }, [])

  const handleEditOpen = useCallback((id: number) => {
    setCreatedNotice(false)
    setUpdateNotice(false)
    setDeletedNotice(false)
    setEditingId(id)
  }, [])

  const handleEditCancel = useCallback((id: number) => {
    returnFocusRef.current = { kind: 'edit', id }
    setEditingId(null)
    setEditPending(false)
  }, [])

  const handleEditPendingChange = useCallback((pending: boolean) => {
    setEditPending(pending)
  }, [])

  const handleEditUpdated = useCallback((updated: Budget) => {
    setEditingId(null)
    setEditPending(false)
    returnFocusRef.current = { kind: 'edit', id: updated.id }
    setCreatedNotice(false)
    setUpdateNotice(true)
    setDeletedNotice(false)
    if (stateRef.current.status === 'ready') {
      setRefreshing(true)
    }
    requestSeqRef.current += 1
    mutationSeqRef.current = requestSeqRef.current + 1
    resetBudgetsRequest()
    setAttempt((current) => current + 1)
  }, [])

  const handleDeleteOpen = useCallback((id: number) => {
    setCreatedNotice(false)
    setUpdateNotice(false)
    setDeletedNotice(false)
    setDeletingId(id)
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
        budgets: current.budgets.filter((item) => item.id !== id),
      }
    })
    setDeletingId(null)
    setDeletePending(false)
    returnFocusRef.current = { kind: 'heading' }
    setCreatedNotice(false)
    setUpdateNotice(false)
    setDeletedNotice(true)
  }, [])

  const categoryById = new Map(
    categories.map((category) => [category.id, category]),
  )
  const rowLocked =
    editPending ||
    deletePending ||
    createPending ||
    refreshing ||
    editingId !== null ||
    deletingId !== null
  const budgets = state.status === 'ready' ? state.budgets : []
  const visibleBudgets =
    selectedMonth === ''
      ? budgets
      : budgets.filter((budget) => budget.month.slice(0, 7) === selectedMonth)

  const filterLocked = state.status !== 'ready' || rowLocked
  const months = groupByMonth(visibleBudgets)

  return (
    <div className={`screen budgets-screen ${styles.page}`}>
      <header className="page-heading budgets-header">
        <div>
          <h2 ref={headingRef} tabIndex={-1}>
            Budgets
          </h2>
          <p className="page-subtitle">Remaining budget is not available cash.</p>
        </div>
        <a
          className="btn"
          href="#budget-create-heading"
          data-entry-trigger="budget-create-heading"
        >
          <svg
            aria-hidden="true"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          >
            <path d="M5 12h14M12 5v14" />
          </svg>
          Add budget
        </a>
      </header>
      <section
        className={`budgets-collection ${styles.collection}`}
        aria-labelledby="budgets-collection-heading"
      >
        <div className={styles.toolbar}>
          <h3 id="budgets-collection-heading">Category budgets</h3>
          <div className={styles.filters}>
            <label className={styles.srOnly} htmlFor="budget-filter-month">Budget month</label>
            <div className={styles.picker}>
              <input
                id="budget-filter-month"
                className="input"
                type="month"
                name="budget-month"
                autoComplete="off"
                placeholder="YYYY-MM"
                value={selectedMonth}
                onChange={(event) => setSelectedMonth(event.target.value)}
                disabled={filterLocked}
                aria-describedby="budget-filter-month-help"
              />
              {!selectedMonth && <span aria-hidden="true">All months</span>}
            </div>
            <button
              type="button"
              className={styles.shortcut}
              onClick={() => setSelectedMonth(reportingMonth())}
              disabled={filterLocked}
            >
              This month
            </button>
            {selectedMonth && (
              <button
                type="button"
                className={styles.shortcut}
                onClick={() => setSelectedMonth('')}
                disabled={filterLocked}
              >
                All months
              </button>
            )}
            <p id="budget-filter-month-help" className={styles.srOnly}>
              {rowLocked
                ? 'Filtering is paused while a budget change is in progress.'
                : selectedMonth === ''
                  ? 'Showing all months.'
                  : 'Clear the month to show budgets for all months.'}
            </p>
          </div>
        </div>
        {createdNotice && state.status !== 'error' && (
          <p role="status" className="notice">Budget created.</p>
        )}
        {updateNotice && state.status !== 'error' && (
          <p role="status" className="notice">Budget updated.</p>
        )}
        {deletedNotice && state.status !== 'error' && (
          <p role="status" className="notice">Budget deleted.</p>
        )}
        {state.status === 'loading' && (
          <p className={`sheet ${styles.empty}`} role="status">Loading your budgets…</p>
        )}
        {refreshing && state.status === 'ready' && (
          <p role="status">Updating budgets…</p>
        )}
        {state.status === 'error' && (
          <div className="error-summary" role="alert">
            <p>{state.message}</p>
            <button type="button" className="btn" onClick={handleRetry}>
              Retry
            </button>
          </div>
        )}
        {state.status === 'ready' && months.length === 0 && (
          <div className={`sheet ${styles.empty}`}>
            <svg
              width="44"
              height="44"
              viewBox="0 0 44 44"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M19 5a17 17 0 1 0 20 20H19z" />
              <path d="M25 4v15h15A17 17 0 0 0 25 4Z" />
            </svg>
            <p>
              {selectedMonth
                ? `No budgets for ${formatMonthLabel(selectedMonth)}.`
                : 'No budgets exist yet.'}
            </p>
            {categories.some((item) => !item.is_archived && item.category_type === 'expense') ? (
              <button
                type="button"
                className="btn btn-secondary"
                data-entry-trigger="budget-create-heading"
              >
                Set a category budget
              </button>
            ) : (
              <Link className="btn btn-secondary" to="/categories#add-category-heading">
                Add an expense category
              </Link>
            )}
          </div>
        )}
        {months.map(([month, rows]) => (
          <section
            className={`sheet ${styles.month}`}
            aria-labelledby={`budget-month-${month}`}
            key={month}
          >
            <MonthSummary month={month} budgets={rows} />
            <ul className={styles.rows}>
              {rows.map((budget) =>
                editingId === budget.id ? (
                  <EditBudgetForm
                    key={budget.id}
                    budget={budget}
                    categories={categories}
                    onCancel={() => handleEditCancel(budget.id)}
                    onUpdated={handleEditUpdated}
                    onPendingChange={handleEditPendingChange}
                  />
                ) : deletingId === budget.id ? (
                  <DeleteBudgetConfirm
                    key={budget.id}
                    budget={budget}
                    categoryName={categoryById.get(budget.category)?.name}
                    onCancel={() => handleDeleteCancel(budget.id)}
                    onDeleted={handleDeleteDeleted}
                    onPendingChange={handleDeletePendingChange}
                  />
                ) : (
                  <BudgetItem
                    key={budget.id}
                    budget={budget}
                    category={categoryById.get(budget.category)}
                    locked={rowLocked}
                    onEdit={() => handleEditOpen(budget.id)}
                    onDelete={() => handleDeleteOpen(budget.id)}
                  />
                ),
              )}
            </ul>
          </section>
        ))}
      </section>
      <EntrySheet
        headingId="budget-create-heading"
        label="Add budget"
        busy={createPending}
        completeKey={createCount}
      >
        <CreateBudgetForm
          categories={categories}
          selectedMonth={selectedMonth}
          setupLoaded={state.status === 'ready'}
          submitLocked={
            editingId !== null ||
            editPending ||
            deletingId !== null ||
            deletePending
          }
          deleteLocked={deletingId !== null || deletePending}
          onCreateStart={handleCreateStart}
          onCreated={handleBudgetCreated}
          onPendingChange={handleCreatePendingChange}
        />
      </EntrySheet>
    </div>
  )
}
