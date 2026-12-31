import { useEffect } from 'react'
import styles from './DemoBar.module.css'

export function DemoBar() {
  useEffect(() => {
    // Back can restore the entire previous document, including its edited ledger.
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload()
    }
    window.addEventListener('pageshow', onPageShow)
    return () => window.removeEventListener('pageshow', onPageShow)
  }, [])

  return (
    <section className={styles.bar} aria-label="Demo controls">
      <div className={styles.label}>
        <strong>Demo</strong>
        Sample data resets on refresh.
      </div>
      <div className={styles.actions}>
        <button type="button" onClick={() => window.location.reload()}>
          <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
            <path d="M3 8a7 7 0 1 1 .4 5M3 3v5h5" />
          </svg>
          Reset demo
        </button>
        <a href="/">Exit demo</a>
        <a className={styles.signup} href="/register">Create account</a>
      </div>
    </section>
  )
}
