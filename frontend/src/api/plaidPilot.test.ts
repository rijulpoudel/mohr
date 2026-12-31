import { describe, expect, it } from 'vitest'
import {
  cancelPlaidLink,
  createPlaidLinkToken,
  createPlaidUpdateLinkToken,
  fetchPlaidConfiguration,
  resumePlaidLink,
} from './plaid'
import {
  calls,
  emptyResponse,
  installFetchMock,
  jsonResponse,
  requestLog,
  setCsrfCookie,
} from '../test/testUtils'

const FLOW = '74b589b8-f86a-47cf-a40b-29237f614f94'
const CONFIG = '/api/plaid/configuration/'
const RESUME = '/api/plaid/link-resume/'
const CANCEL = '/api/plaid/link-cancel/'
const HANDLE = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'
const token = {
  link_token: 'link-synthetic',
  expiration: '2099-01-01T00:00:00Z',
}
const continuation = {
  ...token,
  environment: 'production',
  connection_id: null,
  exchange_handle: HANDLE,
}

describe('Plaid configuration', () => {
  it.each([
    { environment: 'sandbox', can_connect: false, item_limit: null },
    { environment: 'sandbox', can_connect: true, item_limit: null },
    { environment: 'production', can_connect: true, item_limit: 1 },
    { environment: 'production', can_connect: false, item_limit: 1 },
    { environment: 'production', can_connect: false, item_limit: null },
    { environment: 'production', can_connect: false, item_limit: 1, auto_sync_enabled: true },
    { environment: 'sandbox', can_connect: true, item_limit: null, auto_sync_enabled: false },
  ])('reads the server policy, deduplicating only overlapping requests', async (policy) => {
    const mock = installFetchMock(() => jsonResponse(policy))
    await expect(Promise.all([fetchPlaidConfiguration(), fetchPlaidConfiguration()]))
      .resolves.toEqual([policy, policy])
    expect(requestLog(mock)).toEqual(['GET ' + CONFIG])
    await fetchPlaidConfiguration()
    expect(calls(mock, CONFIG)).toHaveLength(2)
  })

  it.each([
    { environment: 'live', can_connect: true, item_limit: 1 },
    { environment: 'production', can_connect: 'no', item_limit: 1 },
    { environment: 'production', can_connect: true, item_limit: 0 },
    { environment: 'production', can_connect: true, item_limit: null },
    { environment: 'sandbox', can_connect: true, item_limit: 1 },
    { environment: 'sandbox', can_connect: true, item_limit: null, extra: 'private' },
    { environment: 'production', can_connect: true, item_limit: 1, auto_sync_enabled: 'true' },
    { environment: 'production', can_connect: true, item_limit: 1, auto_sync_enabled: null },
    { environment: 'production', can_connect: true, item_limit: 1, auto_sync_enabled: true, extra: 1 },
  ])('rejects a malformed or contradictory policy', async (policy) => {
    installFetchMock(() => jsonResponse(policy))
    await expect(fetchPlaidConfiguration()).rejects.toThrow('Unexpected server response.')
  })
})

describe('Plaid OAuth continuation', () => {
  it('uses a tab nonce and CSRF for initial, update, resume and cancellation', async () => {
    const mock = installFetchMock((url) => {
      if (url === '/api/auth/csrf/') {
        setCsrfCookie('csrf-example')
        return jsonResponse({ detail: 'CSRF cookie set.' })
      }
      if (url === '/api/plaid/link-token/') {
        return jsonResponse({ ...token, exchange_handle: HANDLE })
      }
      if (url === '/api/plaid/connections/2/link-token/') return jsonResponse(token)
      if (url === RESUME) return jsonResponse(continuation)
      if (url === CANCEL) return emptyResponse()
      throw new Error('Unexpected request')
    })
    await createPlaidLinkToken(FLOW)
    await createPlaidUpdateLinkToken(2, FLOW)
    await expect(resumePlaidLink(FLOW)).resolves.toEqual(continuation)
    await expect(cancelPlaidLink(FLOW)).resolves.toBeUndefined()
    for (const path of ['/api/plaid/link-token/', '/api/plaid/connections/2/link-token/', RESUME, CANCEL]) {
      const posts = calls(mock, path, 'POST')
      expect(posts).toHaveLength(1)
      const init = posts[0][1]
      const headers = new Headers(init?.headers)
      expect(headers.get('X-Mohr-Plaid-Flow')).toBe(FLOW)
      expect(headers.get('X-CSRFToken')).toBe('csrf-example')
      expect(init?.body).toBe(path === RESUME || path === CANCEL ? '{}' : undefined)
    }
  })

  it('accepts a continuation for an existing connection without an exchange handle', async () => {
    setCsrfCookie()
    const update = { ...continuation, connection_id: 2, exchange_handle: null }
    installFetchMock((url) => url === RESUME ? jsonResponse(update) : jsonResponse({}))
    await expect(resumePlaidLink(FLOW)).resolves.toEqual(update)
  })

  it.each([
    { environment: 'other' },
    { connection_id: '2', exchange_handle: null },
    { connection_id: 2 },
    { connection_id: -1, exchange_handle: null },
    { exchange_handle: null },
    { exchange_handle: 'bad handle' },
    { link_token: '   ' },
    { expiration: '2025-02-29T00:00:00Z' },
    { extra: 'unexpected' },
  ])('rejects invalid continuation data before Link opens', async (override) => {
    setCsrfCookie()
    installFetchMock((url) => url === RESUME
      ? jsonResponse({ ...continuation, ...override })
      : jsonResponse({}))
    await expect(resumePlaidLink(FLOW)).rejects.toThrow('Unexpected server response.')
  })

  it('rejects invalid flow identifiers before fetching', async () => {
    const mock = installFetchMock(() => emptyResponse())
    await expect(resumePlaidLink('malformed')).rejects.toThrow()
    await expect(cancelPlaidLink('')).rejects.toThrow()
    await expect(createPlaidLinkToken('malformed')).rejects.toThrow()
    await expect(createPlaidUpdateLinkToken(2, '')).rejects.toThrow()
    expect(mock).not.toHaveBeenCalled()
  })
})
