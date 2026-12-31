import { Link } from 'react-router-dom'
import { MohrMark } from '../components/MohrMark'
import { Mohar } from './Mohar'
import { MonthlySample } from './MonthlySample'
import styles from './LandingScreen.module.css'

function StartLink() {
  return (
    <Link className={styles.primaryAction} to="/register">
      Get started
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20">
        <path d="M3 10h14m-6-6 6 6-6 6" stroke="currentColor" strokeWidth="1.65" fill="none" />
      </svg>
    </Link>
  )
}

const features = [
  {
    name: 'Track your accounts',
    icon: 'M3 7.5 12 3l9 4.5V9H3Zm2 5v5m5-5v5m4-5v5m5-5v5M3 21h18',
    detail: 'Keep checking, savings, cash and credit cards together. See how each purchase changes your balance.',
  },
  {
    name: 'Follow the money',
    icon: 'M4 18V9m5 9V4m6 14v-6m5 6V7M2 21h20',
    detail: 'Compare income with spending by month. Mark transfers and card payments to keep them out of your spending totals.',
  },
  {
    name: 'Set a monthly budget',
    icon: 'M10 3a9 9 0 1 0 11 11H10ZM14 2v8h8a9 9 0 0 0-8-8Z',
    detail: 'Choose a limit for each category, from groceries to going out. Check what’s left before your next purchase.',
  },
]

export function LandingScreen() {
  return (
    <div className={styles.landing}>
      <section className={styles.hero} aria-labelledby="landing-headline">
        <div className={styles.heroInner}>
          <div className={styles.heroCopy}>
            <h2 id="landing-headline">
              See where your <em>money went.</em>
            </h2>
            <p>
              Bring your accounts, spending and budgets together.
              Explore seven months of sample data without signing up.
            </p>
            <div className={styles.actions}>
              <StartLink />
              <a className={styles.secondaryAction} href="/demo">
                <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none">
                  <path d="M4.5 3.25a.7.7 0 0 1 1.05-.6l9 5.75a.7.7 0 0 1 0 1.2l-9 5.75a.7.7 0 0 1-1.05-.6Z" stroke="currentColor" strokeWidth="1.6" />
                </svg>
                Try demo
              </a>
            </div>
          </div>
          <Mohar />
        </div>
      </section>
      <section className={styles.demo} aria-labelledby="example-heading">
        <div className={styles.demoCopy}>
          <h2 id="example-heading">A month in <em>Mohr.</em></h2>
          <p>
            Pick a month and open a category. See the purchases behind the
            total and how much of the budget is left.
          </p>
        </div>
        <MonthlySample />
      </section>
      <section id="features" className={styles.features} aria-label="What Mohr helps with" tabIndex={-1}>
        {features.map(({ name, detail, icon }) => (
          <article key={name}>
            <svg viewBox="0 0 24 24" width="27" height="27" aria-hidden="true"
              stroke="currentColor" fill="none" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">
              <path d={icon} />
            </svg>
            <h2>{name}</h2>
            <p>{detail}</p>
          </article>
        ))}
      </section>
      <section id="questions" className={styles.questions} aria-labelledby="questions-heading">
        <h2 id="questions-heading">Before you start</h2>
        <div>
          <details>
            <summary>Do I need to connect a bank?</summary>
            <p>No. Enter an opening balance, then record purchases and income yourself. You can start with a single account.</p>
          </details>
          <details>
            <summary>What does my remaining budget mean?</summary>
            <p>It’s the amount left in the categories you’ve budgeted for this month. For a checking account estimate, open Safe to spend.</p>
          </details>
          <details>
            <summary>Can I see what’s left before payday?</summary>
            <p>Yes. Track recurring bills and subscriptions, then set your next payday and cash cushion. Safe to spend shows your estimate and lets you try a purchase without recording it.</p>
          </details>
          <details>
            <summary>Can I take my data with me?</summary>
            <p>Yes. Choose Export CSV in Transactions to save the results on screen, or Download data to save your full ledger as JSON. Keep both files private.</p>
          </details>
        </div>
      </section>
      <footer className={styles.footer}>
        <div><MohrMark size={30} /> Mohr</div>
        <StartLink />
      </footer>
    </div>
  )
}
