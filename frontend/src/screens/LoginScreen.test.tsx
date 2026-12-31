import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import {
  calls,
  CSRF_TOKEN,
  deferred,
  installFetchMock,
  jsonResponse,
  renderApp,
  setCsrfCookie,
  type FetchHandler,
} from '../test/testUtils'

async function openLogin(handler: FetchHandler) {
  const mock = installFetchMock(handler)
  const user = userEvent.setup()
  renderApp('/')
  // Signed-out visitors now land on the public page; follow its Sign in link
  // to reach the login form.
  await user.click(
    (await screen.findAllByRole('link', { name: 'Sign in' }))[0],
  )
  await screen.findByLabelText('Email')
  return { user, mock }
}

describe('login', () => {
  it('can reveal and hide the password without submitting or clearing it', async () => {
    const { user, mock } = await openLogin(() => jsonResponse({}, 401))
    const input = screen.getByLabelText('Password')
    expect(input).toHaveAttribute('type', 'password')
    await user.type(input, 'example')
    await user.click(screen.getByRole('button', { name: 'Show password' }))
    expect(input).toHaveAttribute('type', 'text')
    expect(input).toHaveValue('example')
    await user.click(screen.getByRole('button', { name: 'Hide password' }))
    expect(input).toHaveAttribute('type', 'password')
    expect(calls(mock, '/api/auth/login/', 'POST')).toHaveLength(0)
  })

  it('fetches a CSRF token, posts credentials, and navigates to the shell', async () => {
    const { user, mock } = await openLogin((url) => {
      if (url === '/api/auth/me/') return jsonResponse({}, 401)
      if (url === '/api/auth/csrf/') {
        setCsrfCookie()
        return jsonResponse({ detail: 'CSRF cookie set.' })
      }
      if (url === '/api/auth/login/') {
        return jsonResponse({ id: 3, email: 'me@example.com' })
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
      return jsonResponse({}, 404)
    })
    await user.type(screen.getByLabelText('Email'), 'me@example.com')
    await user.type(screen.getByLabelText('Password'), 'correct-horse')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('Signed in as me@example.com')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/')

    const csrfCalls = calls(mock, '/api/auth/csrf/')
    expect(csrfCalls).toHaveLength(1)
    const csrfInit = csrfCalls[0][1]
    expect(csrfInit).toMatchObject({ method: 'GET', credentials: 'include' })
    expect(csrfInit?.headers).toBeInstanceOf(Headers)
    expect((csrfInit?.headers as Headers).get('Content-Type')).toBeNull()
    expect(csrfInit?.body).toBeUndefined()

    const loginCalls = calls(mock, '/api/auth/login/', 'POST')
    expect(loginCalls).toHaveLength(1)
    const loginInit = loginCalls[0][1]
    expect(loginInit).toMatchObject({ method: 'POST', credentials: 'include' })
    const loginHeaders = loginInit?.headers as Headers
    expect(loginHeaders.get('Content-Type')).toBe('application/json')
    expect(loginHeaders.get('X-CSRFToken')).toBe(CSRF_TOKEN)
    expect(loginInit?.body).toBe(
      JSON.stringify({ email: 'me@example.com', password: 'correct-horse' }),
    )
  })

  it('shows the backend credential error and stays on the login screen', async () => {
    const { user } = await openLogin((url) => {
      if (url === '/api/auth/me/') return jsonResponse({}, 401)
      if (url === '/api/auth/csrf/') {
        setCsrfCookie()
        return jsonResponse({ detail: 'CSRF cookie set.' })
      }
      if (url === '/api/auth/login/') {
        return jsonResponse({ detail: 'Invalid email or password.' }, 401)
      }
      return jsonResponse({}, 404)
    })
    await user.type(screen.getByLabelText('Email'), 'wrong@example.com')
    await user.type(screen.getByLabelText('Password'), 'wrong-password')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Invalid email or password.',
    )
    expect(window.location.pathname).toBe('/login')
    expect(screen.getByLabelText('Email')).toHaveValue('wrong@example.com')
  })

  it('marks only the field with a field error and clears invalid state on retry', async () => {
    const pending = deferred<Response>()
    let attempt = 0
    const { user } = await openLogin((url) => {
      if (url === '/api/auth/me/') return jsonResponse({}, 401)
      if (url === '/api/auth/csrf/') {
        setCsrfCookie()
        return jsonResponse({ detail: 'CSRF cookie set.' })
      }
      if (url === '/api/auth/login/') {
        attempt += 1
        if (attempt === 1) {
          // Matches LoginSerializer.email (backend/users/serializers.py): DRF
          // EmailField reports blank for an empty email when a password is given.
          return jsonResponse({ email: ['This field may not be blank.'] }, 400)
        }
        return pending.promise
      }
      return jsonResponse({}, 404)
    })
    const email = screen.getByLabelText('Email')
    const password = screen.getByLabelText('Password')
    expect(email).toHaveAttribute('aria-invalid', 'false')
    expect(password).toHaveAttribute('aria-invalid', 'false')

    await user.type(password, 'test-only-password')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(
      await screen.findByText('This field may not be blank.'),
    ).toBeInTheDocument()
    expect(email).toHaveAttribute('aria-invalid', 'true')
    expect(email).toHaveAttribute('aria-describedby', 'login-email-error')
    expect(password).toHaveAttribute('aria-invalid', 'false')

    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    await screen.findByRole('button', { name: 'Signing in…' })
    expect(email).toHaveAttribute('aria-invalid', 'false')
    expect(password).toHaveAttribute('aria-invalid', 'false')

    pending.resolve(jsonResponse({ detail: 'Invalid email or password.' }, 401))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Invalid email or password.',
    )
    expect(email).toHaveAttribute('aria-invalid', 'false')
    expect(password).toHaveAttribute('aria-invalid', 'false')
  })

  it('refuses to post credentials when the csrf cookie is missing', async () => {
    const { user, mock } = await openLogin((url) => {
      if (url === '/api/auth/me/') return jsonResponse({}, 401)
      if (url === '/api/auth/csrf/') {
        return jsonResponse({ detail: 'CSRF cookie set.' })
      }
      if (url === '/api/auth/login/') {
        return jsonResponse({ id: 3, email: 'me@example.com' })
      }
      return jsonResponse({}, 404)
    })
    await user.type(screen.getByLabelText('Email'), 'me@example.com')
    await user.type(screen.getByLabelText('Password'), 'correct-horse')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Missing CSRF token',
    )
    expect(calls(mock, '/api/auth/login/', 'POST')).toHaveLength(0)
    expect(window.location.pathname).toBe('/login')
  })

  it('prevents duplicate submissions while pending', async () => {
    const pending = deferred<Response>()
    const { user, mock } = await openLogin((url) => {
      if (url === '/api/auth/me/') return jsonResponse({}, 401)
      if (url === '/api/auth/csrf/') {
        setCsrfCookie()
        return jsonResponse({ detail: 'CSRF cookie set.' })
      }
      if (url === '/api/auth/login/') return pending.promise
      return jsonResponse({}, 404)
    })
    await user.type(screen.getByLabelText('Email'), 'dupe@example.com')
    await user.type(screen.getByLabelText('Password'), 'correct-horse')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    const pendingButton = await screen.findByRole('button', {
      name: 'Signing in…',
    })
    expect(pendingButton).toBeDisabled()
    await user.click(pendingButton)
    expect(calls(mock, '/api/auth/login/', 'POST')).toHaveLength(1)
    pending.resolve(jsonResponse({ id: 5, email: 'dupe@example.com' }))
    expect(await screen.findByText('Signed in as dupe@example.com')).toBeInTheDocument()
  })

  it('clears a stale error on the next attempt', async () => {
    let failNext = true
    const { user } = await openLogin((url) => {
      if (url === '/api/auth/me/') return jsonResponse({}, 401)
      if (url === '/api/auth/csrf/') {
        setCsrfCookie()
        return jsonResponse({ detail: 'CSRF cookie set.' })
      }
      if (url === '/api/auth/login/') {
        if (failNext) {
          return jsonResponse({ detail: 'Invalid email or password.' }, 401)
        }
        return jsonResponse({ id: 9, email: 'ok@example.com' })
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
      return jsonResponse({}, 404)
    })
    await user.type(screen.getByLabelText('Email'), 'retry@example.com')
    await user.type(screen.getByLabelText('Password'), 'correct-horse')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Invalid email or password.',
    )
    failNext = false
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('Signed in as ok@example.com')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('renders the Google control when the config enables it', async () => {
    installFetchMock((url) => {
      if (url === '/api/auth/me/') return jsonResponse({}, 401)
      if (url === '/api/auth/google/config/') {
        return jsonResponse({ enabled: true, linked: false })
      }
      return jsonResponse({}, 404)
    })
    renderApp('/login')

    expect(
      await screen.findByRole('button', { name: 'Continue with Google' }),
    ).toBeInTheDocument()
  })

  it('shows the link-required notice from the callback redirect', async () => {
    installFetchMock((url) => {
      if (url === '/api/auth/me/') return jsonResponse({}, 401)
      return jsonResponse({}, 404)
    })
    renderApp('/login?google=link-required')

    expect(
      await screen.findByText(/already exists. Sign in with your password/),
    ).toBeInTheDocument()
  })

  it.each([
    ['/accounts', '/accounts'],
    ['/accounts/', '/'],
  ])('uses the password return rules for Google from %s', async (route, next) => {
    const user = userEvent.setup()
    const mock = installFetchMock((url) => {
      if (url === '/api/auth/me/') return jsonResponse({}, 401)
      if (url === '/api/auth/google/config/') {
        return jsonResponse({ enabled: true, linked: false })
      }
      if (url === '/api/auth/csrf/') {
        setCsrfCookie()
        return jsonResponse({ detail: 'CSRF cookie set.' })
      }
      if (url === '/api/auth/google/start/') return jsonResponse({}, 503)
      return jsonResponse({}, 404)
    })
    renderApp(route)

    await user.click(
      await screen.findByRole('button', { name: 'Continue with Google' }),
    )
    const requests = calls(mock, '/api/auth/google/start/', 'POST')
    expect(requests).toHaveLength(1)
    expect(requests[0][1]?.body).toBe(
      JSON.stringify({ intent: 'sign-in', next }),
    )
  })

  it('shows a failed Google link where the signed-in user can retry it', async () => {
    const mock = installFetchMock((url) => {
      if (url === '/api/auth/me/') {
        return jsonResponse({ id: 1, email: 'owner@example.com' })
      }
      if (url === '/api/auth/google/config/') {
        return jsonResponse({ enabled: true, linked: false })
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
      return jsonResponse({}, 404)
    })
    renderApp('/login?google=failed')

    expect(
      await screen.findByRole('button', { name: 'Link Google account' }),
    ).toBeEnabled()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not link Google. Try again.',
    )
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument()
    expect(window.location.pathname).toBe('/')
    expect(window.location.search).toBe('')
    expect(calls(mock, '/api/auth/google/start/', 'POST')).toHaveLength(0)
  })

  it('shows the failure notice from the callback redirect', async () => {
    installFetchMock((url) => {
      if (url === '/api/auth/me/') return jsonResponse({}, 401)
      return jsonResponse({}, 404)
    })
    renderApp('/login?google=failed')

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Google sign-in could not be completed.',
    )
  })

  it('does not authenticate when login succeeds with a malformed payload', async () => {
    const { user } = await openLogin((url) => {
      if (url === '/api/auth/me/') return jsonResponse({}, 401)
      if (url === '/api/auth/csrf/') {
        setCsrfCookie()
        return jsonResponse({ detail: 'CSRF cookie set.' })
      }
      if (url === '/api/auth/login/') {
        return jsonResponse({ id: '3', email: 'x@y.z' })
      }
      return jsonResponse({}, 404)
    })
    await user.type(screen.getByLabelText('Email'), 'me@example.com')
    await user.type(screen.getByLabelText('Password'), 'correct-horse')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Unexpected server response',
    )
    expect(window.location.pathname).toBe('/login')
    expect(screen.queryByText(/Signed in as/)).not.toBeInTheDocument()
  })
})
