import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigationType } from 'react-router-dom'
import { useAuth } from './auth/AuthContext'
import { privatePilot } from './auth/privatePilot'
import { MohrMark } from './components/MohrMark'
import { ThemeToggle } from './components/ThemeToggle'
import { DemoBar } from './demo/DemoBar'
import { demoDocument } from './demo/mode'
import landingStyles from './screens/LandingScreen.module.css'
import styles from './AppShell.module.css'

const NAV_GROUPS = [
  {
    label: 'Overview',
    links: [
      {
        to: '/',
        label: 'Dashboard',
        icon: (
          <>
            <rect x="3" y="3" width="7.5" height="7.5" rx="1.75" />
            <rect x="13.5" y="3" width="7.5" height="7.5" rx="1.75" />
            <rect x="3" y="13.5" width="7.5" height="7.5" rx="1.75" />
            <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.75" />
          </>
        ),
      },
      {
        to: '/transactions',
        label: 'Transactions',
        icon: <path d="M3 7h17l-4-4M21 17H4l4 4" />,
      },
      {
        to: '/budgets',
        label: 'Budgets',
        icon: <path d="M10 3a9 9 0 1 0 11 11H10ZM14 2.5a9 9 0 0 1 7.5 7.5H14Z" />,
      },
      {
        to: '/cash-flow',
        label: 'Cash Flow',
        icon: <path d="m2.5 17 7-7 4.5 4.5L21 7m-6 0h6v6" />,
      },
    ],
  },
  {
    label: 'Planning',
    links: [
      {
        to: '/bills',
        label: 'Bills',
        icon: <path d="M5 3v18l3.5-2 3.5 2 3.5-2 3.5 2V3l-3.5 2L12 3 8.5 5 5 3ZM9 10h6m-6 4h4" />,
      },
      {
        to: '/safe-to-spend',
        label: 'Safe to spend',
        icon: <path d="M3 17a10 10 0 1 1 18 0M12 13l5-5M4 18h16M4 10l2 1m6-8v2m8 5-2 1" />,
      },
    ],
  },
  {
    label: 'Manage',
    links: [
      {
        to: '/accounts',
        label: 'Accounts',
        icon: (
          <>
            <rect x="2" y="5" width="20" height="14" rx="3" />
            <path d="M2 10h20M6 15h4" />
          </>
        ),
      },
      {
        to: '/categories',
        label: 'Categories',
        icon: (
          <>
            <path d="M3 5a2 2 0 0 1 2-2h6.5l9 9a2 2 0 0 1 0 2.8l-5.7 5.7a2 2 0 0 1-2.8 0l-9-9Z" />
            <circle cx="7.8" cy="7.8" r="1.4" />
          </>
        ),
      },
      {
        to: '/connections',
        label: 'Connections',
        icon: (
          <>
            <path d="M10 13a5 5 0 0 0 7.5 0l3-3a4.6 4.6 0 0 0-6.5-6.5l-1.6 1.6" />
            <path d="M14 11a5 5 0 0 0-7.5 0l-3 3a4.6 4.6 0 0 0 6.5 6.5l1.6-1.6" />
          </>
        ),
      },
    ],
  },
]

function NavIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  )
}

const DESKTOP_MEDIA_QUERY = '(min-width: 48rem)'

export function AppShell() {
  const { status } = useAuth()
  const { pathname, hash } = useLocation()
  const navigation = useNavigationType()
  const lastPath = useRef(pathname)

  useLayoutEffect(() => {
    const changed = lastPath.current !== pathname
    lastPath.current = pathname
    // Let anchors and browser history own their scroll positions.
    if (!changed || hash || navigation === 'POP') return
    if (window.scrollX || window.scrollY) {
      window.scrollTo({ left: 0, top: 0, behavior: 'instant' })
    }
  }, [pathname, hash, navigation])

  const authenticated = status === 'authenticated'
  // Marketing chrome belongs only on the signed-out landing; every private
  // route, auth form, and not-found screen keeps the standard shell.
  const publicLanding = !privatePilot && status === 'unauthenticated' && pathname === '/'
  const [menuOpen, setMenuOpen] = useState(false)
  const [previousAuthenticated, setPreviousAuthenticated] = useState(
    authenticated,
  )

  // The shell outlives the session, so drop session-local drawer state when the
  // session ends instead of reopening it for the next user on the same page.
  if (previousAuthenticated !== authenticated) {
    setPreviousAuthenticated(authenticated)
    if (!authenticated) setMenuOpen(false)
  }
  const [isDesktop, setIsDesktop] = useState(
    () =>
      typeof window.matchMedia === 'function' &&
      window.matchMedia(DESKTOP_MEDIA_QUERY).matches,
  )
  const toggleRef = useRef<HTMLButtonElement>(null)
  const navRef = useRef<HTMLElement>(null)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const desktopQuery = window.matchMedia(DESKTOP_MEDIA_QUERY)
    const handleChange = (event: MediaQueryListEvent) => {
      setIsDesktop(event.matches)
      if (event.matches) setMenuOpen(false)
    }
    desktopQuery.addEventListener('change', handleChange)
    return () => desktopQuery.removeEventListener('change', handleChange)
  }, [])

  useEffect(() => {
    if (menuOpen) {
      wasOpenRef.current = true
      return
    }
    const shouldRestore = wasOpenRef.current && authenticated && !isDesktop
    wasOpenRef.current = false
    if (shouldRestore) toggleRef.current?.focus()
  }, [menuOpen, authenticated, isDesktop])

  useEffect(() => {
    if (!(authenticated && menuOpen && !isDesktop)) return
    const collectFocusable = () => {
      const items: HTMLElement[] = []
      if (toggleRef.current) items.push(toggleRef.current)
      if (navRef.current) {
        items.push(
          ...navRef.current.querySelectorAll<HTMLElement>('a[href], button:enabled'),
        )
      }
      return items
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false)
        return
      }
      if (event.key !== 'Tab') return
      const items = collectFocusable()
      if (items.length === 0) return
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement as HTMLElement | null
      const inside = active !== null && items.includes(active)
      if (event.shiftKey) {
        if (active === first || !inside) {
          event.preventDefault()
          last.focus()
        }
      } else if (active === last || !inside) {
        event.preventDefault()
        first.focus()
      }
    }
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    document.addEventListener('keydown', handleKeyDown)
    navRef.current?.querySelector<HTMLElement>('a[href]')?.focus()
    return () => {
      document.body.style.overflow = previousOverflow
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [authenticated, menuOpen, isDesktop])

  return (
    <div
      className={`app-shell${authenticated ? ' is-authenticated' : ''}${
        publicLanding ? ` ${landingStyles.publicLanding}` : ''
      }`}
    >
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className={authenticated ? `site-rail ${styles.rail}` : 'site-rail'}>
        <header className="site-header">
          <div className="site-header-inner">
            <h1 className="brand">
              <Link
                to={privatePilot && !authenticated ? '/login' : '/'}
                onClick={() => setMenuOpen(false)}
              >
                <MohrMark size={36} />
                <span>Mohr</span>
              </Link>
            </h1>
            {publicLanding && (
              <nav className={landingStyles.publicNav} aria-label="Public">
                <a className={landingStyles.publicNavFeatures} href="#sample">
                  Explore a month
                </a>
                <a
                  className={`${landingStyles.publicNavLink} ${landingStyles.publicNavFeatures}`}
                  href="#features"
                >
                  Features
                </a>
                <a className={landingStyles.publicNavFeatures} href="#questions">
                  FAQ
                </a>
                <ThemeToggle />
                <Link className={landingStyles.publicNavLink} to="/login">
                  Sign in
                </Link>
                <Link
                  className={`${landingStyles.primaryAction} ${landingStyles.publicNavCta}`}
                  to="/register"
                >
                  Get started
                </Link>
              </nav>
            )}
            {status === 'unauthenticated' && !publicLanding && <ThemeToggle />}
            {authenticated && (
              <button
                ref={toggleRef}
                type="button"
                className={styles.menu}
                aria-label={menuOpen ? 'Close menu' : 'Menu'}
                aria-expanded={menuOpen}
                aria-controls="primary-nav"
                onClick={() => setMenuOpen((open) => !open)}
              >
                <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
                  <path
                    d={menuOpen ? 'm3 3 12 12M15 3 3 15' : 'M2 4h14M2 9h14M2 14h14'}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
                {menuOpen ? 'Close' : 'Menu'}
              </button>
            )}
          </div>
        </header>
        {authenticated && menuOpen && (
          <button
            type="button"
            className={styles.scrim}
            aria-label="Close navigation"
            tabIndex={-1}
            onClick={() => setMenuOpen(false)}
          />
        )}
        {authenticated && (
          <nav
            id="primary-nav"
            ref={navRef}
            aria-label="Primary"
            className={`${styles.nav}${menuOpen ? ' is-open' : ''}`}
          >
            {NAV_GROUPS.map(({ label, links }) => (
              <div
                key={label}
                className={styles.group}
                role="group"
                aria-labelledby={`nav-${label}`}
              >
                <span id={`nav-${label}`} className={styles.heading}>{label}</span>
                {links.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.to === '/'}
                    onClick={() => setMenuOpen(false)}
                  >
                    <NavIcon>{item.icon}</NavIcon>
                    <span>{item.label}</span>
                  </NavLink>
                ))}
              </div>
            ))}
            <div
              className={`${styles.group} ${styles.utilities}`}
              role="group"
              aria-label="Preferences and data"
            >
              <ThemeToggle labeled />
              {demoDocument ? (
                <a href="/login">
                  <NavIcon>
                    <path d="M13 4h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5M3 12h12M10 7l5 5-5 5" />
                  </NavIcon>
                  <span>Sign in</span>
                </a>
              ) : (
                <a href="/api/auth/export/" onClick={() => setMenuOpen(false)}>
                  <NavIcon>
                    <path d="M12 3v12m-5-5 5 5 5-5M3 15v3a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-3" />
                  </NavIcon>
                  <span>Download data</span>
                </a>
              )}
            </div>
          </nav>
        )}
      </div>
      <main
        id="main"
        className={`site-main${authenticated ? '' : ' site-main-guest'}`}
        tabIndex={-1}
        inert={(authenticated && menuOpen) || undefined}
      >
        {demoDocument && <DemoBar />}
        <Outlet />
      </main>
    </div>
  )
}
