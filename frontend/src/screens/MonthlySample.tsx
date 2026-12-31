import { useRef, useState } from 'react'
import styles from './LandingScreen.module.css'

// Fictional whole-dollar purchases. The ring, itemized list and budget all
// come from the same entries and never read a visitor's financial data.
const categories = [
  { name: 'Housing', budget: 1050, color: 'var(--color-accent)', purchases: ['Rent', 'Electricity'] },
  { name: 'Food', budget: 450, color: 'var(--color-positive)', purchases: ['Market groceries', 'Lunch', 'Coffee'] },
  { name: 'Transit', budget: 250, color: 'var(--color-ochre)', purchases: ['Train pass', 'Rideshare'] },
  { name: 'Other', budget: 450, color: 'var(--color-info)', purchases: ['Textbooks', 'Concert ticket', 'Laundry'] },
]

const statements = [
  { month: 'May', amounts: [[900, 74], [218, 105, 22], [90, 38], [85, 40, 30]] },
  { month: 'June', amounts: [[900, 60], [210, 69, 32], [90, 44], [120, 73, 30]] },
  { month: 'July', amounts: [[900, 80], [245, 86, 33], [90, 82], [130, 70, 32]] },
]

const dollars = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
})

function sum(values: number[]) {
  return values.reduce((total, value) => total + value, 0)
}

export function MonthlySample() {
  const [statement, setStatement] = useState(statements[2])
  const [selected, setSelected] = useState<number | null>(null)
  const focusTarget = useRef<number | 'back' | null>(null)
  const totals = statement.amounts.map(sum)
  const category = selected === null ? null : categories[selected]
  const spending = selected === null ? sum(totals) : totals[selected]
  const budget = category?.budget ?? sum(categories.map((entry) => entry.budget))

  function focusWhenMounted(element: HTMLButtonElement | null, target: number | 'back') {
    if (element && focusTarget.current === target) {
      element.focus({ preventScroll: true })
      focusTarget.current = null
    }
  }

  return (
    <section id="sample" tabIndex={-1} aria-label="Monthly spending sample" className={styles.sample}>
      <header className={styles.sampleHeader}>
        <span className={styles.sampleTitle}>Spending</span>
        <span className={styles.tag}>Sample data</span>
        <label className={styles.month}>
          <select
            aria-label="Sample month"
            value={statement.month}
            onChange={(event) => setStatement(statements[event.target.selectedIndex])}
          >
            {statements.map(({ month }) => <option key={month}>{month}</option>)}
          </select>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
            <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" />
          </svg>
        </label>
      </header>
      <div className={styles.breakdown}>
        <div className={styles.chart}>
          <svg aria-hidden="true" viewBox="0 0 176 176" width="176" height="176">
            {categories.map(({ name, color }, index) => {
              const total = sum(totals)
              const length = (totals[index] * 100) / total
              const offset = (sum(totals.slice(0, index)) * 100) / total
              return (
                <circle key={name} cx="88" cy="88" r="75" fill="none"
                  transform="rotate(-90 88 88)" pathLength="100"
                  stroke={color} strokeWidth="19" strokeDasharray={String(length - 0.85) + ' 100'}
                  strokeDashoffset={-offset - 0.425}
                  opacity={selected === null || index === selected ? 1 : 0.16} />
              )
            })}
          </svg>
          <div className={styles.chartLabel} aria-live="polite" aria-atomic="true">
            <span>{category?.name ?? 'Total spent'}</span>
            <strong>{dollars.format(spending)}</strong>
          </div>
        </div>
        {selected === null ? (
          <div className={styles.legend}>
            {categories.map(({ name, color }, index) => (
              <button key={name} type="button"
                ref={(el) => focusWhenMounted(el, index)}
                onClick={() => {
                  focusTarget.current = 'back'
                  setSelected(index)
                }}>
                <span className={styles.dot} style={{ background: color }} />
                {name}
                <strong>{dollars.format(totals[index])}</strong>
                <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16">
                  <path d="m6 4 4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" />
                </svg>
              </button>
            ))}
          </div>
        ) : (
          <div className={styles.items}>
            <button type="button" ref={(el) => focusWhenMounted(el, 'back')}
              onClick={() => {
                focusTarget.current = selected
                setSelected(null)
              }}>
              <span aria-hidden="true">←</span> All spending
            </button>
            {categories[selected].purchases.map((purchase, index) => (
              <div key={purchase}>
                {purchase}<strong>{dollars.format(statement.amounts[selected][index])}</strong>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className={styles.budget}>
        <div>
          <span>{category?.name ?? 'Monthly'} budget</span>
          <strong>{dollars.format(budget - spending)} left</strong>
        </div>
        <progress aria-label="Budget spent" value={spending} max={budget} />
        <small>{dollars.format(spending)} of {dollars.format(budget)} spent</small>
      </div>
    </section>
  )
}
