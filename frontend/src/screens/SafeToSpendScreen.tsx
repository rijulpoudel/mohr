import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { fetchPlanning } from '../api/planning'
import { MohrSeal } from '../components/MohrSeal'
import { demoDocument } from '../demo/mode'
import { decimalToCents, formatMoney, sumMoney } from '../format/money'
import { reportingDate } from '../format/reporting'
import { addDays, formatDay } from '../planning/calendar'
import { DailyForecast } from '../planning/DailyForecast'
import {
  centsString, estimate, matchOptions, planAmount, possibleOverlap,
  type Matches, type Reservation,
} from '../planning/estimate'
import type { PlanningData, SpendPlan } from '../planning/types'
import { usePlanning } from '../planning/usePlanning'
import { PaydayForm } from './PaydayForm'
import styles from './SafeToSpendScreen.module.css'

function money(value: bigint) {
  return formatMoney(centsString(value))
}

const kinds = { subscription: 'Subscription', bill: 'Bill', pending: 'Pending', planned: 'Planned' }
const reviewLifetime = 15 * 60_000

function Commitments({ rows, matches, onMatch, today, paid }: {
  rows: Reservation[]
  paid: string[]
  matches: Matches
  onMatch: (next: Matches) => void
  today: string
}) {
  return (
    <section className={`sheet ${styles.commitments}`} aria-labelledby="reserved-title">
      <div className={styles.heading}>
        <h3 id="reserved-title">Bills and upcoming charges</h3>
        <Link to="/bills">Manage bills →</Link>
      </div>
      {!!paid.length && (
        <div className={styles.paid}>
          <span>
            <strong>{formatMoney(sumMoney(paid))} paid</strong>
            {' · '}{paid.length} {paid.length === 1 ? 'match' : 'matches'} in the last 30 days, already in your posted balance.
          </span>
          <Link to="/bills#matched-payments">Review matched payments</Link>
        </div>
      )}
      {rows.length === 0 ? (
        <p>No scheduled bills, pending debits or planned expenses for this account through payday.</p>
      ) : (
        <ul>
          {rows.map(row => {
            const choices = matchOptions(row, rows)
            const possible = possibleOverlap(row, choices)
            const selection = matches[row.key] ?? (possible ? '' : 'separate')
            const name = row.name || kinds[row.kind] + ' expense'
            const matched = matches[row.key] && matches[row.key] !== 'separate'
            return (
              <li key={row.key}>
                <div className={styles.charge}>
                  <time dateTime={row.date}>{formatDay(row.date)}</time>
                  <div>
                    <strong>{name}</strong>
                    <small>{kinds[row.kind]}
                      {row.date < today && row.kind !== 'pending' && <span className={styles.warning}> · Past due</span>}
                      {matched && ' · Matched'}
                    </small>
                  </div>
                  <strong>{money(row.cents)}</strong>
                </div>
                {choices.length > 0 && (
                  <div className={styles.match}>
                    <label htmlFor={row.key}>{possible ? 'Possible overlap' : 'Already listed?'}</label>
                    <select id={row.key} className="select" aria-label={'Match ' + name + ' · ' + kinds[row.kind] + ' on ' + formatDay(row.date)}
                      value={selection} onChange={event => onMatch({ ...matches, [row.key]: event.target.value })}>
                      {possible && <option value="">Choose how to count this</option>}
                      <option value="separate">Count separately</option>
                      {choices.map(item => (
                        <option value={item.key} key={item.key} disabled={rows.some(other =>
                          other.kind === row.kind && other.key !== row.key && matches[other.key] === item.key
                        )}>
                          {kinds[item.kind]} · {item.name || 'Expense'} · {formatDay(item.date)} · {money(item.cents)}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {rows.some(row => matchOptions(row, rows).length > 0) && (
        <p>Match a charge only if it covers the same payment. We reserve the larger amount once. Matches last for this visit.</p>
      )}
    </section>
  )
}

function Preview({ available, projected, draft, setDraft, cents }: {
  available: bigint
  projected: bigint
  draft: string
  setDraft: (value: string) => void
  cents: bigint | null
}) {
  function impact() {
    if (!draft) return 'Preview only. This won’t add a transaction.'
    if (cents === null) return 'Use a nonnegative amount with up to two decimals. The forecast shows your saved plan.'
    if (projected < cents) return money(cents - projected) + ' short in checking before payday.'
    if (available < cents) return money(cents - available) + ' below your cash cushion.'
    return money(available - cents) + ' left above your cushion.'
  }
  return (
    <div className={styles.preview}>
      <div>
        <h3>Try a purchase</h3>
        <p role="status" className={typeof cents === 'bigint' && cents > available ? styles.warning : undefined}>
          {impact()}
        </p>
      </div>
      <div className={styles.moneyField}>
        <span aria-hidden="true">$</span>
        <input aria-label="Purchase amount" className="input" placeholder="0.00" inputMode="decimal"
          autoComplete="off" value={draft} onChange={event => setDraft(event.target.value)} />
      </div>
    </div>
  )
}

function Breakdown({ plan, balance, projected, reserved, onEdit }: {
  plan: SpendPlan
  balance?: string
  projected: bigint | null
  reserved: bigint | null
  onEdit: () => void
}) {
  return (
    <section className={`sheet ${styles.breakdown}`}>
      <div className={styles.heading}>
        <h3>Payday plan</h3>
        <button type="button" onClick={onEdit}>Edit plan</button>
      </div>
      <dl>
        <div><dt>Posted balance</dt><dd>{balance ? formatMoney(balance) : '—'}</dd></div>
        <div><dt>Bills and charges</dt><dd>{reserved !== null ? money(-reserved) : 'Review'}</dd></div>
        <div><dt>Essentials</dt><dd>{money(-decimalToCents(plan.essentials))}</dd></div>
        <div><dt>Other payments</dt><dd>{money(-decimalToCents(plan.other))}</dd></div>
        <div className={styles.subtotal}>
          <dt>Projected checking</dt>
          <dd className={projected !== null && projected < 0n ? styles.warning : undefined}>
            {projected !== null ? money(projected) : '—'}
          </dd>
        </div>
        <div><dt>Cash cushion</dt><dd>{money(-decimalToCents(plan.cushion))}</dd></div>
      </dl>
      <p>Includes bills due on payday before income arrives. Savings, unused credit and future deposits stay out.</p>
    </section>
  )
}

function SpendReview({ data, plan, onEdit, reload, handleError }: {
  data: PlanningData
  plan: SpendPlan
  onEdit: () => void
  reload: () => void
  handleError: (error: unknown) => void
}) {
  const [matches, setMatches] = useState<Matches>({})
  const [draft, setDraft] = useState('')
  const amount = planAmount(draft)
  const purchase = amount === null ? null : decimalToCents(amount)
  const [now, setNow] = useState(Date.now)
  const [review, setReview] = useState<{ date: string, time: number } | null>(null)
  const [checking, setChecking] = useState(false)
  const [failed, setFailed] = useState(false)
  const request = useRef<AbortController | null>(null)
  const account = data.accounts.find(row => row.id === plan.account)
  const today = reportingDate()
  const result = estimate(data, plan, today, now, matches)
  const bills = new Set(data.bills.filter(bill => bill.account === plan.account).map(bill => bill.id))
  const since = addDays(today, -29)
  const paid = (data.payments ?? []).filter(row =>
    !row.ignored && bills.has(row.bill) && row.date >= since && row.due_date <= plan.payday)
    .map(row => row.amount)
  const { available, projected, reserved, problem } = result
  const reviewed = demoDocument || (review !== null && review.date === today &&
    now >= review.time && now - review.time < reviewLifetime)
  const refreshOnReturn = useEffectEvent(reload)

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    function expire() {
      if (document.hidden) {
        request.current?.abort()
        setChecking(false)
        setReview(null)
      } else {
        setNow(Date.now())
        refreshOnReturn()
      }
    }
    document.addEventListener('visibilitychange', expire)
    return () => {
      request.current?.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', expire)
    }
  }, [])

  async function confirm() {
    const controller = new AbortController()
    request.current = controller
    setChecking(true)
    setFailed(false)
    try {
      const latest = await fetchPlanning(controller.signal)
      if (controller.signal.aborted) return
      // Do not apply a prior acknowledgement to a balance or schedule that changed.
      if (JSON.stringify(latest) !== JSON.stringify(data) || today !== reportingDate()) {
        reload()
        return
      }
      const time = Date.now()
      setDraft('')
      setNow(time)
      setReview({ time, date: today })
    } catch (error) {
      if (controller.signal.aborted) return
      handleError(error)
      setFailed(true)
    } finally {
      if (!controller.signal.aborted) setChecking(false)
    }
  }

  const show = reviewed && available !== null && projected !== null
  const shortfall = projected !== null && projected < 0n
  const belowCushion = available !== null && available < 0n
  return (
    <div className={styles.layout}>
      <section aria-label="Before payday" className={`sheet ${styles.card}`}>
        <div className={`${styles.hero} ${show && belowCushion ? styles.deficit : ''}`}>
          <MohrSeal className={styles.seal} />
          <div className={styles.eyebrow}>{account?.name ?? 'Checking'} · Through {formatDay(plan.payday)}</div>
          {show ? (
            <div role="status">
              <strong className={styles.figure}>
                {money(shortfall ? -projected : belowCushion ? -available : available)}
              </strong>
              <p>{shortfall ? 'Estimated checking shortfall' : belowCushion
                ? 'Below your cash cushion' : 'Estimated spending room'}</p>
            </div>
          ) : (
            <>
              <h3>{problem ? 'Estimate on hold' : 'Check your balance'}</h3>
              <p>{problem ?? 'Confirm today’s posted balance, unpaid bills and reserves. Check that each payment appears only once.'}</p>
            </>
          )}
          <small>{account?.sync_status === 'manual'
            ? (demoDocument ? 'Sample ledger' : 'Manual ledger') + ' · ' + formatDay(today)
            : account?.last_synced_at
              ? 'Bank sync · ' + new Date(account.last_synced_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
              : 'No confirmed bank sync'}</small>
        </div>
        {show ? <Preview available={available} projected={projected} draft={draft} setDraft={setDraft} cents={purchase} /> : (
          <div className={styles.confirm}>
            {!problem && (
              <button type="button" className="btn" disabled={checking} onClick={confirm}>
                {checking ? 'Checking…' : 'Confirm and calculate'}
              </button>
            )}
            {problem && (account?.sync_status === 'stale' || account?.sync_status === 'importing') &&
              <Link to="/connections">View connections →</Link>}
            {problem && <button className="btn btn-secondary" type="button" onClick={reload}>Refresh</button>}
            {failed && <p role="alert">We couldn’t check your latest balance. Please try again.</p>}
          </div>
        )}
      </section>
      {show && result.forecast && <DailyForecast forecast={result.forecast} purchase={purchase ?? 0n} />}
      <Breakdown plan={plan} balance={account?.sync_status === 'importing' ? undefined : account?.current_balance}
        projected={reviewed ? projected : null} reserved={reserved} onEdit={onEdit} />
      {(!problem || result.rows.length > 0) && (
        <Commitments rows={result.rows} paid={paid} today={today} matches={matches} onMatch={next => {
          request.current?.abort()
          setChecking(false)
          setMatches(next)
          setDraft('')
          setReview(null)
        }} />
      )}
    </div>
  )
}

export function SafeToSpendScreen() {
  const { data, loading, error, reload, handleError } = usePlanning()
  const [editing, setEditing] = useState(false)
  const [notice, setNotice] = useState('')
  function refresh(message: string) {
    setNotice(message)
    setEditing(false)
    reload()
  }
  return (
    <div className={`screen ${styles.workspace}`}>
      <header className="page-heading">
        <h2>Safe to spend</h2>
        <Link to="/bills">Bills &amp; subscriptions →</Link>
      </header>
      {error ? (
        <div role="alert">{error} <button className="btn" onClick={reload}>Retry</button></div>
      ) : loading || !data ? <p role="status">Loading your plan…</p> : (
        <>
          {notice && <p role="status" className={styles.notice}>{notice}</p>}
          {editing || !data.plan ? (
            <PaydayForm data={data} onCancel={() => setEditing(false)}
              onSaved={() => refresh('')} onError={handleError} />
          ) : (
            <SpendReview data={data} plan={data.plan} onEdit={() => { setEditing(true); setNotice('') }}
              reload={() => refresh('Review the latest balance and payments before you continue.')}
              handleError={handleError} />
          )}
        </>
      )}
    </div>
  )
}
