import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { deleteSpendPlan, saveSpendPlan } from '../api/planning'
import { ApiError, userMessage } from '../api/types'
import { formatMoney } from '../format/money'
import { reportingDate } from '../format/reporting'
import { addDays } from '../planning/calendar'
import { paydayIssue, planAmount } from '../planning/estimate'
import type { PlanningData } from '../planning/types'
import styles from './SafeToSpendScreen.module.css'

const amounts = [
  ['essentials', 'Essentials', 'Groceries, fuel and other daily needs.'],
  ['other', 'Other payments', 'Include card payments or other obligations missing from Bills and planned transactions.'],
  ['cushion', 'Cash cushion', 'What you want to keep in checking after all expenses.'],
] as const

interface Props {
  data: PlanningData
  onCancel: () => void
  onSaved: () => void
  onError: (error: unknown) => void
}

export function PaydayForm({ data: { accounts, plan }, onCancel, onSaved, onError }: Props) {
  const choices = accounts.filter(row => !row.is_archived && row.account_type === 'checking')
  const current = choices.find(row => row.id === plan?.account)
  const [account, setAccount] = useState(current?.id ?? (!plan && choices.length === 1 ? choices[0].id : 0))
  const [payday, setPayday] = useState(plan?.payday ?? '')
  const [money, setMoney] = useState({
    essentials: plan?.essentials ?? '0', other: plan?.other ?? '0', cushion: plan?.cushion ?? '0',
  })
  const [removing, setRemoving] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const today = reportingDate()

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const essentials = planAmount(money.essentials)
    const other = planAmount(money.other)
    const cushion = planAmount(money.cushion)
    const invalidDate = paydayIssue(payday, reportingDate())
    setError('')
    setBusy(true)
    try {
      if (removing && plan) {
        await deleteSpendPlan(plan.account)
      } else if (!account) {
        return setError('Choose a checking account.')
      } else if (invalidDate) {
        return setError(invalidDate)
      } else if (!essentials || !other || !cushion) {
        return setError('Enter each reserve in dollars and cents. Use 0 for none.')
      } else {
        await saveSpendPlan({ account, payday, essentials, other, cushion })
      }
      onSaved()
    } catch (error) {
      onError(error)
      setError(error instanceof ApiError
        ? Object.values(error.fieldErrors).flat()[0] ?? userMessage(error)
        : 'We couldn’t save your changes. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className={styles.setup}>
      <div className={styles.intro}>
        <span className={styles.eyebrow}>Before payday</span>
        <h3>How much can I spend?</h3>
        <p>Start with one checking account. We’ll set aside scheduled bills, pending charges and planned expenses through payday, including that day.</p>
        <p>Add only what’s missing. Future income, savings and unused credit stay out of the estimate.</p>
        <Link to="/bills">Review bills and subscriptions →</Link>
      </div>
      <form className={`sheet ${styles.form}`} onSubmit={submit} noValidate>
        <h3>{removing ? 'Remove your plan?' : 'Payday plan'}</h3>
        {removing ? <p>This removes your saved payday and reserves. You’ll keep all bills and transactions.</p>
          : choices.length === 0 ? (
            <>
              <p>Add a checking account with a posted balance to get started.</p>
              <Link className="btn" to="/accounts#account-create-heading">Add checking account</Link>
            </>
          ) : (
            <>
              <div className="form-field">
                <label htmlFor="spend-account">Checking account</label>
                <select id="spend-account" className="select" value={account} disabled={busy}
                  onChange={event => setAccount(Number(event.target.value))}>
                  <option value="0">Choose an account</option>
                  {choices.map(row => (
                    <option key={row.id} value={row.id}>
                      {row.name} · {row.sync_status === 'importing' ? 'Importing' : formatMoney(row.current_balance)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="spend-day">Next payday</label>
                <input className="input" type="date" id="spend-day" min={today} max={addDays(today, 366)}
                  value={payday} onChange={event => setPayday(event.target.value)} disabled={busy} />
              </div>
              {amounts.map(([key, label, hint]) => (
                <div key={key} className={`form-field ${styles.amountField}`}>
                  <label htmlFor={'spend-' + key}>{label}</label>
                  <p id={'hint-' + key}>{hint}</p>
                  <div className={styles.moneyField}>
                    <span aria-hidden="true">$</span>
                    <input id={'spend-' + key} className="input" inputMode="decimal" disabled={busy}
                      aria-describedby={'hint-' + key} value={money[key]} onFocus={e => e.target.select()}
                      onChange={event => setMoney({ ...money, [key]: event.target.value })} />
                  </div>
                </div>
              ))}
            </>
          )}
        {error && <p role="alert" className={styles.warning}>{error}</p>}
        <div className={styles.buttons}>
          {(removing || choices.length > 0) && (
            <button type="submit" className="btn" disabled={busy}>
              {busy ? 'Saving…' : removing ? 'Confirm removal' : 'Save plan'}
            </button>
          )}
          {plan && (
            <button type="button" className="btn btn-secondary" disabled={busy}
              onClick={() => removing ? setRemoving(false) : onCancel()}>Cancel</button>
          )}
          {plan && !removing && (
            <button className={styles.remove} type="button" onClick={() => setRemoving(true)} disabled={busy}>Remove plan</button>
          )}
        </div>
      </form>
    </section>
  )
}
