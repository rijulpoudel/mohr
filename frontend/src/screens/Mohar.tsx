import { useState } from 'react'
import coin from '../assets/mohar.webp'
import { MohrMark } from '../components/MohrMark'
import styles from './LandingScreen.module.css'

function Engraving() {
  return (
    <svg className={styles.engraving} viewBox="-250 -230 500 460" fill="none" aria-hidden="true">
      <g stroke="currentColor" strokeWidth=".65">
        <circle r="203" strokeDasharray="1 4.1" />
        <circle r="193" />
        <circle r="191" />
        <path d="M-226 0H-165M226 0H165M0 -221V-155M0 221V155" />
        {Array.from({ length: 16 }, (_, i) => (
          <path key={i} transform={`rotate(${i * 22.5})`} d="M0 -198l4 6-4 6-4-6z" />
        ))}
      </g>
      <g fill="currentColor">
        <path d="m-164 -143 4 15 15 4-15 4-4 15-4-15-15-4 15-4z" />
        <path d="m175 86 6 21 21 6-21 6-6 21-6-21-21-6 21-6z" />
        <path d="m199 74 2 8 8 2-8 2-2 8-2-8-8-2 8-2z" />
      </g>
    </svg>
  )
}

export function Mohar() {
  const [turned, setTurned] = useState(false)
  const label = turned ? 'Turn it back' : 'Flip the coin'
  return (
    <div className={styles.mint}>
      <Engraving />
      <button
        className={styles.coin}
        type="button"
        aria-label={label}
        aria-expanded={turned}
        aria-describedby={turned ? 'about-mohar' : undefined}
        onClick={() => setTurned(!turned)}
      >
        <span className={styles.faces}>
          <img src={coin} width="1024" height="1024" alt="" fetchPriority="high" />
          <span className={styles.origin} aria-hidden={!turned}>
            <MohrMark size={52} />
            <span className={styles.originTitle}>The mohar</span>
            <span id="about-mohar" aria-live="polite">
              {turned && (
                <>
                  Mohr takes its name from the mohar, a coin from Nepal.
                  <span className={styles.syllable}>
                    {' '}Eight petals frame <span lang="ne">मो</span>, the first syllable of its name.
                  </span>
                </>
              )}
            </span>
          </span>
        </span>
        <span className={styles.flip}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 9a8.5 8.5 0 0 0-15-2L3 10m0-6v6h6m-5 5a8.5 8.5 0 0 0 15 2l2-3m0 6v-6h-6" />
          </svg>
          {label}
        </span>
      </button>
    </div>
  )
}
