import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MohrMark } from './components/MohrMark'
import landingStyles from './screens/LandingScreen.module.css'
import {
  deferred,
  emptyResponse,
  installFetchMock,
  jsonResponse,
  renderApp,
  setCsrfCookie,
} from './test/testUtils'

function authenticatedHandler(url: string) {
  if (url === '/api/auth/me/') {
    return jsonResponse({ id: 1, email: 'student@example.com' })
  }
  if (url === '/api/dashboard/summary/') {
    return jsonResponse({
      total_balance: '0.00',
      current_month_income: '0.00',
      current_month_expenses: '0.00',
      total_budgeted: '0.00',
      remaining_budget: '0.00',
      recent_transactions: [],
    })
  }
  if (url === '/api/accounts/') return jsonResponse([])
  return jsonResponse({}, 404)
}

function guestHandler(url: string) {
  if (url === '/api/auth/me/') return jsonResponse({}, 401)
  return jsonResponse({}, 404)
}

function sessionEndHandler(url: string, logout: Promise<Response>) {
  if (url === '/api/auth/me/') {
    return jsonResponse({ id: 1, email: 'student@example.com' })
  }
  if (url === '/api/dashboard/summary/') {
    return jsonResponse({
      total_balance: '0.00',
      current_month_income: '0.00',
      current_month_expenses: '0.00',
      total_budgeted: '0.00',
      remaining_budget: '0.00',
      recent_transactions: [],
    })
  }
  if (url === '/api/auth/csrf/') {
    setCsrfCookie()
    return jsonResponse({ detail: 'CSRF cookie set.' })
  }
  if (url === '/api/auth/login/') {
    return jsonResponse({ id: 1, email: 'student@example.com' })
  }
  if (url === '/api/auth/logout/') return logout
  return jsonResponse({}, 404)
}

async function signOutWithDrawerOpen() {
  const logout = deferred<Response>()
  installFetchMock((url) => sessionEndHandler(url, logout.promise))
  const user = userEvent.setup()
  renderApp('/')

  await user.click(await screen.findByRole('button', { name: 'Profile' }))
  await screen.findByText('Signed in as student@example.com')
  await user.click(screen.getByRole('button', { name: 'Sign out' }))

  // Open the drawer while sign-out is in flight. Once open, the
  // drawer makes the rest of the page, including Profile, inert.
  const toggle = screen.getByRole('button', { name: 'Menu' })
  await user.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(document.body.style.overflow).toBe('hidden')
  await act(async () => logout.resolve(emptyResponse(204)))
  return user
}

function installDesktopMediaQuery(initialMatches = false) {
  const listeners = new Set<(event: { matches: boolean }) => void>()
  const mql = {
    matches: initialMatches,
    media: '(min-width: 48rem)',
    onchange: null,
    addEventListener: vi.fn((type: string, listener: () => void) => {
      if (type === 'change') listeners.add(listener)
    }),
    removeEventListener: vi.fn((type: string, listener: () => void) => {
      if (type === 'change') listeners.delete(listener)
    }),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => {
      expect(query).toBe('(min-width: 48rem)')
      return mql
    }),
  )
  return {
    mql,
    listenerCount: () => listeners.size,
    fireChange(matches: boolean) {
      mql.matches = matches
      for (const listener of [...listeners]) listener({ matches })
    },
  }
}

describe('application shell navigation', () => {
  it('puts the ledger beside the dashboard and keeps setup links together', async () => {
    installFetchMock(authenticatedHandler)
    renderApp('/accounts')
    const nav = await screen.findByRole('navigation', { name: 'Primary' })
    expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Dashboard', 'Transactions', 'Budgets', 'Cash Flow',
      'Bills', 'Safe to spend',
      'Accounts', 'Categories', 'Connections', 'Download data',
    ])
    const overview = within(nav).getByRole('group', { name: 'Overview' })
    const manage = within(nav).getByRole('group', { name: 'Manage' })
    const utilities = within(nav).getByRole('group', { name: 'Preferences and data' })
    expect(within(overview).getAllByRole('link')).toHaveLength(4)
    const planning = within(nav).getByRole('group', { name: 'Planning' })
    expect(within(planning).getByRole('link', { name: 'Bills' })).toHaveAttribute('href', '/bills')
    expect(within(planning).getByRole('link', { name: 'Safe to spend' })).toHaveAttribute('href', '/safe-to-spend')
    expect(within(manage).getAllByRole('link')).toHaveLength(3)
    expect(within(utilities).getByRole('button', { name: /theme/ })).toBeInTheDocument()
    expect(within(utilities).getByRole('link', { name: 'Download data' })).toBeInTheDocument()
  })

  it('renders the authenticated routes with current-page state', async () => {
    installFetchMock(authenticatedHandler)
    renderApp('/accounts')

    const nav = await screen.findByRole('navigation', { name: 'Primary' })

    expect(document.querySelector('.app-shell')).toHaveClass('is-authenticated')
    for (const name of [
      'Dashboard',
      'Cash Flow',
      'Bills',
      'Safe to spend',
      'Accounts',
      'Connections',
      'Categories',
      'Transactions',
      'Budgets',
    ]) {
      const link = within(nav).getByRole('link', { name })
      expect(link).toBeInTheDocument()
      const icon = link.querySelector('svg')
      expect(icon).not.toBeNull()
      expect(icon).toHaveAttribute('aria-hidden', 'true')
      expect(icon).toHaveAttribute('focusable', 'false')
    }
    expect(within(nav).getByRole('link', { name: 'Accounts' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(within(nav).getByRole('link', { name: 'Dashboard' })).not.toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  it('keeps the brand link but hides navigation and the menu button on guest routes', async () => {
    installFetchMock(guestHandler)
    renderApp('/login')

    expect(await screen.findByRole('link', { name: 'Mohr' })).toBeInTheDocument()
    expect(
      screen.queryByRole('navigation', { name: 'Primary' }),
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Menu' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Dashboard' })).not.toBeInTheDocument()
    expect(screen.getByRole('main')).toHaveClass('site-main-guest')
  })

  it('shows the public marketing navigation on the signed-out landing', async () => {
    installFetchMock(guestHandler)
    renderApp('/')

    const nav = await screen.findByRole('navigation', { name: 'Public' })
    expect(within(nav).getByRole('link', { name: 'Explore a month' })).toHaveAttribute(
      'href',
      '#sample',
    )
    expect(within(nav).getByRole('link', { name: 'Features' })).toHaveAttribute(
      'href',
      '#features',
    )
    expect(within(nav).getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/login',
    )
    expect(
      within(nav).getByRole('link', { name: 'Get started' }),
    ).toHaveAttribute('href', '/register')
    expect(document.querySelector('.app-shell')).toHaveClass(
      landingStyles.publicLanding,
    )
    expect(
      screen.getByRole('region', { name: 'What Mohr helps with' }),
    ).toHaveAttribute('tabindex', '-1')
    expect(
      screen.queryByRole('navigation', { name: 'Primary' }),
    ).not.toBeInTheDocument()
  })

  it('drops the public landing shell after native guest link navigation', async () => {
    installFetchMock(guestHandler)
    const user = userEvent.setup()
    renderApp('/')

    const nav = await screen.findByRole('navigation', { name: 'Public' })
    expect(document.querySelector('.app-shell')).toHaveClass(
      landingStyles.publicLanding,
    )

    await user.click(within(nav).getByRole('link', { name: 'Sign in' }))
    await screen.findByLabelText('Email')

    expect(window.location.pathname).toBe('/login')
    expect(
      screen.queryByRole('navigation', { name: 'Public' }),
    ).not.toBeInTheDocument()
    expect(document.querySelector('.app-shell')).not.toHaveClass(
      landingStyles.publicLanding,
    )
  })

  it('omits the public navigation for an authenticated visitor at /', async () => {
    installFetchMock(authenticatedHandler)
    renderApp('/')

    await screen.findByText('Signed in as student@example.com')
    expect(
      screen.queryByRole('navigation', { name: 'Public' }),
    ).not.toBeInTheDocument()
    expect(document.querySelector('.app-shell')).toHaveClass('is-authenticated')
    expect(document.querySelector('.app-shell')).not.toHaveClass(
      landingStyles.publicLanding,
    )
  })

  it('exposes an accessible menu button that opens and closes the navigation', async () => {
    installFetchMock(authenticatedHandler)
    const user = userEvent.setup()
    renderApp('/accounts')

    const nav = await screen.findByRole('navigation', { name: 'Primary' })
    const toggle = screen.getByRole('button', { name: 'Menu' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveAttribute('aria-controls', nav.id)

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(nav).toHaveClass('is-open')

    await user.keyboard('{Escape}')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(nav).not.toHaveClass('is-open')
  })

  it('closes the navigation after choosing a route from it', async () => {
    installFetchMock(authenticatedHandler)
    const user = userEvent.setup()
    renderApp('/accounts')

    const nav = await screen.findByRole('navigation', { name: 'Primary' })
    const toggle = screen.getByRole('button', { name: 'Menu' })
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')

    await user.click(within(nav).getByRole('link', { name: 'Dashboard' }))
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })

  it('offers an authenticated native download link to the export endpoint', async () => {
    installFetchMock(authenticatedHandler)
    renderApp('/accounts')

    const nav = await screen.findByRole('navigation', { name: 'Primary' })
    const download = within(nav).getByRole('link', { name: 'Download data' })
    expect(download).toHaveAttribute('href', '/api/auth/export/')
    expect(download.tagName).toBe('A')
  })

  it('never shows the download link to guests', async () => {
    installFetchMock(guestHandler)
    renderApp('/login')

    await screen.findByRole('link', { name: 'Mohr' })
    expect(
      screen.queryByRole('link', { name: 'Download data' }),
    ).not.toBeInTheDocument()
  })

  it('closes the mobile drawer when the download link is activated', async () => {
    installFetchMock(authenticatedHandler)
    const user = userEvent.setup()
    renderApp('/accounts')

    const nav = await screen.findByRole('navigation', { name: 'Primary' })
    const toggle = screen.getByRole('button', { name: 'Menu' })
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')

    const download = within(nav).getByRole('link', { name: 'Download data' })
    download.addEventListener('click', (event) => event.preventDefault())

    await user.click(download)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('button', { name: 'Menu' })).toHaveFocus()
  })

  it('closes the navigation through the full-viewport scrim', async () => {
    installFetchMock(authenticatedHandler)
    const user = userEvent.setup()
    renderApp('/accounts')

    const toggle = await screen.findByRole('button', { name: 'Menu' })
    expect(
      screen.queryByRole('button', { name: 'Close navigation' }),
    ).not.toBeInTheDocument()

    await user.click(toggle)
    const scrim = screen.getByRole('button', { name: 'Close navigation' })
    await user.click(scrim)

    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('button', { name: 'Menu' })).toHaveFocus()
    expect(
      screen.queryByRole('button', { name: 'Close navigation' }),
    ).not.toBeInTheDocument()
  })

  it('closes the mobile drawer when the brand takes you home', async () => {
    installFetchMock(authenticatedHandler)
    const user = userEvent.setup()
    renderApp('/accounts')

    const toggle = await screen.findByRole('button', { name: 'Menu' })
    await user.click(toggle)
    expect(screen.getByRole('main')).toHaveAttribute('inert')
    await user.click(screen.getByRole('link', { name: 'Mohr' }))

    await screen.findByRole('heading', { name: 'Dashboard' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('main')).not.toHaveAttribute('inert')
    expect(document.body.style.overflow).toBe('')
    expect(toggle).toHaveFocus()
  })

  it('locks background scroll and makes main content inert while the drawer is open', async () => {
    installFetchMock(authenticatedHandler)
    const user = userEvent.setup()
    renderApp('/accounts')

    const toggle = await screen.findByRole('button', { name: 'Menu' })
    expect(screen.getByRole('main')).not.toHaveAttribute('inert')
    expect(document.body.style.overflow).toBe('')

    await user.click(toggle)
    expect(screen.getByRole('main')).toHaveAttribute('inert')
    expect(document.body.style.overflow).toBe('hidden')

    await user.keyboard('{Escape}')
    expect(screen.getByRole('main')).not.toHaveAttribute('inert')
    expect(document.body.style.overflow).toBe('')
  })

  it('never shows the scrim on guest routes', async () => {
    installFetchMock(guestHandler)
    renderApp('/login')

    await screen.findByRole('link', { name: 'Mohr' })
    expect(
      screen.queryByRole('button', { name: 'Close navigation' }),
    ).not.toBeInTheDocument()
  })

  it('closes the drawer and restores scrolling when the viewport crosses into desktop', async () => {
    const desktop = installDesktopMediaQuery(false)
    installFetchMock(authenticatedHandler)
    const user = userEvent.setup()
    const view = renderApp('/accounts')

    const toggle = await screen.findByRole('button', { name: 'Menu' })
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(document.body.style.overflow).toBe('hidden')
    expect(desktop.listenerCount()).toBe(1)

    // Flush the scroll lock cleanup as well as the drawer's DOM update.
    await act(async () => desktop.fireChange(true))
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('main')).not.toHaveAttribute('inert')
    expect(document.body.style.overflow).toBe('')
    expect(
      screen.getByRole('navigation', { name: 'Primary' }),
    ).toBeInTheDocument()

    view.unmount()
    expect(desktop.listenerCount()).toBe(0)
  })

  it('releases the scroll lock when the session ends while the drawer is open', async () => {
    await signOutWithDrawerOpen()
    // Signed out at `/` now shows the public landing with Sign in links.
    await screen.findAllByRole('link', { name: 'Sign in' })

    expect(screen.getByRole('main')).not.toHaveAttribute('inert')
    expect(document.body.style.overflow).toBe('')
    expect(
      screen.queryByRole('navigation', { name: 'Primary' }),
    ).not.toBeInTheDocument()
  })

  it('keeps the drawer closed when a new session starts after signing out', async () => {
    const user = await signOutWithDrawerOpen()
    // Follow the landing Sign in link before typing credentials again.
    await user.click(
      (await screen.findAllByRole('link', { name: 'Sign in' }))[0],
    )
    await screen.findByLabelText('Email')

    await user.type(screen.getByLabelText('Email'), 'student@example.com')
    await user.type(screen.getByLabelText('Password'), 'correct-horse')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    await screen.findByText('Signed in as student@example.com')

    const nav = screen.getByRole('navigation', { name: 'Primary' })
    const reopenedToggle = screen.getByRole('button', { name: /menu/i })
    expect(reopenedToggle).toHaveAttribute('aria-expanded', 'false')
    expect(nav).not.toHaveClass('is-open')
    expect(screen.getByRole('main')).not.toHaveAttribute('inert')
    expect(document.body.style.overflow).toBe('')
    expect(
      within(nav).getByRole('link', { name: 'Dashboard' }),
    ).not.toHaveFocus()
  })
})

describe('route scroll position', () => {
  function startScrolled() {
    const scroll = vi.fn()
    vi.stubGlobal('scrollTo', scroll)
    vi.stubGlobal('scrollY', 640)
    return scroll
  }

  it('opens the destination at the top after a drawer link and leaves Back to the browser', async () => {
    const scroll = startScrolled()
    installFetchMock(authenticatedHandler)
    const user = userEvent.setup()
    renderApp('/accounts')

    await user.click(await screen.findByRole('button', { name: 'Menu' }))
    expect(scroll).not.toHaveBeenCalled()
    await user.click(screen.getByRole('link', { name: 'Dashboard' }))
    await screen.findByRole('heading', { name: 'Dashboard' })
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ left: 0, top: 0, behavior: 'instant' })

    window.history.back()
    await screen.findByRole('heading', { name: 'Accounts' })
    expect(scroll).toHaveBeenCalledTimes(1)
  })

  it('preserves the Add transaction fragment from Dashboard', async () => {
    const scroll = startScrolled()
    installFetchMock(authenticatedHandler)
    const user = userEvent.setup()
    renderApp('/')

    await user.click(await screen.findByRole('link', { name: 'Add transaction' }))
    expect(window.location.hash).toBe('#transaction-create-heading')
    expect(scroll).not.toHaveBeenCalled()
  })
})

describe('appearance', () => {
  afterEach(() => {
    delete document.documentElement.dataset.theme
    document.head.querySelector('meta[name="theme-color"]')?.remove()
  })

  it('saves an explicit theme locally and keeps it when opening sign in', async () => {
    const tint = document.createElement('meta')
    tint.name = 'theme-color'
    tint.content = '#f8f4eb'
    document.head.append(tint)
    installFetchMock(guestHandler)
    const user = userEvent.setup()
    renderApp('/')

    const nav = await screen.findByRole('navigation', { name: 'Public' })
    const toggle = within(nav).getByRole('button', { name: 'Switch to dark theme' })
    expect(toggle).toHaveAttribute('type', 'button')
    expect(localStorage.length).toBe(0)
    await user.click(toggle)
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
    expect(tint.content).toBe('#181413')
    expect(localStorage.getItem('mohr-theme')).toBe('dark')
    expect(localStorage.length).toBe(1)
    expect(sessionStorage.length).toBe(0)

    await user.click(within(nav).getByRole('link', { name: 'Sign in' }))
    await screen.findByLabelText('Email')
    await user.click(screen.getByRole('button', { name: 'Switch to light theme' }))
    expect(document.documentElement).toHaveAttribute('data-theme', 'light')
    expect(tint.content).toBe('#f8f4eb')
    expect(localStorage.getItem('mohr-theme')).toBe('light')
  })

  it('uses the prepaint theme and remains usable when storage is blocked', async () => {
    document.documentElement.dataset.theme = 'dark'
    installFetchMock(guestHandler)
    const user = userEvent.setup()
    renderApp('/register')
    await screen.findByLabelText('Email')
    const toggle = screen.getByRole('button', { name: 'Switch to light theme' })
    const save = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError')
    })
    try {
      await user.click(toggle)
      expect(document.documentElement).toHaveAttribute('data-theme', 'light')
      expect(toggle).toHaveAccessibleName('Switch to dark theme')
      expect(localStorage.length).toBe(0)
    } finally {
      save.mockRestore()
    }
  })

  it('keeps the theme action inside the mobile drawer keyboard loop', async () => {
    installFetchMock(authenticatedHandler)
    const user = userEvent.setup()
    renderApp('/accounts')
    const nav = await screen.findByRole('navigation', { name: 'Primary' })
    await user.click(screen.getByRole('button', { name: 'Menu' }))
    const toggle = within(nav).getByRole('button', { name: 'Switch to dark theme' })

    within(nav).getByRole('link', { name: 'Connections' }).focus()
    await user.tab()
    expect(toggle).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(toggle).toHaveAccessibleName('Switch to light theme')
    expect(toggle).toHaveFocus()
    await user.tab()
    expect(within(nav).getByRole('link', { name: 'Download data' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Close menu' })).toHaveFocus()
  })
})

describe('mobile drawer keyboard focus', () => {
  it('focuses the first nav link, contains Tab, and skips the scrim', async () => {
    installFetchMock(authenticatedHandler)
    const user = userEvent.setup()
    renderApp('/accounts')

    const nav = await screen.findByRole('navigation', { name: 'Primary' })
    const toggle = screen.getByRole('button', { name: 'Menu' })
    await user.click(toggle)

    const closeToggle = screen.getByRole('button', { name: 'Close menu' })
    const firstLink = within(nav).getByRole('link', { name: 'Dashboard' })
    const download = within(nav).getByRole('link', { name: 'Download data' })
    const scrim = screen.getByRole('button', { name: 'Close navigation' })

    expect(firstLink).toHaveFocus()
    expect(scrim).toHaveAttribute('tabindex', '-1')

    await user.tab({ shift: true })
    expect(closeToggle).toHaveFocus()

    await user.tab({ shift: true })
    expect(download).toHaveFocus()

    await user.tab()
    expect(closeToggle).toHaveFocus()

    await user.tab()
    expect(firstLink).toHaveFocus()

    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: 'Menu' })).toHaveFocus()
  })

  it('returns focus to the toggle when a nav route closes the drawer', async () => {
    installFetchMock(authenticatedHandler)
    const user = userEvent.setup()
    renderApp('/accounts')

    const nav = await screen.findByRole('navigation', { name: 'Primary' })
    const toggle = screen.getByRole('button', { name: 'Menu' })
    await user.click(toggle)

    await user.click(within(nav).getByRole('link', { name: 'Dashboard' }))
    expect(screen.getByRole('button', { name: 'Menu' })).toHaveFocus()
  })

  it('does not focus the hidden toggle when the viewport becomes desktop', async () => {
    const desktop = installDesktopMediaQuery(false)
    installFetchMock(authenticatedHandler)
    const user = userEvent.setup()
    renderApp('/accounts')

    const nav = await screen.findByRole('navigation', { name: 'Primary' })
    const toggle = await screen.findByRole('button', { name: 'Menu' })
    await user.click(toggle)

    await act(async () => desktop.fireChange(true))
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).not.toHaveFocus()
    expect(document.activeElement).toBe(
      within(nav).getByRole('link', { name: 'Dashboard' }),
    )
  })

  it('leaves focus on the document body on initial render', async () => {
    installFetchMock(authenticatedHandler)
    renderApp('/accounts')

    await screen.findByRole('navigation', { name: 'Primary' })
    expect(document.body).toHaveFocus()
  })
})

describe('application shell accessibility', () => {
  it('keeps the skip link pointing at a programmatically focusable main target', async () => {
    installFetchMock(guestHandler)
    const user = userEvent.setup()
    renderApp('/login')

    const skip = await screen.findByRole('link', { name: 'Skip to content' })
    expect(skip).toHaveAttribute('href', '#main')
    const main = screen.getByRole('main')
    expect(main).toHaveAttribute('id', 'main')

    // jsdom does not implement native fragment activation of a skip link, so
    // this checks the target's focusability rather than in-browser activation.
    expect(main).toHaveAttribute('tabindex', '-1')
    main.focus()
    expect(main).toHaveFocus()

    const email = await screen.findByLabelText('Email')
    await user.tab()
    expect(email).toHaveFocus()
  })
})

describe('Mohr brand mark', () => {
  it('gives each mark instance a unique def id', () => {
    const first = render(<MohrMark />)
    const second = render(<MohrMark />)

    const firstId = first.container.querySelector('svg defs path')?.id
    const secondId = second.container.querySelector('svg defs path')?.id
    expect(firstId).toBeTruthy()
    expect(secondId).toBeTruthy()
    expect(firstId).not.toBe(secondId)
  })
})
