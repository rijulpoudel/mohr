import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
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

const timestamps = {
  created_at: '2026-12-01T12:00:00Z',
  updated_at: '2026-12-01T12:00:00Z',
}
const checking = {
  id: 7,
  name: 'Checking',
  account_type: 'checking',
  opening_balance: '200.00',
  current_balance: '200.00',
  sync_pending: false,
  is_archived: false,
  ...timestamps,
}
const food = {
  id: 12,
  name: 'Food',
  category_type: 'expense',
  is_archived: false,
  ...timestamps,
}

function serve(handler: FetchHandler) {
  return installFetchMock((url, init) => {
    if (url === '/api/auth/me/') {
      return jsonResponse({ id: 1, email: 'test@example.com' })
    }
    if (url === '/api/auth/csrf/') {
      setCsrfCookie()
      return jsonResponse({})
    }
    if (url.startsWith('/api/transactions/') && init?.method === 'GET') {
      return jsonResponse([])
    }
    return handler(url, init)
  })
}

describe('first transaction setup', () => {
  it('follows the add link when the previous screen left focus on the main landmark', async () => {
    const accounts = deferred<Response>()
    serve((url) => {
      if (url === '/api/accounts/') return accounts.promise
      if (url === '/api/categories/') return jsonResponse([])
      return jsonResponse({}, 404)
    })
    renderApp('/transactions#transaction-create-heading')
    const main = await screen.findByRole('main')
    main.focus()
    expect(main).toHaveFocus()
    await act(async () => { accounts.resolve(jsonResponse([])) })
    await screen.findByLabelText('Opening balance')
    const heading = screen.getByRole('heading', { name: 'Add transaction' })
    await waitFor(() => expect(heading).toHaveFocus())
  })

  it('creates checking, saves a chosen category, then returns to the same draft', async () => {
    const user = userEvent.setup()
    const mock = serve((url, init) => {
      const create = init?.method === 'POST'
      if (url === '/api/accounts/') return create ? jsonResponse(checking, 201) : jsonResponse([])
      if (url === '/api/categories/') return create ? jsonResponse(food, 201) : jsonResponse([])
      if (url === '/api/transactions/' && create) {
        return jsonResponse({
          ...JSON.parse(String(init?.body)),
          id: 24,
          source: 'manual',
          provider_name: '',
          is_planned: false,
          is_pending: false,
          is_pending_initial_import: false,
          is_transfer: false,
          refund_category: null,
          ...timestamps,
        }, 201)
      }
      return jsonResponse({}, 404)
    })
    renderApp('/transactions#transaction-create-heading')
    const balance = await screen.findByLabelText('Opening balance')
    expect(screen.getByRole('dialog', { name: 'Add transaction' })).toBeVisible()
    const heading = screen.getByRole('heading', { name: 'Add transaction' })
    await waitFor(() => expect(heading).toHaveFocus())
    await user.type(screen.getByLabelText('Note'), 'Lunch')
    await user.type(screen.getByLabelText('Amount'), '5')
    await user.type(balance, '200')
    await user.keyboard('{Enter}')
    const name = await screen.findByLabelText('Expense category name')
    await waitFor(() => expect(name).toHaveFocus())
    const accountWrite = calls(mock, '/api/accounts/', 'POST')
    expect(accountWrite).toHaveLength(1)
    expect(JSON.parse(String(accountWrite[0][1]?.body))).toEqual({
      name: 'Checking', account_type: 'checking', opening_balance: '200.00',
    })
    expect(new Headers(accountWrite[0][1]?.headers).get('X-CSRFToken')).toBe(CSRF_TOKEN)
    expect(screen.getByLabelText('New transaction account')).toHaveValue('7')
    await user.click(screen.getByRole('button', { name: 'Food' }))
    expect(name).toHaveValue('Food')
    expect(calls(mock, '/api/categories/', 'POST')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Create category' }))
    const categoryWrite = calls(mock, '/api/categories/', 'POST')
    expect(categoryWrite).toHaveLength(1)
    expect(JSON.parse(String(categoryWrite[0][1]?.body))).toEqual({
      name: 'Food', category_type: 'expense',
    })
    expect(new Headers(categoryWrite[0][1]?.headers).get('X-CSRFToken')).toBe(CSRF_TOKEN)
    await waitFor(() => expect(screen.getByLabelText('Amount')).toHaveFocus())
    expect(screen.getByLabelText('Note')).toHaveValue('Lunch')
    expect(screen.getByLabelText('New transaction category')).toHaveValue('12')
    expect(screen.getByLabelText('Amount')).toHaveValue('5')
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))
    const notice = await screen.findByText('Transaction created.')
    expect(notice).toBeVisible()
    await waitFor(() => expect(notice).toHaveFocus())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    const created = calls(mock, '/api/transactions/', 'POST')
    expect(created).toHaveLength(1)
    expect(JSON.parse(String(created[0][1]?.body))).toMatchObject({
      account: 7, category: 12, transaction_type: 'expense', note: 'Lunch', amount: '5.00',
    })
    // A subsequent results refresh must retain both new options.
    await user.click(screen.getByRole('button', { name: 'Filters' }))
    await user.selectOptions(screen.getByLabelText('Category'), '12')
    await screen.findByText(/No matches for these filters/)
    expect(within(screen.getByLabelText('Account')).getByText('Checking')).toBeInTheDocument()
    await user.click(screen.getByRole('link', { name: 'Add transaction' }))
    expect(screen.queryByLabelText('Opening balance')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Expense category name')).not.toBeInTheDocument()
  })

  it('skips existing steps, respects archived names and scopes suggestions to the selected type', async () => {
    const user = userEvent.setup()
    const mock = serve((url, init) => {
      if (url === '/api/accounts/') return jsonResponse([checking])
      if (url === '/api/categories/') {
        if (init?.method === 'POST') return jsonResponse({ ...food, id: 29, name: 'Supplies' }, 201)
        return jsonResponse([
          { ...food, name: 'FOOD', is_archived: true },
          { ...food, id: 15, name: 'Supplies', category_type: 'income' },
        ])
      }
      return jsonResponse({}, 404)
    })
    renderApp('/transactions')
    await user.click(await screen.findByRole('link', { name: 'Add transaction' }))
    await screen.findByLabelText('Expense category name')
    expect(screen.queryByLabelText('Opening balance')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Food' })).not.toBeInTheDocument()
    await user.type(screen.getByLabelText('Expense category name'), ' food {Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent(/archived/i)
    expect(calls(mock, '/api/categories/', 'POST')).toHaveLength(0)
    await user.selectOptions(screen.getByLabelText('New transaction type'), 'income')
    expect(screen.queryByLabelText('Expense category name')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Create category' })).not.toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('New transaction type'), 'expense')
    await user.type(screen.getByLabelText('Expense category name'), ' Supplies {Enter}')
    expect(screen.getByLabelText('New transaction account')).toHaveValue('7')
    expect(screen.getByLabelText('New transaction category')).toHaveValue('29')
    expect(calls(mock, '/api/accounts/', 'POST')).toHaveLength(0)
    expect(JSON.parse(String(calls(mock, '/api/categories/', 'POST')[0][1]?.body))).toEqual({
      name: 'Supplies', category_type: 'expense',
    })
  })

  it('waits for metadata and a successful retry, then keeps a signed opening balance through errors', async () => {
    const user = userEvent.setup()
    const initial = deferred<Response>()
    let reads = 0
    const mock = serve((url, init) => {
      if (url === '/api/categories/') return jsonResponse([food])
      if (url === '/api/accounts/') {
        if (init?.method === 'POST') return jsonResponse({ opening_balance: ['Check this balance.'] }, 400)
        return ++reads === 1 ? initial.promise : jsonResponse([{ ...checking, is_archived: true }])
      }
      return jsonResponse({}, 404)
    })
    renderApp('/transactions')
    await screen.findByText('Loading your transactions…')
    expect(screen.queryByLabelText('Opening balance')).not.toBeInTheDocument()
    await act(async () => { initial.resolve(jsonResponse({}, 500)) })
    await screen.findByRole('alert')
    expect(screen.queryByLabelText('Opening balance')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await user.click(await screen.findByRole('link', { name: 'Add transaction' }))
    const balance = await screen.findByLabelText('Opening balance')
    await user.type(balance, '123.456{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent(/decimal/)
    expect(calls(mock, '/api/accounts/', 'POST')).toHaveLength(0)
    await user.clear(balance)
    await user.type(balance, '-14.5{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('Check this balance.')
    expect(balance).toHaveValue('-14.5')
    expect(JSON.parse(String(calls(mock, '/api/accounts/', 'POST')[0][1]?.body))).toMatchObject({
      opening_balance: '-14.50',
    })
  })

  it('skips category setup when only an account is missing and accepts a zero balance', async () => {
    const user = userEvent.setup()
    const mock = serve((url, init) => {
      if (url === '/api/categories/') return jsonResponse([food])
      if (url === '/api/accounts/') {
        if (init?.method !== 'POST') return jsonResponse([])
        return jsonResponse({
          ...checking, name: 'Daily cash', account_type: 'cash',
          opening_balance: '0.00', current_balance: '0.00',
        }, 201)
      }
      return jsonResponse({}, 404)
    })
    renderApp('/transactions')
    await user.click(await screen.findByRole('link', { name: 'Add transaction' }))
    await user.selectOptions(await screen.findByLabelText('Account type'), 'cash')
    await user.type(screen.getByLabelText('Account name (optional)'), 'Daily cash')
    await user.type(screen.getByLabelText('Opening balance'), '0{Enter}')
    expect(JSON.parse(String(calls(mock, '/api/accounts/', 'POST')[0][1]?.body))).toEqual({
      name: 'Daily cash', account_type: 'cash', opening_balance: '0.00',
    })
    expect(calls(mock, '/api/categories/', 'POST')).toHaveLength(0)
    expect(screen.getByLabelText('New transaction category')).toHaveValue('12')
    await waitFor(() => expect(screen.getByLabelText('Amount')).toHaveFocus())
  })

  it('blocks duplicate submissions and type changes while saving, then clears expired sessions', async () => {
    const user = userEvent.setup()
    const saving = deferred<Response>()
    const mock = serve((url, init) => {
      if (url === '/api/accounts/') return jsonResponse([checking])
      if (url === '/api/categories/') return init?.method === 'POST' ? saving.promise : jsonResponse([])
      return jsonResponse({}, 404)
    })
    renderApp('/transactions')
    await user.click(await screen.findByRole('link', { name: 'Add transaction' }))
    await user.selectOptions(await screen.findByLabelText('New transaction type'), 'income')
    const form = await screen.findByRole('form', { name: 'Create an income category' })
    await user.click(within(form).getByRole('button', { name: 'Salary' }))
    await user.click(within(form).getByRole('button', { name: 'Create category' }))
    fireEvent.submit(form)
    expect(screen.getByLabelText('New transaction type')).toBeDisabled()
    fireEvent.change(screen.getByLabelText('New transaction type'), { target: { value: 'expense' } })
    expect(screen.getByLabelText('New transaction type')).toHaveValue('income')
    expect(calls(mock, '/api/categories/', 'POST')).toHaveLength(1)
    await act(async () => { saving.resolve(jsonResponse({}, 401)) })
    await screen.findByLabelText('Email')
    expect(window.location.pathname).toBe('/login')
  })
})
