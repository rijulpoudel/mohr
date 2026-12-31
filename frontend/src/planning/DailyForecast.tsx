import { useState } from 'react'
import { formatMoney } from '../format/money'
import { formatDay } from './calendar'
import { centsString } from './estimate'
import { withPurchase, type Forecast, type ForecastDay, type ForecastItem } from './forecast'
import styles from './DailyForecast.module.css'

const money = (cents: bigint) => formatMoney(centsString(cents))
const shortDate = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' })
const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' })
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const label = (cents: bigint) => cents > -100000n && cents < 100000n
  ? money(cents) : (cents < 0n ? '−$' : '$') + compact.format((cents < 0n ? -cents : cents) / 100n)

// Each point is an end-of-day balance. Only the final SVG coordinates use numbers.
function scale(days: ForecastDay[], cushion: bigint) {
  const first = days[0].balance
  const last = days.at(-1)!.balance
  const span = first - last
  // A distant cushion would flatten small changes. Keep its exact value in the key.
  const low = cushion < last && last - cushion <= span ? cushion : last
  const high = cushion > first && cushion - first <= span ? cushion : first
  const flat = high === low
  const y = (cents: bigint) => flat ? 50 : Number((high - cents) * 10000n / (high - low)) / 100
  const x = (index: number) => index * 100 / (days.length - 1)
  const ticks = flat ? [first] : [high, low]
  const exact = !flat && label(high) === label(low)
  const line = days.map((day, i) => i ? 'H' + x(i) + 'V' + y(day.balance) : 'M0 ' + y(day.balance)).join(' ')
  return { x, y, line, ticks, exact, showCushion: cushion >= low && cushion <= high, showZero: high > 0n && low < 0n }
}

type Selection = { forecast: Forecast; index: number; select: (index: number) => void }

function BalancePlot({ forecast: { days, cushion }, index, select }: Selection) {
  const { x, y, line, ticks, exact, showCushion, showZero } = scale(days, cushion)
  const day = days[index]
  const last = days.length - 1
  const mid = Math.floor(last / 2)
  return (
    <div className={styles.chart}>
      <div className={styles.key}>
        <span>Closing balance</span>
        <span data-line={showCushion}>Cushion {money(cushion)}</span>
      </div>
      <div className={styles.plot}>
        <div className={styles.axis} aria-hidden="true">
          {ticks.map(cents => (
            <span key={String(cents)} style={{ top: y(cents) + '%' }}>{exact ? money(cents) : label(cents)}</span>
          ))}
        </div>
        <div className={styles.graph}>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <path className={styles.grid} d="M0 0H100 M0 50H100 M0 100H100" />
            <path className={styles.fill} d={line + 'V100H0Z'} />
            {showCushion && <path className={styles.cushion} d={'M0 ' + y(cushion) + 'H100'} />}
            {showZero && <path className={styles.zero} d={'M0 ' + y(0n) + 'H100'} />}
            <path className={styles.line} d={line} />
            <path className={styles.marker} d={'M' + x(index) + ' 0V100'} />
          </svg>
          {days.length <= 32 && days.map((d, i) => (
            <span key={d.date} className={styles.dot} data-low={d.balance < cushion}
              style={{ left: x(i) + '%', top: y(d.balance) + '%' }} />
          ))}
          <span className={styles.cursor} style={{ left: x(index) + '%', top: y(day.balance) + '%' }} />
          <input aria-label="Forecast day" type="range" min={0} max={last} step={1} value={index}
            aria-valuetext={formatDay(day.date) + ', projected balance ' + money(day.balance)}
            onChange={event => select(event.target.valueAsNumber)} />
        </div>
        <div className={styles.jumps}>
          <button type="button" onClick={() => select(0)}>Today</button>
          {last % 2 === 0 && <span aria-hidden="true">{shortDate.format(new Date(days[mid].date))}</span>}
          <button type="button" onClick={() => select(last)}>Payday</button>
        </div>
      </div>
    </div>
  )
}

function detail(item: ForecastItem) {
  const labels = { bill: 'Bill', subscription: 'Subscription', pending: 'Pending', planned: 'Planned' }
  if (item.kind === 'essentials' || item.kind === 'other' || item.kind === 'purchase') return ''
  const parts = [labels[item.kind]]
  if (item.matched) parts.push('Matched')
  if (item.originalDate) parts.push(formatDay(item.originalDate))
  return parts.join(' · ')
}

function DayDetail({ forecast: { days, opening, cushion }, index, select }: Selection) {
  const day = days[index]
  const start = index === 0 ? opening : days[index - 1].balance
  return (
    <div className={styles.day}>
      <div className={styles.step}>
        {days.length > 1 && <button type="button" aria-label="Previous day" disabled={index === 0}
          onClick={() => select(index - 1)}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M13 4l-6 6 6 6" /></svg></button>}
        <time dateTime={day.date} aria-live="polite" aria-atomic="true">
          {days.length > 365 ? formatDay(day.date) : weekday.format(new Date(day.date))}
        </time>
        {days.length > 1 && <button type="button" aria-label="Next day" disabled={index === days.length - 1}
          onClick={() => select(index + 1)}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 4l6 6-6 6" /></svg></button>}
      </div>
      <div className={styles.amount} aria-live="polite" aria-atomic="true">
        <strong data-low={day.balance < cushion}>{money(day.balance)}</strong>
        <span>Projected end of day</span>
      </div>
      <dl className={styles.items}>
        <div><dt>{index ? 'Starting balance' : 'Posted balance'}</dt><dd>{money(start)}</dd></div>
        {day.items.map((item, i) => {
          const info = detail(item)
          return (
            <div key={i}>
              <dt><span>{item.name}</span>{info && <small>{info}</small>}</dt>
              <dd>{money(-item.cents)}</dd>
            </div>
          )
        })}
      </dl>
      {!day.items.length && <p className={styles.empty}>No charges expected.</p>}
    </div>
  )
}

function DailyTable({ forecast: { days, opening, cushion } }: { forecast: Forecast }) {
  const [open, setOpen] = useState(false)
  return (
    <details className={styles.ledger} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>Daily balances</summary>
      {open && <div className={styles.scroll} role="group" aria-label="Forecast table" tabIndex={0}>
        <table aria-label="Daily checking balances">
          <thead><tr><th scope="col">Date</th><th scope="col">Change</th><th scope="col">Closing balance</th></tr></thead>
          <tbody>
            {days.map((day, i) => (
              <tr key={day.date}>
                <th scope="row"><time dateTime={day.date}>{formatDay(day.date)}</time></th>
                <td>{money(day.balance - (i === 0 ? opening : days[i - 1].balance))}</td>
                <td data-low={day.balance < cushion}>
                  {money(day.balance)}
                  {day.balance < cushion && <small>{day.balance < 0n ? 'Below zero' : 'Below cushion'}</small>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>}
    </details>
  )
}

export function DailyForecast({ forecast: base, purchase }: { forecast: Forecast; purchase: bigint }) {
  const forecast = withPurchase(base, purchase)
  const { days, cushion } = forecast
  const [index, select] = useState(0)
  const selection = { forecast, index: Math.min(index, days.length - 1), select }
  const below = days.findIndex(day => day.balance < cushion)
  const short = days.findIndex(day => day.balance < 0n)
  const last = days.at(-1)!
  const firstDate = days[0].date.slice(0, 4) === last.date.slice(0, 4)
    ? shortDate.format(new Date(days[0].date)) : formatDay(days[0].date)
  return (
    <section className={`sheet ${styles.forecast}`} aria-labelledby="forecast-title">
      <div className={styles.head}>
        <div>
          <h3 id="forecast-title">Daily balance forecast</h3>
          <p>{days.length === 1 ? 'Payday is today' : firstDate + ' – ' + formatDay(last.date)} · Before income</p>
        </div>
        {purchase > 0n && <strong className={styles.scenario}>With a {money(purchase)} purchase today</strong>}
      </div>
      {below !== -1 && (
        <div className={styles.risk}>
          {cushion > 0n && <button type="button" onClick={() => select(below)}>Below cushion from {formatDay(days[below].date)} →</button>}
          {short !== -1 && <button type="button" onClick={() => select(short)}>Below zero from {formatDay(days[short].date)} →</button>}
        </div>
      )}
      <div className={styles.body}>
        {days.length > 1 && <BalancePlot {...selection} />}
        <DayDetail {...selection} />
      </div>
      <div className={styles.foot}>
        <DailyTable forecast={forecast} />
        <details>
          <summary>How dates work</summary>
          <p>{days.length === 1 ? 'Essentials count today.' : 'We spread essentials evenly over all ' + days.length + ' days.'}
            Other payments, overdue items and pending holds count today. Matched charges count once,
            using the larger amount on the earliest date. Your cash cushion stays in checking.</p>
        </details>
      </div>
    </section>
  )
}
