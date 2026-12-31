import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { createBill, deleteBill, fetchChargeHistory, fetchPlanning, updateBill } from '../api/planning'
import { ApiError, userMessage } from '../api/types'
import { isValidAccountOrCategoryName } from '../format/name'
import { formatMoney } from '../format/money'
import { reportingDate } from '../format/reporting'
import { normalizeTransactionAmount } from '../format/transactionAmount'
import { dueDate, frequencyLabel, isCalendarDate } from '../planning/calendar'
import { detectRecurring, type Suggestion } from '../planning/detection'
import { nextUnpaid } from '../planning/payments'
import type { Bill, BillInput, Payment, PlanningAccount } from '../planning/types'
import { ChargeEvidence } from './DetectedPayments'
import styles from './BillsScreen.module.css'

type BillEditorProps = {
  bill?: Bill
  payments?: Payment[]
  checkSchedule: (id: number) => Promise<boolean>
  suggestion?: Suggestion
  accounts: PlanningAccount[]
  today: string
  busy: boolean
  setBusy: (busy: boolean) => void
  handleError: (error: unknown) => void
  onSaved: (message: string, removed?: boolean, addedId?: number) => void
  onRefresh: () => void
}

// A payment may have posted or been scheduled in another tab while the
// editor was open. Recheck the evidence before reserving it in a plan.
async function isCurrent(suggestion: Suggestion) {
  const [history, data] = await Promise.all([fetchChargeHistory(), fetchPlanning()])
  const match = detectRecurring(history, data.bills, reportingDate())
    .find(row => row.sourceId === suggestion.sourceId)
  return match && !match.dismissed && match.charges.length === suggestion.charges.length &&
    match.charges.every((row, i) => {
      const before = suggestion.charges[i]
      return row.id === before.id && row.account === before.account && row.name === before.name &&
        row.date === before.date && row.amount === before.amount
    })
}

export function BillEditor({
  bill, payments, checkSchedule, suggestion, accounts, today, busy, setBusy, handleError, onSaved, onRefresh,
}: BillEditorProps) {
  const initial = bill ?? suggestion?.input
  const [kind, setKind] = useState(initial?.kind ?? 'bill')
  const [error, setError] = useState('')
  const [stale, setStale] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const cancel = useRef<HTMLButtonElement>(null)
  const remove = useRef<HTMLButtonElement>(null)
  const restoreDeleteFocus = useRef(false)
  const openIndex = bill && nextUnpaid(bill, payments).next_index
  const nextDue = initial ? dueDate(initial, openIndex) ?? '' : today
  const active = accounts.filter(account => !account.is_archived)
  const account = initial ? active.find(item => item.id === initial.account) : active.length === 1 ? active[0] : null

  useLayoutEffect(() => {
    if (deleting) cancel.current?.focus()
    else if (restoreDeleteFocus.current) remove.current?.focus()
    restoreDeleteFocus.current = deleting
  }, [deleting])

  async function submit(write: () => Promise<Bill | void>, message: string) {
    if (busy || stale) return
    setBusy(true)
    setError('')
    try {
      if ((suggestion && !await isCurrent(suggestion)) ||
          (bill && !deleting && !await checkSchedule(bill.id))) {
        setStale(true)
        return
      }
      const saved = await write()
      onSaved(message, deleting, suggestion ? saved?.id : undefined)
    } catch (cause) {
      handleError(cause)
      setError(cause instanceof ApiError
        ? Object.values(cause.fieldErrors).flat().join(' ') || userMessage(cause)
        : 'Couldn’t save your changes. Try again.')
    } finally {
      setBusy(false)
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const name = String(fields.get('name')).trim()
    const accountId = suggestion?.input.account ?? Number(fields.get('account'))
    const amount = normalizeTransactionAmount(String(fields.get('amount')).trim())
    const next = String(fields.get('next'))
    const frequency = fields.get('frequency') as BillInput['frequency']
    if (!isValidAccountOrCategoryName(name)) return setError('Enter a name up to 100 characters long.')
    if (!amount) return setError('Enter a positive amount with up to two decimal places.')
    if (!active.some(item => item.id === accountId)) return setError('Choose an active account.')
    if (!isCalendarDate(next)) return setError('Choose a valid next due date.')

    if (!bill) {
      // Keep a Jan 31 anchor even if the next occurrence we showed is Feb 28.
      const keepAnchor = suggestion && next === nextDue && frequency === suggestion.input.frequency
      const input = {
        name, kind, account: accountId, amount, frequency, paused: false,
        start_date: keepAnchor ? suggestion.input.start_date : next,
        next_index: keepAnchor ? suggestion.input.next_index : 0,
      }
      void submit(
        () => suggestion ? createBill(input, suggestion.sourceId) : createBill(input),
        kind === 'bill' ? 'Bill added.' : 'Subscription added.',
      )
      return
    }

    const patch: Partial<BillInput> = {}
    if (name !== bill.name) patch.name = name
    if (kind !== bill.kind) patch.kind = kind
    if (amount !== bill.amount) patch.amount = amount
    if (accountId !== bill.account) patch.account = accountId
    if (frequency !== bill.frequency) patch.frequency = frequency
    // Keep the original day across short months unless the user reschedules.
    if (next !== nextDue || frequency !== bill.frequency) {
      patch.start_date = next
      patch.next_index = 0
    } else if (openIndex !== undefined && (patch.name || patch.account || patch.amount)) {
      if (payments?.some(row => row.bill === bill.id && !row.ignored && row.index > openIndex)) {
        return setError('A later bill is already paid. Review the earlier unpaid date or choose a new next due date first.')
      }
      // New terms apply from the first unpaid date. They must not turn a
      // previously matched charge into an overdue bill at the new price.
      if (openIndex > bill.next_index) patch.next_index = openIndex
    }
    void submit(() => updateBill(bill.id, patch), 'Schedule updated.')
  }

  return (
    <>
      <form className={`form ${styles.form}`} onSubmit={save} hidden={deleting} noValidate>
        {suggestion && <ChargeEvidence suggestion={suggestion} />}
        <div className="form-field">
          <label htmlFor="bill-name">Name</label>
          <input className="input" id="bill-name" name="name" autoComplete="off"
            required placeholder="Rent, phone, music…" defaultValue={initial?.name} />
        </div>
        <div className={styles.pair}>
          <div className="form-field">
            <label htmlFor="bill-type">Type</label>
            <select className="select" id="bill-type" name="kind" value={kind}
              onChange={event => setKind(event.target.value as BillInput['kind'])}>
              <option value="bill">Bill</option>
              <option value="subscription">Subscription</option>
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="bill-amount">Amount</label>
            <input className="input" id="bill-amount" name="amount" inputMode="decimal"
              placeholder="0.00" required defaultValue={initial?.amount} />
          </div>
        </div>
        <div className="form-field">
          <label htmlFor="bill-account">Account</label>
          <select className="select" id="bill-account" name="account" required disabled={!!suggestion}
            defaultValue={account?.id ?? ''}>
            <option value="">Choose an account</option>
            {active.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          {bill && !account && <p className="field-hint">Choose an active account to replace the archived one.</p>}
        </div>
        <div className={styles.pair}>
          <div className="form-field">
            <label htmlFor="bill-next">Next due</label>
            <input className="input" id="bill-next" type="date" name="next" required defaultValue={nextDue} />
          </div>
          <div className="form-field">
            <label htmlFor="bill-repeat">Repeats</label>
            <select className="select" id="bill-repeat" name="frequency" defaultValue={initial?.frequency ?? 'monthly'}>
              {Object.entries(frequencyLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
        </div>
        <p className={styles.hint}>Mohr tracks due dates. It never sends money or adds transactions automatically.</p>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        {stale ? (
          <>
            <p className={styles.error} role="alert">Your payments changed. Refresh and review the latest dates before saving.</p>
            <button type="button" className="btn" onClick={onRefresh}>Refresh bills</button>
          </>
        ) : (
          <button type="submit" className="btn" disabled={busy || !active.length}>
            {bill ? 'Save changes' : suggestion && kind === 'subscription' ? 'Save subscription' : 'Save bill'}
          </button>
        )}
        {bill && !stale && (
          <div className={styles.edits}>
            <button type="button" className="btn btn-secondary" disabled={busy || (bill.paused && !account)}
              onClick={() => void submit(
                () => updateBill(bill.id, { paused: !bill.paused }),
                bill.paused ? 'Schedule resumed.' : 'Schedule paused.',
              )}>
              {bill.paused ? 'Resume' : 'Pause'}
            </button>
            <button type="button" className="btn btn-danger" disabled={busy} ref={remove}
              onClick={() => { setDeleting(true); setError('') }}>
              Delete
            </button>
          </div>
        )}
      </form>
      {bill && deleting && (
        <div className={styles.confirm}>
          <h4 id="delete-bill-title">Delete {bill.name}?</h4>
          <p>This removes the {formatMoney(bill.amount)} schedule. Recorded transactions stay in your ledger.</p>
          {error && <p role="alert" className={styles.error}>{error}</p>}
          <div className={styles.edits}>
            <button type="button" className="btn btn-secondary" disabled={busy}
              ref={cancel} aria-describedby="delete-bill-title"
              onClick={() => { setDeleting(false); setError('') }}>
              Cancel
            </button>
            <button type="button" className="btn btn-danger" disabled={busy}
              onClick={() => void submit(() => deleteBill(bill.id), 'Schedule deleted.')}>
              Delete bill
            </button>
          </div>
        </div>
      )}
    </>
  )
}
