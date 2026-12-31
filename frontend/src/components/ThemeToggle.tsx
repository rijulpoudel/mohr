import { useState } from 'react'
import styles from './ThemeToggle.module.css'

export function ThemeToggle({ labeled = false }: { labeled?: boolean }) {
  // The page sets this before the first paint, even if storage is unavailable.
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark')
  const next = dark ? 'light' : 'dark'
  const label = `Switch to ${next} theme`

  function switchTheme() {
    document.documentElement.dataset.theme = next
    const tint = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    if (tint) tint.content = next === 'dark' ? '#181413' : '#f8f4eb'
    setDark(next === 'dark')
    try {
      localStorage.setItem('mohr-theme', next)
    } catch {
      // Keep the choice for this page when the browser blocks storage.
    }
  }

  return (
    <button
      className={`theme-toggle ${styles.toggle} ${labeled ? styles.row : styles.icon}`}
      type="button"
      aria-label={label}
      title={label}
      onClick={switchTheme}
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
        strokeLinecap="round"
        aria-hidden="true"
        focusable="false"
      >
        {dark ? (
          <>
            <circle cx="12" cy="12" r="4.5" />
            <path d="M12 1.5v3m0 15v3M1.5 12h3m15 0h3M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
          </>
        ) : (
          <>
            <path d="M10.3 2.8a9.3 9.3 0 1 0 10.9 10.9A7.9 7.9 0 0 1 10.3 2.8Z" />
            <path d="m17.9 1.5 1.2 3.3 3.4 1.3-3.4 1.2-1.2 3.4-1.3-3.4-3.3-1.2 3.3-1.3Z" fill="currentColor" stroke="none" />
          </>
        )}
      </svg>
      {labeled && <span>{dark ? 'Light theme' : 'Dark theme'}</span>}
    </button>
  )
}
