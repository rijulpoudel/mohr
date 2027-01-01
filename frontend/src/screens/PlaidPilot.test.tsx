import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  calls,
  deferred,
  emptyResponse,
  installFetchMock,
  jsonResponse,
  renderApp,
  requestLog,
  setCsrfCookie,
  type FetchHandler,
} from '../test/testUtils'

interface Options {
  token: string
  receivedRedirectUri?: string
  onSuccess: (publicToken: string | null, metadata?: unknown) => void
  onExit: (error: null) => void
}

const link = vi.hoisted(() => ({
  open: vi.fn(),
  load: vi.fn((options: Options) => ({
    ready: Boolean(options.token),
    error: null,
    open: link.open,
  })),
}))
vi.mock('react-plaid-link', () => ({ usePlaidLink: link.load }))
const CONFIG = '/api/plaid/configuration/'
const LIST = '/api/plaid/connections/'
const START = '/api/plaid/link-token/'
const UPDATE = LIST + '3/link-token/'
const COMPLETE = LIST + '3/update-complete/'
const RESUME = '/api/plaid/link-resume/'
const CANCEL = '/api/plaid/link-cancel/'
const EXCHANGE = '/api/plaid/exchange/'
const SYNC = LIST + '3/sync/'
const HANDLE = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'
const TOKEN = 'link-synthetic'
const REDIRECT = '/connections?oauth_state_id=f3a20e70-88f9-4795-b82f-6e6416583b11'
const token = { link_token: TOKEN, expiration: '2099-01-01T00:00:00Z' }
const config = { environment: 'production', can_connect: true, item_limit: 1 }
const bank = {
  id: 3,
  institution_name: 'Example Bank',
  linked_accounts: [],
  status: 'updating',
  last_synced_at: null,
  sync_pending: false,
}
const continuation = {
  ...token,
  environment: 'production',
  exchange_handle: HANDLE,
  connection_id: null,
}

function setup(overrides: Record<string, FetchHandler> = {}) {
  return installFetchMock((url, init) => {
    if (overrides[url]) return overrides[url](url, init)
    if (url === '/api/auth/me/') return jsonResponse({ id: 1, email: 'user@example.com' })
    if (url === '/api/auth/csrf/') return jsonResponse({ detail: 'Cookie set.' })
    if (url === CONFIG) return jsonResponse(config)
    if (url === LIST) return jsonResponse([])
    if (url === START) return jsonResponse({ ...token, exchange_handle: HANDLE })
    if (url === UPDATE) return jsonResponse(token)
    if (url === RESUME) return jsonResponse(continuation)
    if (url === CANCEL) return emptyResponse()
    if (url === EXCHANGE) return jsonResponse({
      connection: { id: 3, institution_name: bank.institution_name, status: 'active', linked_accounts: [] },
    }, 201)
    if (url === SYNC) return jsonResponse({ connection_id: 3, status: 'active', added: 5, modified: 0, removed: 0 })
    if (url === COMPLETE) return jsonResponse({ connection_id: 3, status: 'active', sync_pending: true })
    return jsonResponse({}, 404)
  })
}

function flowHeader(mock: ReturnType<typeof setup>, url: string) {
  const hits = calls(mock, url, 'POST')
  expect(hits).toHaveLength(1)
  return new Headers(hits[0][1]?.headers).get('X-Mohr-Plaid-Flow')
}

async function startInitial() {
  const user = userEvent.setup()
  const app = renderApp('/connections')
  const proceed = await screen.findByRole('button', { name: 'Connect a bank' })
  await user.click(screen.getByRole('checkbox', { name: /read-only/i }))
  await user.click(proceed)
  await waitFor(() => expect(link.open).toHaveBeenCalledTimes(1))
  return app
}

beforeEach(() => {
  link.open.mockClear()
  link.load.mockClear()
  setCsrfCookie()
})

describe('Link policy and consent', () => {
  it('keeps the provider script unloaded until explicit consent and a start action', async () => {
    const mock = setup()
    const user = userEvent.setup()
    renderApp('/connections')
    const button = await screen.findByRole('button', { name: 'Connect a bank' })
    expect(button).toBeDisabled()
    expect(screen.getByText(/real bank data/i)).toBeInTheDocument()
    expect(screen.queryByText(/sandbox/i)).toBeNull()
    await user.click(button)
    expect(calls(mock, START, 'POST')).toHaveLength(0)
    await user.click(screen.getByRole('checkbox', { name: /read-only/i }))
    expect(button).toBeEnabled()
    expect(link.load).not.toHaveBeenCalled()
    expect(calls(mock, CONFIG)).toHaveLength(1)
  })

  it('shows an explicit test-only warning when Sandbox is enabled', async () => {
    setup({ [CONFIG]: () => jsonResponse({ environment: 'sandbox', can_connect: true, item_limit: null }) })
    renderApp('/connections')
    expect(await screen.findByText(/sandbox/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Connect a bank' })).toBeEnabled()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(link.load).not.toHaveBeenCalled()
  })

  it.each([
    { environment: 'sandbox', can_connect: false, item_limit: null },
    { ...config, can_connect: false },
    { ...config, can_connect: false, item_limit: null },
  ])('does not offer new connections when disabled or ineligible', async (policy) => {
    setup({ [CONFIG]: () => jsonResponse(policy) })
    renderApp('/connections')
    expect(await screen.findByText(/bank linking is|new connections are/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Connect a bank' })).toBeNull()
    expect(link.load).not.toHaveBeenCalled()
  })

  it('takes users directly to manual entry when linking is off', async () => {
    const user = userEvent.setup()
    setup({
      [CONFIG]: () => jsonResponse({ ...config, can_connect: false, item_limit: null }),
      '/api/accounts/': () => jsonResponse([]),
    })
    renderApp('/connections')
    await user.click(await screen.findByRole('link', { name: 'Add an account manually' }))
    const form = await screen.findByRole('heading', { name: 'Add account' })
    expect(form).toHaveFocus()
    expect(link.load).not.toHaveBeenCalled()
  })

  it('keeps repair closed too when Production is disabled', async () => {
    setup({
      [CONFIG]: () => jsonResponse({ ...config, can_connect: false, item_limit: null }),
      [LIST]: () => jsonResponse([bank]),
    })
    renderApp('/connections')
    await screen.findByText(bank.institution_name)
    expect(screen.queryByRole('button', { name: /reconnect/i })).toBeNull()
    expect(link.load).not.toHaveBeenCalled()
  })

  it('offers a retry when configuration is invalid and never guesses the environment', async () => {
    let valid = false
    setup({ [CONFIG]: () => jsonResponse(valid ? config : { environment: 'other' }) })
    renderApp('/connections')
    await screen.findByRole('alert')
    expect(screen.queryByText(/sandbox/i)).toBeNull()
    expect(link.load).not.toHaveBeenCalled()
    valid = true
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('button', { name: 'Connect a bank' })).toBeDisabled()
  })

  it('fails closed when the browser cannot persist a tab identifier', async () => {
    const mock = setup()
    renderApp('/connections')
    await userEvent.click(await screen.findByRole('checkbox', { name: /read-only/i }))
    const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('private') })
    try {
      await userEvent.click(screen.getByRole('button', { name: 'Connect a bank' }))
      expect(await screen.findByRole('alert')).not.toHaveTextContent('private')
      expect(calls(mock, START, 'POST')).toHaveLength(0)
    } finally {
      storage.mockRestore()
    }
  })
})

describe('Multiple banks in a private Trial', () => {
  const nextBank = { institution_id: 'ins_456', name: 'Another Bank' }
  const policy = { ...config, item_limit: 10 }
  function withBank(overrides: Record<string, FetchHandler> = {}) {
    return setup({
      [CONFIG]: () => jsonResponse(policy),
      [LIST]: () => jsonResponse([bank]),
      ...overrides,
    })
  }

  async function confirmNewBank() {
    const user = userEvent.setup()
    const app = renderApp('/connections')
    const start = await screen.findByRole('button', { name: 'Connect a bank' })
    await user.click(screen.getByRole('checkbox', { name: /read-only/i }))
    expect(start).toBeDisabled()
    expect(link.load).not.toHaveBeenCalled()
    await user.click(screen.getByRole('checkbox', { name: /different bank/i }))
    await user.click(start)
    await waitFor(() => expect(link.open).toHaveBeenCalledTimes(1))
    return app
  }

  it('shows local history separately from the Trial limit and points to repair', async () => {
    withBank({
      [LIST]: () => jsonResponse([bank, { ...bank, id: 5, status: 'disconnected' }]),
    })
    renderApp('/connections')
    expect(await screen.findByText(/2 connections saved in Mohr/i)).toBeVisible()
    expect(screen.getByText(/10 new bank connections in total/i)).toBeVisible()
    expect(screen.getByText(/use reconnect/i)).toBeVisible()
    expect(screen.queryByText(/8 (left|remaining|available)/i)).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Reconnect Example Bank' }))
    await waitFor(() => expect(link.open).toHaveBeenCalledTimes(1))
  })

  it('confirms one new bank before Link and sends only the selected institution after OAuth', async () => {
    const mock = withBank()
    const app = await confirmNewBank()
    expect(JSON.parse(String(calls(mock, START, 'POST')[0][1]?.body))).toEqual({ confirm_new_bank: true })
    app.unmount()
    renderApp(REDIRECT)
    await waitFor(() => expect(link.open).toHaveBeenCalledTimes(2))
    const options = link.load.mock.calls.at(-1)![0]
    act(() => options.onSuccess('public-synthetic', {
      institution: { ...nextBank, extra: 'ignored' },
      accounts: [{ id: 'ignored' }],
    }))
    await screen.findByText(/Bank connected. 5 added/)
    expect(JSON.parse(String(calls(mock, EXCHANGE, 'POST')[0][1]?.body))).toEqual({
      public_token: 'public-synthetic', exchange_handle: HANDLE,
      institution_id: nextBank.institution_id, institution_name: nextBank.name,
    })
    expect(screen.getByRole('checkbox', { name: /different bank/i })).not.toBeChecked()
    expect(sessionStorage.length).toBe(0)
  })

  it('prevents a new link during disconnect confirmation and explains the lost slot', async () => {
    const mock = withBank()
    const user = userEvent.setup()
    renderApp('/connections')
    const start = await screen.findByRole('button', { name: 'Connect a bank' })
    await user.click(screen.getByRole('checkbox', { name: /read-only/i }))
    await user.click(screen.getByRole('checkbox', { name: /different bank/i }))
    expect(start).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Disconnect Example Bank' }))
    expect(screen.getByRole('group', { name: /disconnect example bank/i }))
      .toHaveTextContent(/won’t restore a Trial slot/)
    expect(start).toBeDisabled()
    expect(calls(mock, START, 'POST')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(start).toBeEnabled()
  })

  it('keeps a disconnected bank in the local limit even with stale authorization', async () => {
    withBank({
      [CONFIG]: () => jsonResponse({ ...policy, item_limit: 2 }),
      [LIST]: () => jsonResponse([bank, { ...bank, id: 5, status: 'disconnected' }]),
    })
    renderApp('/connections')
    expect(await screen.findByRole('button', { name: 'Reconnect Example Bank' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Connect a bank' })).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it.each([
    { institution: { ...nextBank, name: ' example    BANK ' } },
    { institution: null },
    { institution: { name: 'Another Bank' } },
    { institution: { ...nextBank, name: '   ' } },
    { institution: { ...nextBank, institution_id: 'a'.repeat(101) } },
  ])('cancels before exchange on duplicate or incomplete Link metadata', async (metadata) => {
    const mock = withBank()
    await confirmNewBank()
    const options = link.load.mock.calls.at(-1)![0]
    act(() => {
      options.onSuccess('public-synthetic', metadata)
      options.onSuccess('public-synthetic', { institution: nextBank })
    })
    await waitFor(() => expect(calls(mock, CANCEL, 'POST')).toHaveLength(1))
    expect(await screen.findByRole('alert')).toHaveTextContent(/reconnect|verify/i)
    expect(calls(mock, EXCHANGE, 'POST')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(sessionStorage.length).toBe(0)
  })

  it('does not retry the exchange if the server recognizes a matching institution ID', async () => {
    const mock = withBank({ [EXCHANGE]: () => jsonResponse({ detail: 'private response' }, 409) })
    await confirmNewBank()
    act(() => link.load.mock.calls.at(-1)![0].onSuccess('public-synthetic', { institution: nextBank }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/reconnect/i)
    expect(alert).not.toHaveTextContent('private response')
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(calls(mock, SYNC, 'POST')).toHaveLength(0)
  })

  it('recovers a saved bank with Sync now instead of starting another Link', async () => {
    let attempts = 0
    const active = { ...bank, status: 'active' }
    const mock = setup({
      [CONFIG]: () => jsonResponse(policy),
      [LIST]: () => jsonResponse(attempts ? [active] : []),
      [SYNC]: () => ++attempts === 1
        ? jsonResponse({ detail: 'private response' }, 503)
        : jsonResponse({ connection_id: 3, status: 'active', added: 1, modified: 0, removed: 0 }),
    })
    await startInitial()
    act(() => link.load.mock.calls.at(-1)![0].onSuccess('public-synthetic', { institution: nextBank }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/Bank saved. Use Sync now for Example Bank/i)
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    await userEvent.click(await screen.findByRole('button', { name: 'Sync now for Example Bank' }))
    await waitFor(() => expect(calls(mock, SYNC, 'POST')).toHaveLength(2))
    expect(calls(mock, EXCHANGE, 'POST')).toHaveLength(1)
    expect(calls(mock, START, 'POST')).toHaveLength(1)
    expect(link.open).toHaveBeenCalledTimes(1)
  })

  it.each(['timeout', 'unreachable', 'service error', 'invalid response'])(
    'offers only a read-only Connections refresh after an uncertain exchange (%s)',
    async (failure) => {
      let saved = false
      const pending = deferred<Response>()
      const mock = setup({
        [CONFIG]: () => jsonResponse(policy),
        [LIST]: () => jsonResponse(saved ? [{ ...bank, status: 'active' }] : []),
        [EXCHANGE]: () => {
          saved = true
          if (failure === 'timeout') return pending.promise
          if (failure === 'unreachable') throw new Error('private response')
          return jsonResponse({ detail: 'private response' }, failure === 'service error' ? 503 : 201)
        },
      })
      await startInitial()
      if (failure === 'timeout') vi.useFakeTimers()
      try {
        await act(async () => {
          link.load.mock.calls.at(-1)![0].onSuccess('public-synthetic', { institution: nextBank })
          if (failure === 'timeout') await vi.advanceTimersByTimeAsync(15_001)
        })
      } finally {
        vi.useRealTimers()
      }
      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent(/refresh connections/i)
      expect(alert).not.toHaveTextContent('private response')
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Connect a bank' })).toBeNull()
      await userEvent.click(screen.getByRole('button', { name: /refresh connections/i }))
      expect(await screen.findByRole('button', { name: 'Sync now for Example Bank' })).toBeVisible()
      if (failure === 'timeout') {
        await act(async () => pending.resolve(jsonResponse({
          connection: { id: 3, institution_name: bank.institution_name, status: 'active', linked_accounts: [] },
        }, 201)))
      }
      expect(calls(mock, LIST)).toHaveLength(2)
      expect(calls(mock, START, 'POST')).toHaveLength(1)
      expect(calls(mock, EXCHANGE, 'POST')).toHaveLength(1)
      expect(calls(mock, CANCEL, 'POST')).toHaveLength(0)
      expect(calls(mock, SYNC, 'POST')).toHaveLength(0)
      expect(sessionStorage.length).toBe(0)
    },
  )

  it.each([1, 10])('sends optional institution metadata only to a multi-bank pilot for the first bank (limit %i)', async (item_limit) => {
    const mock = setup({ [CONFIG]: () => jsonResponse({ ...policy, item_limit }) })
    await startInitial()
    act(() => link.load.mock.calls.at(-1)![0].onSuccess('public-synthetic', { institution: nextBank }))
    await screen.findByText(/Bank connected. 5 added/)
    expect(calls(mock, START, 'POST')[0][1]?.body).toBeUndefined()
    expect(JSON.parse(String(calls(mock, EXCHANGE, 'POST')[0][1]?.body))).toEqual({
      public_token: 'public-synthetic', exchange_handle: HANDLE,
      ...(item_limit > 1 ? { institution_id: nextBank.institution_id, institution_name: nextBank.name } : {}),
    })
  })

  it('cancels an additional bank without usable metadata after an OAuth redirect', async () => {
    const mock = withBank()
    const app = await confirmNewBank()
    app.unmount()
    renderApp(REDIRECT)
    await waitFor(() => expect(link.open).toHaveBeenCalledTimes(2))
    act(() => link.load.mock.calls.at(-1)![0].onSuccess('public-synthetic', { institution: null }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/verify/i)
    await waitFor(() => expect(calls(mock, CANCEL, 'POST')).toHaveLength(1))
    expect(calls(mock, EXCHANGE, 'POST')).toHaveLength(0)
  })

  it('leaves Sandbox requests unchanged when Link supplies institution metadata', async () => {
    const mock = setup({
      [CONFIG]: () => jsonResponse({ environment: 'sandbox', can_connect: true, item_limit: null }),
      [LIST]: () => jsonResponse([bank]),
    })
    renderApp('/connections')
    await userEvent.click(await screen.findByRole('button', { name: 'Connect a bank' }))
    await waitFor(() => expect(link.open).toHaveBeenCalledTimes(1))
    expect(calls(mock, START, 'POST')[0][1]?.body).toBeUndefined()
    act(() => link.load.mock.calls.at(-1)![0].onSuccess('public-synthetic', { institution: nextBank }))
    await screen.findByText(/Bank connected. 5 added/)
    expect(JSON.parse(String(calls(mock, EXCHANGE, 'POST')[0][1]?.body))).toEqual({
      public_token: 'public-synthetic', exchange_handle: HANDLE,
    })
  })
})

describe('Plaid OAuth return', () => {
  it('resumes the initial attempt once after reload, then exchanges and syncs once', async () => {
    const rotated = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFG'
    let reserved = false
    const mock = setup({
      [CONFIG]: () => jsonResponse({ ...config, can_connect: !reserved }),
      [RESUME]: () => jsonResponse({ ...continuation, exchange_handle: rotated }),
    })
    const app = await startInitial()
    reserved = true
    const flow = flowHeader(mock, START)
    expect(flow).toMatch(/^[a-f0-9-]{36}$/)
    expect(sessionStorage.length).toBe(1)
    expect(sessionStorage.getItem(sessionStorage.key(0)!)).toBe(flow)
    expect(localStorage.length).toBe(0)
    expect(link.load.mock.calls.at(-1)?.[0].receivedRedirectUri).toBeUndefined()
    app.unmount()
    renderApp(REDIRECT)
    await waitFor(() => expect(link.open).toHaveBeenCalledTimes(2))
    expect(flowHeader(mock, RESUME)).toBe(flow)
    expect(calls(mock, START, 'POST')).toHaveLength(1)
    expect(window.location.search).toBe('')
    const options = link.load.mock.calls.at(-1)![0]
    expect(options.token).toBe(TOKEN)
    expect(options.receivedRedirectUri).toBe(window.location.origin + REDIRECT)
    act(() => {
      options.onSuccess('public-synthetic')
      options.onSuccess('public-synthetic')
    })
    await screen.findByText(/Bank connected. 5 added/)
    expect(calls(mock, EXCHANGE, 'POST')).toHaveLength(1)
    expect(JSON.parse(String(calls(mock, EXCHANGE, 'POST')[0][1]?.body))).toEqual({
      public_token: 'public-synthetic', exchange_handle: rotated,
    })
    expect(calls(mock, SYNC, 'POST')).toHaveLength(1)
    expect(calls(mock, COMPLETE, 'POST')).toHaveLength(0)
    expect(sessionStorage.length).toBe(0)
    expect(requestLog(mock).join(' ')).not.toContain('oauth_state_id')
  })

  it.each(['updating', 'active'])('resumes a repair at the limit when the bank is now %s', async (status) => {
    let returned = false
    const mock = setup({
      [CONFIG]: () => jsonResponse({ ...config, can_connect: false }),
      [LIST]: () => jsonResponse(returned ? [{ ...bank, status }] : [bank]),
      [RESUME]: () => jsonResponse({ ...continuation, connection_id: 3, exchange_handle: null }),
    })
    const app = renderApp('/connections')
    await userEvent.click(await screen.findByRole('button', { name: 'Reconnect Example Bank' }))
    await waitFor(() => expect(link.open).toHaveBeenCalledTimes(1))
    const id = flowHeader(mock, UPDATE)
    expect(id).toBeTruthy()
    returned = true
    app.unmount()
    renderApp(REDIRECT)
    await waitFor(() => expect(link.open).toHaveBeenCalledTimes(2))
    expect(flowHeader(mock, RESUME)).toBe(id)
    const options = link.load.mock.calls.at(-1)![0]
    expect(options.receivedRedirectUri).toBe(window.location.origin + REDIRECT)
    expect(calls(mock, UPDATE, 'POST')).toHaveLength(1)
    act(() => options.onSuccess(null))
    await waitFor(() => expect(calls(mock, COMPLETE, 'POST')).toHaveLength(1))
    expect(calls(mock, EXCHANGE, 'POST')).toHaveLength(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('does not cancel an attempt another tab may have already resumed', async () => {
    const mock = setup({ [RESUME]: () => jsonResponse({}, 404) })
    const app = await startInitial()
    app.unmount()
    renderApp(REDIRECT)
    await screen.findByRole('alert')
    expect(calls(mock, CANCEL, 'POST')).toHaveLength(0)
    expect(sessionStorage.length).toBe(0)
    expect(link.open).toHaveBeenCalledTimes(1)
  })

  it('explains a pending return while the bank opens and the exchange is in flight', async () => {
    const pending = deferred<Response>()
    setup({ [EXCHANGE]: () => pending.promise })
    const app = await startInitial()
    app.unmount()
    renderApp(REDIRECT)
    await waitFor(() => expect(link.open).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('status')).toHaveTextContent(/bank window/i)
    act(() => link.load.mock.calls.at(-1)![0].onSuccess('public-synthetic'))
    expect(screen.getByRole('status')).toHaveTextContent(/saving/i)
    await act(async () => pending.resolve(jsonResponse({}, 503)))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
  })

  it('releases a cancelled flow and blocks replay of the callback', async () => {
    const mock = setup()
    const app = await startInitial()
    const flow = flowHeader(mock, START)
    act(() => link.load.mock.calls.at(-1)![0].onExit(null))
    await waitFor(() => expect(calls(mock, CANCEL, 'POST')).toHaveLength(1))
    expect(flowHeader(mock, CANCEL)).toBe(flow)
    expect(sessionStorage.length).toBe(0)
    app.unmount()
    renderApp(REDIRECT)
    await screen.findByRole('alert')
    expect(calls(mock, RESUME, 'POST')).toHaveLength(0)
    expect(link.open).toHaveBeenCalledTimes(1)
  })

  it.each([
    '?oauth_state_id=',
    '?oauth_state_id=first&oauth_state_id=second',
    '?oauth_state_id=first&redirect=https://example.invalid',
    '?oauth_state_id=first#',
    '?oauth_state_id=first#second',
  ])('refuses a malformed callback %s', async (search) => {
    const mock = setup()
    const app = await startInitial()
    app.unmount()
    renderApp('/connections' + search)
    await screen.findByRole('alert')
    expect(window.location.search).toBe('')
    expect(window.location.hash).toBe('')
    expect(calls(mock, RESUME, 'POST')).toHaveLength(0)
    expect(link.open).toHaveBeenCalledTimes(1)
  })

  it.each([
    () => jsonResponse({ detail: 'private response' }, 404),
    () => jsonResponse({ ...continuation, environment: 'sandbox' }),
    () => jsonResponse({ ...continuation, expiration: '2000-01-01T00:00:00Z' }),
    () => jsonResponse({ ...continuation, connection_id: 3, exchange_handle: null }),
  ])('rejects an expired, unavailable or mismatched continuation', async (resume) => {
    const mock = setup({ [RESUME]: resume })
    const app = await startInitial()
    app.unmount()
    renderApp(REDIRECT)
    const alert = await screen.findByRole('alert')
    expect(alert).not.toHaveTextContent('private response')
    expect(sessionStorage.length).toBe(0)
    expect(link.open).toHaveBeenCalledTimes(1)
    expect(calls(mock, EXCHANGE, 'POST')).toHaveLength(0)
  })

  it('drops callback state when session restore redirects to login', async () => {
    let signedIn = true
    const mock = setup({
      '/api/auth/me/': () => signedIn
        ? jsonResponse({ id: 1, email: 'user@example.com' })
        : jsonResponse({}, 401),
    })
    const app = await startInitial()
    signedIn = false
    app.unmount()
    renderApp(REDIRECT)
    expect(await screen.findByLabelText('Email')).toBeInTheDocument()
    expect(JSON.stringify(history.state)).not.toContain('oauth_state_id')
    expect(sessionStorage.length).toBe(0)
    expect(calls(mock, RESUME, 'POST')).toHaveLength(0)
  })

  it('does not open Link until the server confirms this session after a reload', async () => {
    const pending = deferred<Response>()
    setup({ [RESUME]: () => pending.promise })
    const app = await startInitial()
    app.unmount()
    renderApp(REDIRECT)
    await waitFor(() => expect(window.location.search).toBe(''))
    expect(link.open).toHaveBeenCalledTimes(1)
    await act(async () => pending.resolve(jsonResponse({}, 401)))
    expect(await screen.findByLabelText('Email')).toBeInTheDocument()
    expect(sessionStorage.length).toBe(0)
    expect(window.location.search).toBe('')
    expect(JSON.stringify(history.state)).not.toContain('oauth_state_id')
  })
})
