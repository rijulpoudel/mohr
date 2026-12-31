import { describe, expect, it } from 'vitest'
import type { BillInput, PlanningAccount, ReservedExpense, SpendPlan } from '../planning/types'
import {
  CSRF_TOKEN, deferred, emptyResponse, installFetchMock, jsonResponse, requestLog, setCsrfCookie,
} from '../test/testUtils'
import {
  createBill, deleteBill, deleteSpendPlan, fetchChargeHistory, fetchPlanning,
  saveSpendPlan, setDismissed, setPaymentIgnored, updateBill,
} from './planning'

const account: PlanningAccount = {
  id: 7, name: 'Checking', account_type: 'checking', current_balance: '-9.40',
  is_archived: false, sync_status: 'current', last_synced_at: '2028-02-29T08:15:00.123456Z',
}
const input: BillInput = {
  name: 'Bus pass', account: 7, kind: 'subscription', amount: '29.99',
  frequency: 'monthly', start_date: '2028-01-31', next_index: 0, paused: false,
}
const bill = { ...input, id: 18 }
const plan: SpendPlan = {
  account: 7, payday: '2028-02-29', essentials: '30.01', other: '0.00', cushion: '100.00',
}
const expense: ReservedExpense = {
  id: 3, account: 7, amount: '10.00', date: '2028-02-27', note: '', status: 'pending',
}
const snapshot = { accounts: [account], bills: [bill], plan, expenses: [expense], payments: [] }

describe('posted bill payments', () => {
  const payment = {
    bill: 18, transaction: 77, index: 1, date: '2024-03-01', due_date: '2024-02-29',
    name: 'Bus pass', amount: '29.99', ignored: false,
  }
  const paid = {
    ...snapshot, bills: [{ ...bill, start_date: '2024-01-31' }], payments: [payment],
  }
  it('requests posted matches in the balance snapshot for the current reporting day', async () => {
    const mock = installFetchMock(() => jsonResponse(paid))
    await expect(fetchPlanning()).resolves.toEqual(paid)
    const headers = new Headers(mock.mock.calls[0][1]?.headers)
    expect(headers.get('X-Mohr-Payments')).toBe('1')
    expect(headers.get('X-Mohr-Time-Zone')).toBeTruthy()
    expect(requestLog(mock)).toEqual(['GET /api/planning/'])
  })

  it.each([
    { payments: undefined }, { payments: [null] }, { payments: [payment, { ...payment, transaction: 78 }] },
    { payments: [payment, { ...payment, index: 2, date: '2024-03-31', due_date: '2024-03-31' }] },
    { accounts: [{ ...account, is_archived: true }] },
    { bills: [{ ...paid.bills[0], paused: true }] },
    { bills: [{ ...paid.bills[0], next_index: 2 }] },
    { bills: [{ ...paid.bills[0], start_date: '9999-01-31' }],
      payments: [{ ...payment, due_date: '9999-02-28', date: '9999-02-28' }] },
    ...[
      { transaction: 0 }, { transaction: expense.id }, { bill: 13 }, { name: '' }, { ignored: 0 },
      { amount: '9.99' }, { due_date: '2024-02-28' }, { index: 1.2 }, { index: -1 },
      { date: '2024-02-26' }, { date: '2024-03-03' }, { date: '2024-02-30' }, { extra: 1 },
    ].map(change => ({ payments: [{ ...payment, ...change }] })),
  ])('rejects inconsistent payment evidence before it can reduce reserves %#', async patch => {
    installFetchMock(() => jsonResponse({ ...paid, ...patch }))
    await expect(fetchPlanning()).rejects.toThrow('Unexpected server response.')
  })

  it('sends only the expected due date and correction, with CSRF protection', async () => {
    setCsrfCookie()
    const mock = installFetchMock(path => path === '/api/auth/csrf/' ? jsonResponse({}) : emptyResponse())
    for (const ignored of [true, false]) {
      await setPaymentIgnored(payment, ignored)
      const [path, init] = mock.mock.calls.at(-1)!
      expect(path).toBe('/api/planning/bills/18/payments/77/')
      expect(init?.method).toBe('PUT')
      expect(new Headers(init?.headers).get('X-CSRFToken')).toBe(CSRF_TOKEN)
      expect(JSON.parse(String(init?.body))).toEqual({ ignored, due_date: payment.due_date })
    }
  })

  it('rejects invalid correction identifiers before any request', async () => {
    const mock = installFetchMock(() => emptyResponse())
    for (const patch of [{ bill: 0 }, { transaction: 0 }, { transaction: 1.1 }, { due_date: '2024-02-30' }]) {
      await expect(setPaymentIgnored({ ...payment, ...patch }, true)).rejects.toThrow()
    }
    expect(mock).not.toHaveBeenCalled()
  })
})

describe('recurring payment review', () => {
  const charge = { id: 1, name: 'Bus pass', date: '2028-01-31', account: 7, amount: '29.99', review: null }

  it('reads each charge once and links reviews to the source without resending the history', async () => {
    setCsrfCookie()
    const history = [charge, { ...charge, id: 2, review: 'tracked' }, { ...charge, id: 3, review: 'dismissed' }]
    const mock = installFetchMock((path) => {
      if (path === '/api/auth/csrf/') return jsonResponse({})
      if (path === '/api/planning/history/') return jsonResponse(history)
      if (path === '/api/planning/bills/') return jsonResponse(bill, 201)
      return emptyResponse()
    })
    await expect(fetchChargeHistory()).resolves.toEqual(history)
    await setDismissed(1, true)
    await setDismissed(1, false)
    await expect(createBill(bill, 1)).resolves.toEqual(bill)
    expect(requestLog(mock)).toEqual([
      'GET /api/planning/history/',
      'GET /api/auth/csrf/', 'POST /api/planning/dismissals/1/',
      'GET /api/auth/csrf/', 'DELETE /api/planning/dismissals/1/',
      'GET /api/auth/csrf/', 'POST /api/planning/bills/',
    ])
    for (const [path, init] of mock.mock.calls) {
      if (path === '/api/auth/csrf/') continue
      const headers = new Headers(init?.headers)
      expect(headers.get('X-Mohr-Time-Zone')).toBeTruthy()
      if (init?.method !== 'GET') expect(headers.get('X-CSRFToken')).toBe(CSRF_TOKEN)
      if (path === '/api/planning/bills/') {
        expect(JSON.parse(String(init?.body))).toEqual({ ...input, source_transaction: 1 })
      } else expect(init?.body).toBeUndefined()
    }
  })

  it.each([
    { rows: {} }, { rows: [charge, charge] }, { rows: [{ ...charge, review: 'approved' }] },
    { rows: [{ ...charge, amount: '0.00' }] }, { rows: [{ ...charge, name: 1 }] },
    { rows: [{ ...charge, date: '2027-02-29' }] }, { rows: [{ ...charge, account: -1 }] },
  ])('rejects malformed suggestion history %#', async ({ rows }) => {
    installFetchMock(() => jsonResponse(rows))
    await expect(fetchChargeHistory()).rejects.toThrow('Unexpected server response.')
  })

  it('never turns a bad source ID into a manual schedule or an invalid path', async () => {
    const mock = installFetchMock(() => emptyResponse())
    for (const id of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(setDismissed(id, true)).rejects.toThrow('Invalid transaction id.')
      await expect(createBill(input, id)).rejects.toThrow('Invalid transaction id.')
    }
    expect(mock).not.toHaveBeenCalled()
  })
})

describe('planning snapshots', () => {
  it('loads an independent owner snapshot for each read, including accounts needing attention', async () => {
    const archived = { ...account, is_archived: true, sync_status: 'stale', last_synced_at: null }
    const changed = { ...snapshot, accounts: [archived], plan: null }
    const mock = installFetchMock(() => jsonResponse(snapshot))
    mock.mockResolvedValueOnce(jsonResponse(changed))
    await expect(Promise.all([fetchPlanning(), fetchPlanning()])).resolves.toEqual([changed, snapshot])
    expect(requestLog(mock)).toEqual(['GET /api/planning/', 'GET /api/planning/'])
    expect(mock.mock.calls[0][1]?.credentials).toBe('include')
  })

  it.each([
    { bills: null }, { plan: undefined }, { extra: true }, { accounts: [] },
    { accounts: [account, account] }, { bills: [bill, bill] }, { expenses: [expense, expense] },
    { accounts: [{ ...account, current_balance: 1 }] },
    { accounts: [{ ...account, sync_status: 'ok' }] },
    { accounts: [{ ...account, last_synced_at: null }] },
    { accounts: [{ ...account, last_synced_at: '2027-02-29T08:15:00Z' }] },
    { bills: [{ ...bill, amount: '0.00' }] }, { bills: [{ ...bill, amount: '99999999999.99' }] },
    { bills: [{ ...bill, account: 10 }] }, { bills: [{ ...bill, name: ' ' }] },
    { bills: [{ ...bill, frequency: 'daily' }] }, { bills: [{ ...bill, next_index: -1 }] },
    { bills: [{ ...bill, paused: 1 }] }, { bills: [{ ...bill, id: 1.2 }] },
    { bills: [{ ...bill, start_date: '2027-02-29' }] },
    { expenses: [{ ...expense, amount: '1.2' }] }, { expenses: [{ ...expense, account: 42 }] },
    { expenses: [{ ...expense, status: 'posted' }] }, { expenses: [{ ...expense, extra: true }] },
    { plan: { ...plan, account: 32 } }, { plan: { ...plan, payday: '2027-02-29' } },
    { plan: { ...plan, cushion: '-1.00' } }, { plan: { ...plan, other: null } },
  ])('rejects a malformed or inconsistent snapshot %#', async patch => {
    installFetchMock(() => jsonResponse({ ...snapshot, ...patch }))
    await expect(fetchPlanning()).rejects.toThrow('Unexpected server response.')
  })

  it('forwards cancellation without affecting a later read', async () => {
    const pending = deferred<Response>()
    const mock = installFetchMock(() => jsonResponse(snapshot))
    mock.mockReturnValueOnce(pending.promise)
    const controller = new AbortController()
    const result = fetchPlanning(controller.signal)
    controller.abort()
    await expect(result).rejects.toMatchObject({ status: null })
    expect(mock.mock.calls[0][1]?.signal?.aborted).toBe(true)
    await expect(fetchPlanning()).resolves.toEqual(snapshot)
    pending.resolve(jsonResponse(snapshot))
  })
})

describe('planning edits', () => {
  it('uses the current CSRF token, sends only writable fields and checks each response', async () => {
    setCsrfCookie()
    const paused = { ...bill, paused: true }
    const mock = installFetchMock((path, init) => {
      if (path === '/api/auth/csrf/') return jsonResponse({})
      if (init?.method === 'DELETE') return emptyResponse()
      if (init?.method === 'POST') return jsonResponse(bill, 201)
      return jsonResponse(init?.method === 'PATCH' ? paused : plan)
    })
    await expect(createBill(bill)).resolves.toEqual(bill)
    await expect(updateBill(18, { paused: true })).resolves.toEqual(paused)
    await expect(saveSpendPlan(plan)).resolves.toEqual(plan)
    await deleteBill(18)
    await deleteSpendPlan(plan.account)
    const writes = [
      'POST /api/planning/bills/', 'PATCH /api/planning/bills/18/', 'PUT /api/planning/plan/',
      'DELETE /api/planning/bills/18/', 'DELETE /api/planning/plan/',
    ]
    expect(requestLog(mock)).toEqual(writes.flatMap(write => ['GET /api/auth/csrf/', write]))
    const payloads = mock.mock.calls.filter((_, i) => i % 2).map(([, init]) => {
      expect(new Headers(init?.headers).get('X-CSRFToken')).toBe(CSRF_TOKEN)
      return typeof init?.body === 'string' ? JSON.parse(init.body) : null
    })
    expect(payloads).toEqual([input, { paused: true }, plan, null, { account: plan.account }])
  })

  it('requires a valid account before requesting a plan deletion', async () => {
    const mock = installFetchMock(() => emptyResponse())
    for (const id of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(deleteSpendPlan(id)).rejects.toThrow('Invalid account id.')
    }
    expect(mock).not.toHaveBeenCalled()
  })

  it('rejects unsafe schedule IDs before requesting CSRF', async () => {
    const mock = installFetchMock(() => emptyResponse())
    await expect(updateBill(0, {})).rejects.toThrow('Invalid bill id.')
    await expect(deleteBill(Number.MAX_SAFE_INTEGER + 1)).rejects.toThrow('Invalid bill id.')
    expect(mock).not.toHaveBeenCalled()
  })

  it('rejects incorrect write statuses and mismatched responses', async () => {
    setCsrfCookie()
    installFetchMock(() => jsonResponse(bill))
    await expect(createBill(input)).rejects.toThrow('Unexpected server response.')
    await expect(updateBill(21, { amount: '22.30' })).rejects.toThrow('Unexpected server response.')
    await expect(saveSpendPlan(plan)).rejects.toThrow('Unexpected server response.')
    await expect(deleteSpendPlan(plan.account)).rejects.toThrow('Unexpected server response.')
  })

  it('retains authentication and field errors', async () => {
    setCsrfCookie()
    installFetchMock(path => path === '/api/auth/csrf/' ? jsonResponse({}) :
      jsonResponse({ account: ['Choose an active account.'] }, 400))
    await expect(createBill(input)).rejects.toMatchObject({
      status: 400, fieldErrors: { account: ['Choose an active account.'] },
    })
    installFetchMock(() => jsonResponse({ detail: 'Sign in.' }, 401))
    await expect(fetchPlanning()).rejects.toMatchObject({ status: 401, detail: 'Sign in.' })
  })
})
