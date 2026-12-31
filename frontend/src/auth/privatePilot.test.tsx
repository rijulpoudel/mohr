import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { parseGoogleConfig } from '../api/google'
import { demoDocument } from '../demo/mode'
import {
  calls,
  emptyResponse,
  installFetchMock,
  jsonResponse,
  renderApp,
  setCsrfCookie,
} from '../test/testUtils'

// The server sets the document mode before any scripts run.
vi.hoisted(() => {
  const meta = document.createElement('meta')
  meta.name = 'mohr-private-pilot'
  meta.content = 'true'
  document.head.append(meta)
  window.history.replaceState(null, '', '/demo')
})

const owner = { id: 1, email: 'owner@mohr.invalid' }

function expectPrivateForm() {
  expect(screen.getByLabelText('Email')).toHaveValue(owner.email)
  expect(screen.getByLabelText('Email')).toHaveAttribute('readonly')
  expect(screen.getByLabelText('Mohr password')).toHaveValue('')
  expect(screen.queryByRole('navigation', { name: 'Public' })).toBeNull()
  expect(screen.queryByText(/Google|Try demo|Create an account|Get started/i)).toBeNull()
}

describe('private owner sign-in', () => {
  it.each(['/register', '/demo', '/demo/accounts'])(
    'leaves the demo transport off and hides %s',
    async (path) => {
      expect(demoDocument).toBe(false)
      installFetchMock(() => jsonResponse({}, 401))
      renderApp(path)
      expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeVisible()
      expect(screen.queryByRole('link', { name: /create an account|try demo/i })).toBeNull()
    },
  )

  it.each(['/', '/login?google=link-required', '/accounts'])(
    'shows the owner form without a Google config round-trip for %s',
    async (path) => {
      const mock = installFetchMock(() => jsonResponse({}, 401))
      renderApp(path)
      expect(await screen.findByRole('heading', { name: 'Owner sign-in' })).toBeVisible()
      expectPrivateForm()
      expect(calls(mock, '/api/auth/google/config/')).toHaveLength(0)
    },
  )

  it('sends the owner account via the usual login flow and returns to it on sign-out', async () => {
    const user = userEvent.setup()
    const mock = installFetchMock((url) => {
      if (url === '/api/auth/me/') return jsonResponse({}, 401)
      if (url === '/api/auth/csrf/') {
        setCsrfCookie()
        return jsonResponse({})
      }
      if (url === '/api/auth/login/') return jsonResponse(owner)
      if (url === '/api/auth/logout/') return emptyResponse()
      return jsonResponse({}, 404)
    })
    renderApp('/login')
    await user.type(await screen.findByLabelText('Mohr password'), 'synthetic-input')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    await user.click(await screen.findByRole('button', { name: 'Profile' }))
    expect(calls(mock, '/api/auth/login/', 'POST')[0][1]?.body).toBe(
      JSON.stringify({ email: owner.email, password: 'synthetic-input' }),
    )
    expect(calls(mock, '/api/auth/google/config/')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByRole('heading', { name: 'Owner sign-in' })).toBeVisible()
    expectPrivateForm()
  })

  it('accepts a private config only when Google is off and unlinked', () => {
    const config = { enabled: false, linked: false, private_pilot: true }
    expect(parseGoogleConfig(config, 200)).toEqual(config)
    for (const extra of [{ enabled: true }, { linked: true }, { unexpected: true }]) {
      expect(() => parseGoogleConfig({ ...config, ...extra }, 200)).toThrow()
    }
  })
})
