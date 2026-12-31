import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  deferred,
  installFetchMock,
  jsonResponse,
  renderApp,
} from './test/testUtils'

const imports = vi.hoisted(() => ({
  transactions: vi.fn(),
  connections: vi.fn(),
}))

vi.mock('./screens/TransactionsScreen', async () => {
  await imports.transactions()
  return { TransactionsScreen: () => <h2>Transaction history</h2> }
})

vi.mock('./screens/ConnectionsScreen', async () => {
  await imports.connections()
  return { ConnectionsScreen: () => <h2>Bank connections</h2> }
})

describe('Private screen loading', () => {
  it('loads the requested screen only after sign-in and keeps navigation available', async () => {
    let signedIn = false
    installFetchMock(() => signedIn
      ? jsonResponse({ id: 1, email: 'user@example.test' })
      : jsonResponse({}, 401),
    )
    const guest = renderApp('/transactions')
    await screen.findByLabelText('Email')
    expect(imports.transactions).not.toHaveBeenCalled()
    guest.unmount()

    signedIn = true
    const loading = deferred<void>()
    imports.transactions.mockReturnValueOnce(loading.promise)
    renderApp('/transactions')
    await waitFor(() => expect(imports.transactions).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeVisible()
    expect(screen.queryByLabelText('Email')).toBeNull()
    await act(async () => loading.resolve())
    expect(await screen.findByRole('heading', { name: 'Transaction history' })).toBeVisible()
  })

  it('offers a reload without showing internal errors if a page asset is unavailable', async () => {
    imports.connections.mockRejectedValueOnce(new Error('Internal asset URL'))
    installFetchMock(() => jsonResponse({ id: 1, email: 'user@example.test' }))
    renderApp('/connections')
    const alert = await screen.findByRole('alert')
    expect(alert).not.toHaveTextContent('Internal asset URL')
    expect(within(alert).getByRole('button', { name: 'Reload page' })).toBeEnabled()
    expect(window.location.pathname).toBe('/connections')
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeVisible()
  })
})
