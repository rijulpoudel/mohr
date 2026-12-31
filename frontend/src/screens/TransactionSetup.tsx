import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createAccount, type Account, type AccountType } from '../api/accounts'
import { createCategory, type Category, type CategoryType } from '../api/categories'
import { ApiError, userMessage } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import styles from './TransactionSetup.module.css'

const ACCOUNT_NAMES: Record<AccountType, string> = {
  checking: 'Checking',
  savings: 'Savings',
  cash: 'Cash',
  credit_card: 'Credit card',
}

const SUGGESTIONS = {
  expense: ['Food', 'Rent', 'Transit'],
  income: ['Salary', 'Freelance', 'Gift'],
}
const CATEGORY_PROMPT = 'Create an active category for this type before adding transactions.'

// Opening balances can be zero or negative. Keep the cents exact as typed.
function openingAmount(input: string): string | null {
  if (!/^-?\d{1,10}(\.\d{1,2})?$/.test(input)) return null
  const [whole, cents = ''] = input.split('.')
  return whole + '.' + cents.padEnd(2, '0')
}

interface SetupProps {
  accountNeeded: boolean
  categoryType: CategoryType
  categories: Category[]
  locked: boolean
  pending: boolean
  onPendingChange: (pending: boolean) => void
  onAdded: (created: Account | Category) => void
}

export function TransactionSetup({
  accountNeeded,
  categoryType,
  categories,
  locked,
  pending,
  onPendingChange,
  onAdded,
}: SetupProps) {
  const { clearSession } = useAuth()
  const [accountType, setAccountType] = useState<AccountType>('checking')
  const [balance, setBalance] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(true)
  const submitting = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  if (categoryType !== 'income' && categoryType !== 'expense') {
    return <p className="notice">{CATEGORY_PROMPT}</p>
  }

  const reserved = new Set(
    categories
      .filter((item) => item.category_type === categoryType)
      .map((item) => item.name.trim().toLowerCase()),
  )
  const suggestions = SUGGESTIONS[categoryType].filter(
    (value) => !reserved.has(value.toLowerCase()),
  )
  const title = categoryType === 'income' ? 'Income' : 'Expense'
  const disabled = pending || locked

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current || disabled) return
    const opening = accountNeeded ? openingAmount(balance) : null
    const trimmed = name.trim()
    if (accountNeeded && !Object.hasOwn(ACCOUNT_NAMES, accountType)) {
      setError('Choose an account type.')
      return
    }
    if (accountNeeded && opening === null) {
      setError('Enter a balance with up to 10 whole digits and 2 decimal places.')
      return
    }
    if (!accountNeeded && !trimmed) {
      setError('Choose a suggestion or enter a category name.')
      return
    }
    if (!accountNeeded && reserved.has(trimmed.toLowerCase())) {
      setError('An archived category uses this name. Choose another name.')
      return
    }
    submitting.current = true
    onPendingChange(true)
    setError(null)
    try {
      const created = opening === null
        ? await createCategory(trimmed, categoryType)
        : await createAccount(trimmed || ACCOUNT_NAMES[accountType], accountType, opening)
      if (mounted.current) onAdded(created)
    } catch (caught) {
      if (!mounted.current) return
      if (caught instanceof ApiError && caught.status === 401) {
        clearSession()
        return
      }
      if (caught instanceof ApiError) {
        setError(Object.values(caught.fieldErrors)[0]?.[0] ?? userMessage(caught))
      } else {
        setError('Could not save. Please try again.')
      }
    } finally {
      if (mounted.current) {
        submitting.current = false
        onPendingChange(false)
      }
    }
  }

  return (
    <form
      className={styles.setup}
      aria-label={accountNeeded ? 'Create an account' : 'Create an ' + categoryType + ' category'}
      onSubmit={handleSubmit}
      onChange={() => setError(null)}
      noValidate
    >
      <div className={styles.steps}>
        <span aria-current={accountNeeded ? 'step' : undefined}>
          {accountNeeded ? '1' : '✓'} Account
        </span>
        <span aria-hidden="true" className={styles.line} />
        <span aria-current={!accountNeeded ? 'step' : undefined}>2 Category</span>
      </div>
      <p className={styles.hint}>
        {accountNeeded
          ? 'Create an active account before adding transactions.'
          : CATEGORY_PROMPT}
      </p>
      {accountNeeded ? (
        <>
          <label>
            Account type
            <select
              className="select"
              value={accountType}
              onChange={(event) => setAccountType(event.target.value as AccountType)}
              disabled={disabled}
            >
              {Object.entries(ACCOUNT_NAMES).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
          <label>
            Account name (optional)
            <input
              className="input"
              placeholder={ACCOUNT_NAMES[accountType]}
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={100}
              autoComplete="off"
              disabled={disabled}
            />
          </label>
          <label>
            Opening balance
            <input
              className="input"
              value={balance}
              placeholder="0.00"
              inputMode={accountType === 'credit_card' ? 'text' : 'decimal'}
              autoComplete="off"
              aria-describedby="setup-balance-help"
              onChange={(event) => setBalance(event.target.value)}
              disabled={disabled}
              required
            />
          </label>
          <p id="setup-balance-help" className={styles.hint}>
            {accountType === 'credit_card'
              ? 'Enter the amount owed before this transaction as a negative balance.'
              : 'Use the balance before this transaction.'}
          </p>
        </>
      ) : (
        <>
          <label>
            {title} category name
            <input
              id="setup-category-name"
              className="input"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={100}
              autoComplete="off"
              disabled={disabled}
              required
            />
          </label>
          {suggestions.length > 0 && (
            <div className={styles.suggestions} role="group" aria-label="Suggested names">
              {suggestions.map((value) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={name === value}
                  disabled={disabled}
                  onClick={() => {
                    setError(null)
                    setName(value)
                  }}
                >
                  {value}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {error && <p className={styles.error} role="alert">{error}</p>}
      <button className="btn" type="submit" disabled={disabled}>
        {pending ? 'Saving…' : accountNeeded ? 'Create account' : 'Create category'}
      </button>
    </form>
  )
}
