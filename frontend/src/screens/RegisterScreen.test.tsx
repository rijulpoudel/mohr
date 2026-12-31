import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import {
  calls,
  installFetchMock,
  jsonResponse,
  renderApp,
  setCsrfCookie,
  type FetchHandler,
} from '../test/testUtils'

async function openRegister(handler: FetchHandler) {
  const mock = installFetchMock(handler)
  renderApp('/register')
  await screen.findByLabelText('Email')
  return { user: userEvent.setup(), mock }
}

function mockRegistration(google: 'enabled' | 'disabled' | 'unavailable') {
  return installFetchMock((url) => {
    if (url === '/api/auth/me/') return jsonResponse({}, 401)
    if (url === '/api/auth/google/config/') {
      if (google === 'unavailable') return jsonResponse({}, 503)
      return jsonResponse({ enabled: google === 'enabled', linked: false })
    }
    if (url === '/api/auth/csrf/') {
      setCsrfCookie()
      return jsonResponse({ detail: 'CSRF cookie set.' })
    }
    if (url === '/api/auth/google/start/') return jsonResponse({}, 503)
    if (url === '/api/auth/register/') {
      return jsonResponse({ id: 11, email: 'new@example.com' }, 201)
    }
    if (url === '/api/auth/login/') {
      return jsonResponse({ id: 11, email: 'new@example.com' })
    }
    if (url === '/api/accounts/') return jsonResponse([])
    return jsonResponse({}, 404)
  })
}

async function submitPassword(
  user: ReturnType<typeof userEvent.setup>,
  action: 'Create account' | 'Sign in',
) {
  await user.type(screen.getByLabelText('Email'), 'new@example.com')
  await user.type(screen.getByLabelText('Password'), 'correct-horse')
  await user.click(screen.getByRole('button', { name: action }))
}

describe('registration', () => {
  it.each([
    ['/register', '/'],
    ['/accounts?filter=active#list', '/accounts'],
    ['/accounts/', '/'],
  ])('starts Google from registration with a safe return path for %s', async (path, next) => {
    const user = userEvent.setup()
    const mock = mockRegistration('enabled')
    renderApp(path)
    if (path !== '/register') {
      await user.click(await screen.findByRole('link', { name: 'Create an account' }))
    }

    expect(await screen.findByRole('button', { name: 'Create account' })).toBeEnabled()
    await user.click(await screen.findByRole('button', { name: 'Continue with Google' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    const requests = calls(mock, '/api/auth/google/start/', 'POST')
    expect(requests).toHaveLength(1)
    expect(requests[0][1]?.body).toBe(JSON.stringify({ intent: 'sign-in', next }))
    expect(calls(mock, '/api/auth/register/', 'POST')).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Create account' })).toBeEnabled()
    expect(window.location.pathname).toBe('/register')
  })

  it.each(['disabled', 'unavailable'] as const)(
    'hides Google and keeps password signup working when Google is %s',
    async (google) => {
      const user = userEvent.setup()
      const mock = mockRegistration(google)
      renderApp('/register')
      await screen.findByLabelText('Email')
      expect(calls(mock, '/api/auth/google/config/').length).toBeGreaterThan(0)
      expect(
        screen.queryByRole('button', { name: 'Continue with Google' }),
      ).not.toBeInTheDocument()

      await submitPassword(user, 'Create account')
      expect(
        await screen.findByText('Account created. Sign in to continue.'),
      ).toBeInTheDocument()
      expect(calls(mock, '/api/auth/google/start/', 'POST')).toHaveLength(0)
    },
  )

  it.each(['Sign in', 'Create account'] as const)(
    'returns to the original page after choosing %s on registration',
    async (action) => {
      const user = userEvent.setup()
      mockRegistration('disabled')
      renderApp('/accounts')
      await user.click(await screen.findByRole('link', { name: 'Create an account' }))

      if (action === 'Sign in') {
        await user.click(screen.getByRole('link', { name: 'Sign in' }))
      } else {
        await submitPassword(user, action)
        await screen.findByText('Account created. Sign in to continue.')
      }

      await submitPassword(user, 'Sign in')
      await waitFor(() => {
        expect(window.location.pathname).toBe('/accounts')
        expect(screen.getByRole('heading', { name: 'Accounts' })).toBeInTheDocument()
      })
    },
  )

  it('can reveal and hide the password without submitting or clearing it', async () => {
    const { user, mock } = await openRegister(() => jsonResponse({}, 401))
    const input = screen.getByLabelText('Password')
    expect(input).toHaveAttribute('type', 'password')
    await user.type(input, 'example')
    await user.click(screen.getByRole('button', { name: 'Show password' }))
    expect(input).toHaveAttribute('type', 'text')
    expect(input).toHaveValue('example')
    await user.click(screen.getByRole('button', { name: 'Hide password' }))
    expect(input).toHaveAttribute('type', 'password')
    expect(calls(mock, '/api/auth/register/', 'POST')).toHaveLength(0)
  })

  it('renders backend field errors inline and never signs in', async () => {
    const { user, mock } = await openRegister((url) => {
      if (url === '/api/auth/me/') return jsonResponse({}, 401)
      if (url === '/api/auth/csrf/') {
        document.cookie = 'csrftoken=register-csrf-token; Path=/'
        return jsonResponse({ detail: 'CSRF cookie set.' })
      }
      if (url === '/api/auth/register/') {
        return jsonResponse(
          {
            email: ['Enter a valid email address.'],
            password: [
              'This password is too short. It must contain at least 8 characters.',
            ],
          },
          400,
        )
      }
      return jsonResponse({}, 404)
    })
    const emailInput = screen.getByLabelText('Email')
    const passwordInput = screen.getByLabelText('Password')
    expect(emailInput).toHaveAttribute('aria-invalid', 'false')
    expect(passwordInput).toHaveAttribute('aria-invalid', 'false')
    await user.type(screen.getByLabelText('Email'), 'not-an-email')
    await user.type(screen.getByLabelText('Password'), 'short')
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(
      await screen.findByText('Enter a valid email address.'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'This password is too short. It must contain at least 8 characters.',
      ),
    ).toBeInTheDocument()
    expect(window.location.pathname).toBe('/register')
    expect(screen.queryByText(/Signed in as/)).not.toBeInTheDocument()
    expect(emailInput).toHaveAttribute('aria-invalid', 'true')
    expect(emailInput).toHaveAttribute('aria-describedby', 'register-email-error')
    expect(passwordInput).toHaveAttribute('aria-invalid', 'true')
    expect(passwordInput).toHaveAttribute(
      'aria-describedby',
      'register-password-error',
    )

    const registerCalls = calls(mock, '/api/auth/register/', 'POST')
    expect(registerCalls).toHaveLength(1)
    const init = registerCalls[0][1]
    const headers = init?.headers as Headers
    expect(headers.get('Content-Type')).toBe('application/json')
    expect(headers.get('X-CSRFToken')).toBe('register-csrf-token')
    expect(init?.body).toBe(JSON.stringify({ email: 'not-an-email', password: 'short' }))
  })

  it('navigates to login with an account-created notice after success', async () => {
    const { user, mock } = await openRegister((url) => {
      if (url === '/api/auth/me/') return jsonResponse({}, 401)
      if (url === '/api/auth/csrf/') {
        document.cookie = 'csrftoken=register-csrf-token; Path=/'
        return jsonResponse({ detail: 'CSRF cookie set.' })
      }
      if (url === '/api/auth/register/') {
        return jsonResponse({ id: 11, email: 'new@example.com' }, 201)
      }
      return jsonResponse({}, 404)
    })
    await user.type(screen.getByLabelText('Email'), 'new@example.com')
    await user.type(screen.getByLabelText('Password'), 'correct-horse')
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(
      await screen.findByText('Account created. Sign in to continue.'),
    ).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(screen.getByLabelText('Email')).toBeInTheDocument()
    expect(calls(mock, '/api/auth/me/')).toHaveLength(1)
  })

  it('does not treat a malformed successful registration as success', async () => {
    const { user, mock } = await openRegister((url) => {
      if (url === '/api/auth/me/') return jsonResponse({}, 401)
      if (url === '/api/auth/csrf/') {
        document.cookie = 'csrftoken=register-csrf-token; Path=/'
        return jsonResponse({ detail: 'CSRF cookie set.' })
      }
      if (url === '/api/auth/register/') return jsonResponse({}, 201)
      return jsonResponse({}, 404)
    })
    await user.type(screen.getByLabelText('Email'), 'new@example.com')
    await user.type(screen.getByLabelText('Password'), 'correct-horse')
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Unexpected server response',
    )
    expect(window.location.pathname).toBe('/register')
    expect(calls(mock, '/api/auth/register/', 'POST')).toHaveLength(1)
  })
})