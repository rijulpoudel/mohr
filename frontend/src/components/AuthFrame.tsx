import { useState, type InputHTMLAttributes, type ReactNode } from 'react'
import { MohrSeal } from './MohrSeal'
import styles from './AuthFrame.module.css'

export function AuthFrame({ children, create = false }: { children: ReactNode; create?: boolean }) {
  return (
    <div className={styles.frame}>
      <div className={styles.intro}>
        <MohrSeal className={styles.seal} />
        <div>
          <p className={styles.title}>
            {create ? 'Start with one account.' : 'Your month, in one place.'}
          </p>
          <p>
            {create
              ? 'Enter a starting balance and add your first expense. You can use Mohr without connecting a bank.'
              : 'Review recent purchases, check your balances and see what’s left in each budget.'}
          </p>
        </div>
      </div>
      <div className={`screen ${styles.form}`}>{children}</div>
    </div>
  )
}

export function PasswordInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const [revealed, setRevealed] = useState(false)
  return (
    <div className={styles.password}>
      <input {...props} type={revealed ? 'text' : 'password'} />
      <button
        type="button"
        aria-label={revealed ? 'Hide password' : 'Show password'}
        aria-controls={props.id}
        onClick={() => setRevealed(value => !value)}
      >
        {revealed ? 'Hide' : 'Show'}
      </button>
    </div>
  )
}
