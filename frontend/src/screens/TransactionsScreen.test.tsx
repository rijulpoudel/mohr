import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetCategoriesRequest } from '../api/categories'
import { resetTransactionsRequest } from '../api/transactions'
import {
  CSRF_TOKEN,
  calls,
  deferred,
  emptyResponse,
  installFetchMock,
  jsonResponse,
  renderApp,
  requestLog,
  setCsrfCookie,
  type FetchMock,
} from '../test/testUtils'

function transactionFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    account: 1,
    category: 1,
    transaction_type: 'expense',
    amount: '12.50',
    date: '2026-09-10',
    note: 'Groceries',
    source: 'manual',
    provider_name: '',
    is_planned: false,
    is_pending: false,
    is_pending_initial_import: false,
    is_transfer: false,
    refund_category: null,
    created_at: '2026-09-10T10:00:00Z',
    updated_at: '2026-09-10T10:00:00Z',
    ...overrides,
  }
}

function accountFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    name: 'Everyday Checking',
    account_type: 'checking',
    opening_balance: '100.00',
    current_balance: '100.00',
    sync_pending: false,
    is_archived: false,
    created_at: '2026-09-11T14:52:48.008850Z',
    updated_at: '2026-09-11T14:52:48.008850Z',
    ...overrides,
  }
}

function categoryFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    name: 'Food',
    category_type: 'expense',
    is_archived: false,
    created_at: '2026-09-11T16:08:00.000000Z',
    updated_at: '2026-09-11T16:08:00.000000Z',
    ...overrides,
  }
}

function authenticatedTransactionsHandler(
  respond: (url: string, init?: RequestInit) => Response | Promise<Response>,
  options: {
    accounts?: unknown[]
    categories?: unknown[]
  } = {},
) {
  return (url: string, init?: RequestInit) => {
    if (url === '/api/auth/me/') {
      return jsonResponse({ id: 1, email: 'student@example.com' })
    }
    if (url === '/api/accounts/') return jsonResponse(options.accounts ?? [])
    if (url === '/api/categories/') return jsonResponse(options.categories ?? [])
    if (url.startsWith('/api/transactions/')) return respond(url, init)
    return jsonResponse({}, 404)
  }
}

function defaultAccounts() {
  return [
    accountFixture({ id: 1, name: 'Everyday Checking' }),
    accountFixture({
      id: 2,
      name: 'Savings',
      account_type: 'savings',
    }),
  ]
}

function defaultCategories() {
  return [
    categoryFixture({ id: 1, name: 'Salary', category_type: 'income' }),
    categoryFixture({ id: 2, name: 'Food', category_type: 'expense' }),
    categoryFixture({
      id: 3,
      name: 'Transport',
      category_type: 'expense',
    }),
  ]
}

function serverOrderedTransactions() {
  return [
    transactionFixture({
      id: 3,
      account: 2,
      category: 1,
      transaction_type: 'income',
      amount: '2500.00',
      date: '2026-09-11',
      note: 'Monthly paycheck',
    }),
    transactionFixture({
      id: 1,
      account: 1,
      category: 2,
      transaction_type: 'expense',
      amount: '12.50',
      date: '2026-09-10',
      note: '',
    }),
    transactionFixture({
      id: 2,
      account: 1,
      category: 2,
      transaction_type: 'expense',
      amount: '45.00',
      date: '2026-09-09',
      note: 'Dinner',
    }),
  ]
}

function plaidTransactionFixture(overrides: Record<string, unknown> = {}) {
  return transactionFixture({
    source: 'plaid',
    provider_name: 'Chase',
    is_pending: false,
    is_pending_initial_import: false,
    is_transfer: false,
    ...overrides,
  })
}

function searchableRows() {
  return [
    transactionFixture({
      id: 1,
      account: 1,
      category: 2,
      amount: '12.50',
      date: '2026-09-10',
      note: 'Weekly groceries run',
    }),
    transactionFixture({
      id: 2,
      account: 1,
      category: 2,
      amount: '45.00',
      date: '2026-09-09',
      note: 'Unrelated coffee payment',
    }),
    plaidTransactionFixture({
      id: 3,
      account: 1,
      category: 2,
      amount: '30.00',
      date: '2026-09-08',
      note: '',
      provider_name: 'Corner Coffee Roasters',
    }),
    transactionFixture({
      id: 4,
      account: 2,
      category: 1,
      transaction_type: 'income',
      amount: '2500.00',
      date: '2026-09-11',
      note: 'shared token income',
    }),
  ]
}

// Mirrors the backend contract: literal, case-insensitive substring over note
// OR provider_name, combined with the existing relation/date filters.
function filterTransactionsByUrl(
  rows: Array<Record<string, unknown>>,
  url: string,
): Array<Record<string, unknown>> {
  const params = new URL(url, 'http://localhost').searchParams
  return rows.filter((row) => {
    const account = params.get('account')
    if (account !== null && String(row.account) !== account) return false
    const category = params.get('category')
    if (category !== null && String(row.refund_category ?? row.category) !== category) {
      return false
    }
    const type = params.get('transaction_type')
    if (type !== null && row.transaction_type !== type) return false
    const start = params.get('start_date')
    if (start !== null && String(row.date) < start) return false
    const end = params.get('end_date')
    if (end !== null && String(row.date) > end) return false
    const search = params.get('search')
    if (search !== null) {
      const needle = search.toLowerCase()
      const note = typeof row.note === 'string' ? row.note.toLowerCase() : ''
      const provider =
        typeof row.provider_name === 'string'
          ? row.provider_name.toLowerCase()
          : ''
      if (!note.includes(needle) && !provider.includes(needle)) return false
    }
    return true
  })
}

function searchAwareHandler(rows: Array<Record<string, unknown>>) {
  return authenticatedTransactionsHandler(
    (url) => jsonResponse(filterTransactionsByUrl(rows, url)),
    { accounts: defaultAccounts(), categories: defaultCategories() },
  )
}

function transactionRequests(mock: FetchMock): number {
  return mock.mock.calls.filter(([input]) =>
    String(input).startsWith('/api/transactions/'),
  ).length
}

async function openFilters(user = userEvent.setup()) {
  const toggle = screen.getByRole('button', { name: /^Filters/ })
  await user.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('combobox', { name: 'Account' })).toBeVisible()
}

async function openAddTransaction(user = userEvent.setup()) {
  await user.click(await screen.findByRole('link', { name: 'Add transaction' }))
  const dialog = await screen.findByRole('dialog', { name: 'Add transaction' })
  expect(dialog).toBeVisible()
  return dialog
}

async function closeAddTransaction(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Close Add transaction' }))
  expect(screen.queryByRole('dialog', { name: 'Add transaction' })).not.toBeInTheDocument()
}

function typeFilterGroup(): HTMLElement {
  return screen.getByRole('group', { name: 'Transaction type' })
}

function typeFilterButton(name: 'All' | 'Income' | 'Expense'): HTMLElement {
  return within(typeFilterGroup()).getByRole('button', { name })
}

async function chooseTypeFilter(
  user: ReturnType<typeof userEvent.setup>,
  name: 'All' | 'Income' | 'Expense',
) {
  await user.click(typeFilterButton(name))
}

afterEach(() => {
  resetTransactionsRequest()
  resetCategoriesRequest()
})

describe('transactions navigation', () => {
  it('shows Transactions nav before Categories with current-page state when authenticated', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse(serverOrderedTransactions()),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    const nav = await screen.findByRole('navigation', { name: 'Primary' })
    const categoriesLink = within(nav).getByRole('link', { name: 'Categories' })
    const transactionsLink = within(nav).getByRole('link', { name: 'Transactions' })
    expect(transactionsLink).toHaveAttribute('href', '/transactions')
    expect(transactionsLink).toHaveAttribute('aria-current', 'page')
    expect(categoriesLink).not.toHaveAttribute('aria-current', 'page')
    expect(
      transactionsLink.compareDocumentPosition(categoriesLink) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      within(nav).getByRole('link', { name: 'Dashboard' }),
    ).toBeInTheDocument()
  })

  it('keeps the guest shell brand-only without the Transactions link', async () => {
    installFetchMock((url) => {
      if (url === '/api/auth/me/') return jsonResponse({}, 401)
      return jsonResponse({}, 404)
    })
    renderApp('/login')

    expect(await screen.findByRole('link', { name: 'Mohr' })).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'Transactions' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('navigation', { name: 'Primary' }),
    ).not.toBeInTheDocument()
  })

  it('protects /transactions for guests by redirecting to login', async () => {
    installFetchMock((url) => {
      if (url === '/api/auth/me/') return jsonResponse({}, 401)
      return jsonResponse({}, 404)
    })
    renderApp('/transactions')

    expect(await screen.findByLabelText('Email')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
  })
})

describe('transactions list', () => {
  it('shows activity first and keeps an unfinished entry when the sheet reopens', async () => {
    const mock = installFetchMock(searchAwareHandler(searchableRows()))
    renderApp('/transactions')
    const user = userEvent.setup()
    expect(await screen.findByText('Weekly groceries run')).toBeVisible()
    expect(typeFilterGroup()).toBeVisible()
    expect(screen.getByRole('searchbox', { name: 'Search' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Filters' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('combobox', { name: 'Category' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Create transaction' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'How totals work' }))
      .toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('button', { name: 'Export CSV' })).toHaveAccessibleDescription(/private/)

    const link = screen.getByRole('link', { name: 'Add transaction' })
    const sheet = await openAddTransaction(user)
    expect(within(sheet).getByRole('heading', { name: 'Add transaction' })).toHaveFocus()
    await user.type(within(sheet).getByLabelText('Amount'), '12.5')
    await user.type(within(sheet).getByLabelText('Note'), 'Grocery run')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(link).toHaveFocus()
    const reopened = await openAddTransaction(user)
    expect(within(reopened).getByLabelText('Amount')).toHaveValue('12.5')
    expect(within(reopened).getByLabelText('Note')).toHaveValue('Grocery run')
    await closeAddTransaction(user)
    expect(link).toHaveFocus()
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(0)
    expect(calls(mock, '/api/transactions/')).toHaveLength(1)
  })

  it('renders transactions in server order with friendly labels, exact signed amounts, note, and resolved names', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse(serverOrderedTransactions()),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    expect(
      await screen.findByRole('heading', { name: 'Transactions' }),
    ).toBeInTheDocument()
    const items = await screen.findAllByRole('listitem')
    expect(items).toHaveLength(3)
    expect(items[0]).toHaveTextContent('Monthly paycheck')
    expect(items[1]).toHaveTextContent('Expense')
    expect(items[2]).toHaveTextContent('Dinner')
    expect(
      Array.from(
        document.querySelectorAll('.transactions-title'),
        (node) => node.textContent,
      ),
    ).toEqual(['Monthly paycheck', 'Food', 'Dinner'])

    expect(within(items[0]).getByText('Income')).toBeInTheDocument()
    expect(within(items[0]).getByText('+$2,500.00')).toBeInTheDocument()
    expect(within(items[1]).getByText('-$12.50')).toBeInTheDocument()
    expect(within(items[2]).getByText('Expense')).toBeInTheDocument()
    expect(within(items[2]).getByText('-$45.00')).toBeInTheDocument()
    expect(within(items[1]).queryByText('Groceries')).not.toBeInTheDocument()

    // Direction tones come from the semantic transaction_type field, not from
    // parsing the formatted amount, so the +/− sign and the label stay the
    // accessible key while color only reinforces them.
    const incomeAmount = within(items[0]).getByText('+$2,500.00')
    const expenseAmount = within(items[1]).getByText('-$12.50')
    expect(incomeAmount).toHaveClass('transaction-amount-income')
    expect(incomeAmount).not.toHaveClass('transaction-amount-expense')
    expect(expenseAmount).toHaveClass('transaction-amount-expense')
    expect(expenseAmount).not.toHaveClass('transaction-amount-income')
    expect(within(items[0]).getByText('Income')).toHaveClass(
      'transaction-type-income',
    )
    expect(within(items[2]).getByText('Expense')).toHaveClass(
      'transaction-type-expense',
    )
    expect(items[0].querySelector('.transaction-mark-income')).not.toBeNull()
    expect(items[1].querySelector('.transaction-mark-expense')).not.toBeNull()

    expect(within(items[0]).getByText('Savings')).toBeInTheDocument()
    expect(within(items[0]).getByText('Salary')).toBeInTheDocument()
    expect(within(items[1]).getByText('Everyday Checking')).toBeInTheDocument()
    expect(within(items[1]).getByText('Food')).toBeInTheDocument()
    expect(within(items[2]).getByText('Everyday Checking')).toBeInTheDocument()
    expect(within(items[2]).getByText('Food')).toBeInTheDocument()

    expect(within(items[0]).getByText('Sep 11')).toHaveAttribute(
      'datetime',
      '2026-09-11',
    )
    expect(within(items[1]).getByText('Sep 10')).toHaveAttribute(
      'datetime',
      '2026-09-10',
    )

    expect(screen.queryByText('1')).not.toBeInTheDocument()
    expect(screen.queryByText('2')).not.toBeInTheDocument()
    expect(screen.queryByText('3')).not.toBeInTheDocument()
  })

  it.each(['🧑🏽‍🍳', 'कि'])('shows the full %s category beside a decorative icon', async (initial) => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse([transactionFixture({ category: 2 })]),
        {
          accounts: defaultAccounts(),
          categories: [categoryFixture({ id: 2, name: initial + ' Food' })],
        },
      ),
    )
    renderApp('/transactions')
    const item = await screen.findByRole('listitem')
    expect(within(item).getByText(initial + ' Food')).toBeVisible()
    const mark = item.querySelector('.transaction-mark')
    expect(mark).toHaveAttribute('aria-hidden', 'true')
    expect(mark?.querySelector('svg path')).not.toBeNull()
    expect(mark?.textContent).toBe('')
    expect(within(item).queryByText(initial)).not.toBeInTheDocument()
    expect(item).not.toHaveTextContent('\uFFFD')
  })

  it('renders historical names for transactions linked to archived accounts and categories without exposing their ids', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            transactionFixture({
              id: 7,
              account: 2,
              category: 3,
              transaction_type: 'expense',
              amount: '88.50',
              date: '2026-08-15',
              note: 'Vintage purchase',
            }),
          ]),
        {
          accounts: [
            accountFixture({ id: 1, name: 'Everyday Checking' }),
            accountFixture({
              id: 2,
              name: 'Old Card',
              account_type: 'credit_card',
              is_archived: true,
            }),
          ],
          categories: [
            categoryFixture({ id: 1, name: 'Salary', category_type: 'income' }),
            categoryFixture({ id: 2, name: 'Food', category_type: 'expense' }),
            categoryFixture({
              id: 3,
              name: 'Old Hobby',
              category_type: 'expense',
              is_archived: true,
            }),
          ],
        },
      ),
    )
    renderApp('/transactions')

    const item = (await screen.findAllByRole('listitem'))[0]
    expect(within(item).getByText('Old Card')).toBeInTheDocument()
    expect(within(item).getByText('Old Hobby')).toBeInTheDocument()
    expect(within(item).getByText('-$88.50')).toBeInTheDocument()
    expect(within(item).getByText('Vintage purchase')).toBeInTheDocument()
    expect(screen.queryByText('2')).not.toBeInTheDocument()
    expect(screen.queryByText('3')).not.toBeInTheDocument()
  })

  it('formats exact large and negative-looking amounts as strings end to end', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            transactionFixture({
              id: 5,
              account: 2,
              category: 1,
              transaction_type: 'income',
              amount: '1234567890.12',
              date: '2026-09-12',
              note: 'Bonus',
            }),
            transactionFixture({
              id: 6,
              account: 1,
              category: 2,
              transaction_type: 'expense',
              amount: '9999999999.99',
              date: '2026-09-08',
              note: '',
            }),
          ]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    expect(await screen.findByText('+$1,234,567,890.12')).toBeInTheDocument()
    expect(screen.getByText('-$9,999,999,999.99')).toBeInTheDocument()
    expect(screen.queryByText('$1,234,567,890.12')).not.toBeInTheDocument()
  })

  it('shows an accessible loading status while transactions are pending and keeps filters usable', async () => {
    const pending = deferred<Response>()
    installFetchMock(
      authenticatedTransactionsHandler(() => pending.promise, {
        accounts: defaultAccounts(),
        categories: defaultCategories(),
      }),
    )
    renderApp('/transactions')

    expect(
      await screen.findByText('Loading your transactions…'),
    ).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(
      'Loading your transactions',
    )
    await openFilters()
    expect(screen.getByLabelText('Account')).toBeEnabled()
    expect(screen.getByLabelText('Category')).toBeEnabled()
    for (const button of within(typeFilterGroup()).getAllByRole('button')) {
      expect(button).toBeEnabled()
    }
    expect(screen.getByLabelText('Start date')).toBeEnabled()
    expect(screen.getByLabelText('End date')).toBeEnabled()

    await act(async () => {
      pending.resolve(jsonResponse(serverOrderedTransactions()))
    })
    expect(await screen.findByText('Monthly paycheck')).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('does not claim accounts or categories are missing while the initial load is pending', async () => {
    const pending = deferred<Response>()
    installFetchMock(
      authenticatedTransactionsHandler(() => pending.promise, {
        accounts: [],
        categories: [],
      }),
    )
    renderApp('/transactions')

    expect(
      await screen.findByText('Loading your transactions…'),
    ).toBeInTheDocument()
    await openAddTransaction()
    expect(
      screen.queryByText(
        'Create an active account before adding transactions.',
      ),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText(
        'Create an active category for this type before adding transactions.',
      ),
    ).not.toBeInTheDocument()

    await act(async () => {
      pending.resolve(jsonResponse([]))
    })
    expect(
      await screen.findByText(
        'Create an active account before adding transactions.',
      ),
    ).toBeInTheDocument()
  })

  it('does not claim accounts are missing on a failed load, then retry with usable data keeps the draft', async () => {
    let accountsCalls = 0
    let transactionCalls = 0
    installFetchMock((url: string) => {
      if (url === '/api/auth/me/') {
        return jsonResponse({ id: 1, email: 'student@example.com' })
      }
      if (url === '/api/accounts/') {
        accountsCalls += 1
        if (accountsCalls === 1) return new Response(null, { status: 500 })
        return jsonResponse(defaultAccounts())
      }
      if (url === '/api/categories/') {
        return jsonResponse(defaultCategories())
      }
      if (url.startsWith('/api/transactions/')) {
        transactionCalls += 1
        if (transactionCalls === 1) return new Response(null, { status: 500 })
        return jsonResponse([])
      }
      return jsonResponse({}, 404)
    })
    renderApp('/transactions')

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Something went wrong. Please try again.',
    )
    expect(
      screen.queryByText(
        'Create an active account before adding transactions.',
      ),
    ).not.toBeInTheDocument()

    const user = userEvent.setup()
    await openAddTransaction(user)
    await user.type(screen.getByLabelText('Note'), 'Draft note')
    await closeAddTransaction(user)
    await user.click(screen.getByRole('button', { name: 'Retry' }))

    expect(await screen.findByText(/No transactions yet/)).toBeInTheDocument()
    await openAddTransaction(user)
    expect(screen.getByLabelText('Note')).toHaveValue('Draft note')
    expect(
      screen.queryByText(
        'Create an active account before adding transactions.',
      ),
    ).not.toBeInTheDocument()
  })

  it('shows meaningful empty text before any data', async () => {
    installFetchMock(authenticatedTransactionsHandler(() => jsonResponse([])))
    renderApp('/transactions')

    expect(await screen.findByText(/No transactions yet/)).toBeInTheDocument()
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument()
  })

  it('shows a no-matches empty state after applying a filter', async () => {
    installFetchMock(
      authenticatedTransactionsHandler((url) => {
        if (url === '/api/transactions/?transaction_type=expense') {
          return jsonResponse([])
        }
        return jsonResponse([])
      }),
    )
    renderApp('/transactions')
    expect(await screen.findByText(/No transactions yet/)).toBeInTheDocument()

    const user = userEvent.setup()
    await chooseTypeFilter(user, 'Expense')

    expect(
      await screen.findByText(/No matches for these filters/),
    ).toBeInTheDocument()
    expect(screen.queryByText(/No transactions yet/)).not.toBeInTheDocument()
  })

  it('retries a failed request and clears the stale error', async () => {
    let transactionsCalls = 0
    const mock = installFetchMock(
      authenticatedTransactionsHandler(() => {
        transactionsCalls += 1
        if (transactionsCalls === 1) return new Response(null, { status: 500 })
        return jsonResponse(serverOrderedTransactions())
      }),
    )
    renderApp('/transactions')

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Something went wrong. Please try again.',
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Retry' }))

    expect(await screen.findByText('Monthly paycheck')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(calls(mock, '/api/transactions/')).toHaveLength(2)
  })

  it('refetches account and category metadata after a metadata failure instead of caching the rejection', async () => {
    let accountsCalls = 0
    let categoriesCalls = 0
    const mock = installFetchMock((url) => {
      if (url === '/api/auth/me/') {
        return jsonResponse({ id: 1, email: 'student@example.com' })
      }
      if (url === '/api/accounts/') {
        accountsCalls += 1
        if (accountsCalls === 1) return new Response(null, { status: 500 })
        return jsonResponse(defaultAccounts())
      }
      if (url === '/api/categories/') {
        categoriesCalls += 1
        return jsonResponse(defaultCategories())
      }
      if (url.startsWith('/api/transactions/')) {
        return jsonResponse(serverOrderedTransactions())
      }
      return jsonResponse({}, 404)
    })
    renderApp('/transactions')

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Something went wrong. Please try again.',
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Retry' }))

    expect(await screen.findByText('Monthly paycheck')).toBeInTheDocument()
    expect(accountsCalls).toBe(2)
    expect(categoriesCalls).toBe(2)
    expect(calls(mock, '/api/transactions/')).toHaveLength(2)
  })

  it('issues exactly one request per endpoint under StrictMode', async () => {
    const mock = installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse(serverOrderedTransactions()),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    expect(await screen.findByText('Monthly paycheck')).toBeInTheDocument()
    expect(calls(mock, '/api/transactions/')).toHaveLength(1)
    expect(calls(mock, '/api/accounts/')).toHaveLength(1)
    expect(calls(mock, '/api/categories/')).toHaveLength(1)
  })

  it('late list 401 after navigating away stays on accounts without logout or storage writes', async () => {
    const pending = deferred<Response>()
    const mock = installFetchMock(
      authenticatedTransactionsHandler(() => pending.promise, {
        accounts: defaultAccounts(),
        categories: defaultCategories(),
      }),
    )
    renderApp('/transactions')

    expect(
      await screen.findByText('Loading your transactions…'),
    ).toBeInTheDocument()

    const user = userEvent.setup()
    const nav = await screen.findByRole('navigation', { name: 'Primary' })
    await user.click(within(nav).getByRole('link', { name: 'Accounts' }))

    expect(await screen.findAllByText('Everyday Checking')).not.toHaveLength(0)
    expect(
      screen.getByRole('heading', { name: 'Accounts' }),
    ).toBeInTheDocument()
    expect(window.location.pathname).toBe('/accounts')
    expect(calls(mock, '/api/transactions/')).toHaveLength(1)
    expect(calls(mock, '/api/accounts/')).toHaveLength(2)
    expect(calls(mock, '/api/categories/')).toHaveLength(1)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(0)

    await act(async () => {
      pending.resolve(
        jsonResponse(
          { detail: 'Authentication credentials were not provided.' },
          401,
        ),
      )
    })

    expect(window.location.pathname).toBe('/accounts')
    expect(
      await screen.findByRole('heading', { name: 'Accounts' }),
    ).toBeInTheDocument()
    expect(screen.getAllByText('Everyday Checking').length).toBeGreaterThan(0)
    expect(
      await screen.findByRole('navigation', { name: 'Primary' }),
    ).toBeInTheDocument()
    expect(screen.queryByLabelText('Email')).not.toBeInTheDocument()
    expect(
      mock.mock.calls.some(([input]) =>
        String(input).includes('/api/auth/logout/'),
      ),
    ).toBe(false)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
    expect(calls(mock, '/api/transactions/')).toHaveLength(1)
    expect(calls(mock, '/api/accounts/')).toHaveLength(2)
    expect(calls(mock, '/api/categories/')).toHaveLength(1)
  })

  it('never writes auth values to web storage', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse(serverOrderedTransactions()),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    expect(await screen.findByText('Monthly paycheck')).toBeInTheDocument()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })
})

describe('transaction provenance', () => {
  it('marks a bank-synced row as coming from the bank and labels the bank description', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            plaidTransactionFixture({
              id: 4,
              note: 'Coffee shop',
              provider_name: 'Chase',
            }),
          ]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    const item = (await screen.findAllByRole('listitem'))[0]
    // provider_name is the bank's description of the transaction, not the
    // institution, so it must never be phrased as the source of the data.
    expect(within(item).getByText('From your bank')).toBeInTheDocument()
    expect(within(item).getByText('Bank description: Chase')).toBeInTheDocument()
    expect(within(item).queryByText('From Chase')).not.toBeInTheDocument()
  })

  it('identifies a bank-synced row without inventing a provider when provider_name is empty', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse([plaidTransactionFixture({ id: 4, provider_name: '' })]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    const item = (await screen.findAllByRole('listitem'))[0]
    expect(within(item).getByText('From your bank')).toBeInTheDocument()
    expect(within(item).queryByText(/Bank description/)).not.toBeInTheDocument()
    expect(within(item).queryByText(/Chase|provider/i)).not.toBeInTheDocument()
  })

  it('omits the bank description when the provider name is only whitespace', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse([plaidTransactionFixture({ id: 4, provider_name: '   ' })]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    const item = (await screen.findAllByRole('listitem'))[0]
    // The backend bounds this field by length only, so whitespace is possible
    // and must not produce a hollow label with no value after it.
    expect(within(item).getByText('From your bank')).toBeInTheDocument()
    expect(within(item).queryByText(/Bank description/)).not.toBeInTheDocument()
  })

  it('renders no provenance marker on a manual row', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse(serverOrderedTransactions()),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    await screen.findByText('Monthly paycheck')
    expect(screen.queryByText(/^From /)).not.toBeInTheDocument()
  })

  it('renders a distinct Pending marker on a pending bank-synced row', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse([plaidTransactionFixture({ id: 4, is_pending: true })]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    const item = (await screen.findAllByRole('listitem'))[0]
    expect(within(item).getByText('Pending')).toBeInTheDocument()
  })

  it('renders a distinct initial-import note worded differently from Pending', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            plaidTransactionFixture({
              id: 4,
              is_pending_initial_import: true,
            }),
          ]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    const item = (await screen.findAllByRole('listitem'))[0]
    expect(
      within(item).getByText('History still importing'),
    ).toBeInTheDocument()
    expect(within(item).queryByText('Pending')).not.toBeInTheDocument()
  })

  it('renders both pending markers when a bank-synced row is pending and still importing', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            plaidTransactionFixture({
              id: 4,
              is_pending: true,
              is_pending_initial_import: true,
            }),
          ]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    const item = (await screen.findAllByRole('listitem'))[0]
    expect(within(item).getByText('Pending')).toBeInTheDocument()
    expect(
      within(item).getByText('History still importing'),
    ).toBeInTheDocument()
  })

  it('renders no Delete control on a bank-synced row and keeps it on a manual row', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            plaidTransactionFixture({ id: 4 }),
            transactionFixture({
              id: 5,
              account: 1,
              category: 2,
              amount: '9.99',
              date: '2026-09-09',
              note: 'Manual entry',
            }),
          ]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    await screen.findByText('Manual entry')
    const items = screen.getAllByRole('listitem')
    expect(
      within(items[0]).queryByRole('button', {
        name: /^Delete transaction /,
      }),
    ).not.toBeInTheDocument()
    const manualDelete = within(items[1]).getByRole('button', {
      name: /^Delete transaction /,
    })
    expect(manualDelete).toHaveAttribute('id', 'transaction-delete-5')
    expect(manualDelete).toHaveAccessibleName(
      'Delete transaction Food, -$9.99, 2026-09-09, Everyday Checking',
    )
  })

  it('keeps the Edit control and its accessible name on a bank-synced row', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse([plaidTransactionFixture({ id: 4 })]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    const item = (await screen.findAllByRole('listitem'))[0]
    const edit = within(item).getByRole('button', {
      name: /^Edit transaction /,
    })
    expect(edit).toHaveAttribute('id', 'transaction-edit-4')
    expect(edit).toHaveAttribute(
      'aria-label',
      'Edit transaction Salary, -$12.50, 2026-09-10, Everyday Checking',
    )
    expect(edit).toBeEnabled()
  })

  it('keeps the retention note out of view when every row is manual', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse(serverOrderedTransactions()),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    await screen.findByText('Monthly paycheck')
    expect(screen.queryByText(/kept for the audit trail/)).not.toBeInTheDocument()
  })

  it('states once that bank-synced transactions are kept for the audit trail and cannot be deleted', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            plaidTransactionFixture({ id: 4 }),
            transactionFixture({
              id: 5,
              account: 1,
              category: 2,
              amount: '9.99',
              date: '2026-09-09',
              note: 'Manual entry',
            }),
          ]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    await screen.findByText('Manual entry')
    expect(screen.getAllByText(/kept for the audit trail/)).toHaveLength(1)
    expect(
      screen.getByText(
        'Bank-synced transactions are kept for the audit trail and cannot be deleted.',
      ),
    ).toBeInTheDocument()
  })
})

describe('transactions filters', () => {
  it.each([
    ['account', 'Account', '2', 'account=2'],
    ['category', 'Category', '3', 'category=3'],
    [
      'transaction type',
      'Transaction type',
      'expense',
      'transaction_type=expense',
    ],
    ['start date', 'Start date', '2026-09-01', 'start_date=2026-09-01'],
    ['end date', 'End date', '2026-09-30', 'end_date=2026-09-30'],
  ])(
    'sends the %s filter alone as its own query parameter',
    async (_label, fieldLabel, value, query) => {
      const mock = installFetchMock(
        authenticatedTransactionsHandler(
          () => jsonResponse(serverOrderedTransactions()),
          { accounts: defaultAccounts(), categories: defaultCategories() },
        ),
      )
      renderApp('/transactions')
      await screen.findByText('Monthly paycheck')

      if (fieldLabel !== 'Transaction type') await openFilters()
      if (query.startsWith('start_date') || query.startsWith('end_date')) {
        fireEvent.change(screen.getByLabelText(fieldLabel), {
          target: { value },
        })
      } else if (fieldLabel === 'Transaction type') {
        const user = userEvent.setup()
        await chooseTypeFilter(user, value === 'income' ? 'Income' : 'Expense')
      } else {
        const user = userEvent.setup()
        await user.selectOptions(screen.getByLabelText(fieldLabel), value)
      }

      await waitFor(() =>
        expect(calls(mock, `/api/transactions/?${query}`)).toHaveLength(1),
      )
    },
  )

  it('filters by type through the segmented control, requesting only that type', async () => {
    const mock = installFetchMock(
      authenticatedTransactionsHandler(
        (url) => {
          if (url === '/api/transactions/?transaction_type=expense') {
            return jsonResponse([
              transactionFixture({
                id: 2,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '45.00',
                date: '2026-09-09',
                note: 'Dinner',
              }),
            ])
          }
          return jsonResponse(serverOrderedTransactions())
        },
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const all = typeFilterButton('All')
    const income = typeFilterButton('Income')
    const expense = typeFilterButton('Expense')
    expect(all).toHaveAttribute('aria-pressed', 'true')
    expect(income).toHaveAttribute('aria-pressed', 'false')
    expect(expense).toHaveAttribute('aria-pressed', 'false')

    const user = userEvent.setup()
    await user.click(expense)

    expect(expense).toHaveAttribute('aria-pressed', 'true')
    expect(all).toHaveAttribute('aria-pressed', 'false')
    await waitFor(() =>
      expect(
        calls(mock, '/api/transactions/?transaction_type=expense'),
      ).toHaveLength(1),
    )
    expect(await screen.findByText('Dinner')).toBeInTheDocument()
    expect(screen.queryByText('Monthly paycheck')).not.toBeInTheDocument()
  })

  it('drives the type filter with ArrowRight, End, and Home and the mapped requests', async () => {
    const mock = installFetchMock(
      authenticatedTransactionsHandler(
        (url) => {
          if (url === '/api/transactions/?transaction_type=income') {
            return jsonResponse([
              transactionFixture({
                id: 3,
                account: 2,
                category: 1,
                transaction_type: 'income',
                amount: '2500.00',
                date: '2026-09-11',
                note: 'Monthly paycheck',
              }),
            ])
          }
          if (url === '/api/transactions/?transaction_type=expense') {
            return jsonResponse([
              transactionFixture({
                id: 2,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '45.00',
                date: '2026-09-09',
                note: 'Dinner',
              }),
            ])
          }
          return jsonResponse(serverOrderedTransactions())
        },
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const all = typeFilterButton('All')
    const income = typeFilterButton('Income')
    const expense = typeFilterButton('Expense')
    all.focus()
    const user = userEvent.setup()

    await user.keyboard('{ArrowRight}')
    expect(income).toHaveFocus()
    expect(income).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() =>
      expect(
        calls(mock, '/api/transactions/?transaction_type=income'),
      ).toHaveLength(1),
    )

    await user.keyboard('{End}')
    expect(expense).toHaveFocus()
    expect(expense).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() =>
      expect(
        calls(mock, '/api/transactions/?transaction_type=expense'),
      ).toHaveLength(1),
    )

    await user.keyboard('{Home}')
    expect(all).toHaveFocus()
    expect(all).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/')).toHaveLength(2),
    )
    expect(
      mock.mock.calls.some(
        ([input]) => String(input) === '/api/transactions/?transaction_type=',
      ),
    ).toBe(false)
  })

  it('Clear all filters resets the segmented type filter to All and requests the unfiltered path', async () => {
    const mock = installFetchMock(
      authenticatedTransactionsHandler(
        (url) => {
          if (url === '/api/transactions/?transaction_type=expense') {
            return jsonResponse([])
          }
          return jsonResponse(serverOrderedTransactions())
        },
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await chooseTypeFilter(user, 'Expense')
    await waitFor(() =>
      expect(
        calls(mock, '/api/transactions/?transaction_type=expense'),
      ).toHaveLength(1),
    )
    expect(typeFilterButton('Expense')).toHaveAttribute('aria-pressed', 'true')

    const unfilteredBefore = calls(mock, '/api/transactions/').length
    await user.click(screen.getByRole('button', { name: 'Clear all filters' }))

    await waitFor(() =>
      expect(calls(mock, '/api/transactions/')).toHaveLength(unfilteredBefore + 1),
    )
    expect(typeFilterButton('All')).toHaveAttribute('aria-pressed', 'true')
    expect(typeFilterButton('Expense')).toHaveAttribute('aria-pressed', 'false')
  })

  it('combines all filters in the backend deterministic order and never refetches account or category lists', async () => {
    const mock = installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse(serverOrderedTransactions()),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openFilters(user)
    await user.selectOptions(screen.getByLabelText('Account'), '2')
    await user.selectOptions(screen.getByLabelText('Category'), '3')
    await chooseTypeFilter(user, 'Income')
    fireEvent.change(screen.getByLabelText('Start date'), {
      target: { value: '2026-09-01' },
    })
    fireEvent.change(screen.getByLabelText('End date'), {
      target: { value: '2026-09-30' },
    })

    await waitFor(() =>
      expect(
        calls(
          mock,
          '/api/transactions/?account=2&category=3&transaction_type=income&start_date=2026-09-01&end_date=2026-09-30',
        ),
      ).toHaveLength(1),
    )
    expect(calls(mock, '/api/accounts/')).toHaveLength(1)
    expect(calls(mock, '/api/categories/')).toHaveLength(1)
  })

  it('clearing a filter removes its parameter from the next request', async () => {
    const mock = installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse(serverOrderedTransactions()),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openFilters(user)
    const accountSelect = screen.getByLabelText('Account')
    await user.selectOptions(accountSelect, '2')
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/?account=2')).toHaveLength(1),
    )

    await user.selectOptions(accountSelect, '')
    await waitFor(() => expect(calls(mock, '/api/transactions/')).toHaveLength(2))
    expect(calls(mock, '/api/transactions/?account=2')).toHaveLength(1)
  })

  it('rejects a reversed date range before any request with an accessible error tied to the end date', async () => {
    const mock = installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse(serverOrderedTransactions()),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')
    expect(transactionRequests(mock)).toBe(1)

    await openFilters()
    const startInput = screen.getByLabelText('Start date')
    const endInput = screen.getByLabelText('End date')
    fireEvent.change(startInput, { target: { value: '2026-09-30' } })
    await waitFor(() =>
      expect(
        calls(mock, '/api/transactions/?start_date=2026-09-30'),
      ).toHaveLength(1),
    )

    fireEvent.change(endInput, { target: { value: '2026-09-01' } })
    expect(endInput).toHaveAttribute('aria-invalid', 'true')
    expect(endInput).toHaveAttribute(
      'aria-describedby',
      'transactions-end-date-error',
    )
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Start date must not be after end date.',
    )
    expect(transactionRequests(mock)).toBe(2)

    const user = userEvent.setup()
    await chooseTypeFilter(user, 'Expense')
    expect(transactionRequests(mock)).toBe(2)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Start date must not be after end date.',
    )

    fireEvent.change(endInput, { target: { value: '2026-09-30' } })
    await waitFor(() =>
      expect(
        calls(
          mock,
          '/api/transactions/?transaction_type=expense&start_date=2026-09-30&end_date=2026-09-30',
        ),
      ).toHaveLength(1),
    )
    expect(transactionRequests(mock)).toBe(3)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(endInput).toHaveAttribute('aria-invalid', 'false')
  })

  it('never sends a non-strict date value', async () => {
    const mock = installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse(serverOrderedTransactions()),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    await openFilters()
    fireEvent.change(screen.getByLabelText('Start date'), {
      target: { value: '2026-13-01' },
    })
    fireEvent.change(screen.getByLabelText('End date'), {
      target: { value: '09/01/2026' },
    })

    expect(transactionRequests(mock)).toBe(1)
    expect(calls(mock, '/api/transactions/')).toHaveLength(1)
    expect(
      mock.mock.calls.some(([input]) =>
        String(input).startsWith('/api/transactions/?'),
      ),
    ).toBe(false)
  })

  it('keeps entered filter values and results context on error and recovers on retry', async () => {
    let filteredCalls = 0
    const mock = installFetchMock(
      authenticatedTransactionsHandler((url) => {
        if (url === '/api/transactions/?transaction_type=income') {
          filteredCalls += 1
          if (filteredCalls === 1) {
            return jsonResponse({ detail: 'Server exploded.' }, 500)
          }
          return jsonResponse([
            transactionFixture({
              id: 8,
              account: 2,
              category: 1,
              transaction_type: 'income',
              amount: '2500.00',
              date: '2026-09-11',
              note: 'Paycheck',
            }),
          ])
        }
        return jsonResponse(serverOrderedTransactions())
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await chooseTypeFilter(user, 'Income')

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Server exploded.',
    )
    expect(typeFilterButton('Income')).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('button', { name: 'Retry' }))

    expect(await screen.findByText('Paycheck')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(calls(mock, '/api/transactions/?transaction_type=income')).toHaveLength(
      2,
    )
  })

  it('lets the newest request own the rendered result over a stale response', async () => {
    const unfiltered = deferred<Response>()
    const filtered = deferred<Response>()
    installFetchMock(
      authenticatedTransactionsHandler(
        (url) => {
          if (url === '/api/transactions/?transaction_type=expense') {
            return filtered.promise
          }
          return unfiltered.promise
        },
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')
    await screen.findByText('Loading your transactions…')

    const user = userEvent.setup()
    await chooseTypeFilter(user, 'Expense')

    await act(async () => {
      filtered.resolve(
        jsonResponse([
          transactionFixture({ id: 9, note: 'Filtered result' }),
        ]),
      )
    })
    expect(await screen.findByText('Filtered result')).toBeInTheDocument()

    await act(async () => {
      unfiltered.resolve(
        jsonResponse([
          transactionFixture({ id: 1, note: 'Stale result' }),
        ]),
      )
    })
    expect(screen.queryByText('Stale result')).not.toBeInTheDocument()
    expect(screen.getByText('Filtered result')).toBeInTheDocument()
  })

  it('reuses the single metadata fetch across a filter change while the initial transaction request is still pending', async () => {
    const unfiltered = deferred<Response>()
    const mock = installFetchMock(
      authenticatedTransactionsHandler(
        (url) => {
          if (url === '/api/transactions/?transaction_type=expense') {
            return jsonResponse([
              transactionFixture({ id: 9, note: 'Filtered result' }),
            ])
          }
          return unfiltered.promise
        },
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    expect(
      await screen.findByText('Loading your transactions…'),
    ).toBeInTheDocument()
    await waitFor(() => {
      expect(calls(mock, '/api/accounts/')).toHaveLength(1)
      expect(calls(mock, '/api/categories/')).toHaveLength(1)
    })

    const user = userEvent.setup()
    await chooseTypeFilter(user, 'Expense')
    await waitFor(() =>
      expect(
        calls(mock, '/api/transactions/?transaction_type=expense'),
      ).toHaveLength(1),
    )
    expect(calls(mock, '/api/accounts/')).toHaveLength(1)
    expect(calls(mock, '/api/categories/')).toHaveLength(1)

    await act(async () => {
      unfiltered.resolve(
        jsonResponse([transactionFixture({ note: 'Stale result' })]),
      )
    })
    expect(await screen.findByText('Filtered result')).toBeInTheDocument()
    expect(screen.queryByText('Stale result')).not.toBeInTheDocument()
    expect(calls(mock, '/api/accounts/')).toHaveLength(1)
    expect(calls(mock, '/api/categories/')).toHaveLength(1)
  })
})

describe('compact transaction controls', () => {
  function compactLedger() {
    const listeners = new Set<() => void>()
    let compact = true
    vi.stubGlobal('matchMedia', (query: string) => {
      const ledger = query === '(max-width: 64rem)'
      return {
        get matches() { return ledger && compact },
        addEventListener: (_: string, fn: () => void) => { if (ledger) listeners.add(fn) },
        removeEventListener: (_: string, fn: () => void) => { listeners.delete(fn) },
      }
    })
    const mock = installFetchMock(searchAwareHandler(searchableRows()))
    renderApp('/transactions')
    return {
      mock,
      showDesktop: () => act(() => {
        compact = false
        listeners.forEach((listener) => listener())
      }),
    }
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('keeps search, reset and the selected filter count available with the controls closed', async () => {
    const { mock } = compactLedger()
    const user = userEvent.setup()
    await screen.findByText('Weekly groceries run')
    const search = screen.getByRole('searchbox', { name: 'Search' })
    const toggle = screen.getByRole('button', { name: 'Filters' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('combobox', { name: 'Account' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'New transaction account' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Export CSV' })).toHaveAccessibleDescription(/private/)
    await user.click(toggle)
    const account = screen.getByRole('combobox', { name: 'Account' })
    expect(search.compareDocumentPosition(account) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await user.selectOptions(account, '1')
    await user.selectOptions(screen.getByLabelText('Category'), '2')
    await user.click(toggle)
    expect(toggle).toHaveAccessibleName('Filters, 2 active')
    expect(account).not.toBeVisible()
    await user.type(search, 'grocer{Enter}')
    expect(await screen.findByText('1 transaction shown')).toBeVisible()
    expect(toggle).toHaveAccessibleName('Filters, 2 active')
    await user.click(screen.getByRole('button', { name: 'Clear all filters' }))
    expect(search).toHaveFocus()
    expect(search).toHaveValue('')
    expect(toggle).toHaveAccessibleName('Filters')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(await screen.findByText('4 transactions shown')).toBeVisible()
    expect(calls(mock, '/api/transactions/')).toHaveLength(2)
  })

  it('keeps the active transaction type when its controls move out of the compact filters', async () => {
    const { mock, showDesktop } = compactLedger()
    const user = userEvent.setup()
    await screen.findByText('Weekly groceries run')
    expect(screen.queryByRole('group', { name: 'Transaction type' })).toBeNull()
    await openFilters(user)
    await chooseTypeFilter(user, 'Income')
    expect(await screen.findByText('1 transaction shown')).toBeVisible()
    const toggle = screen.getByRole('button', { name: 'Filters, 1 active' })
    await user.click(toggle)
    expect(screen.queryByRole('group', { name: 'Transaction type' })).toBeNull()
    await showDesktop()
    expect(typeFilterButton('Income')).toHaveAttribute('aria-pressed', 'true')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByText('shared token income')).toBeVisible()
    expect(screen.queryByText('Weekly groceries run')).toBeNull()
    expect(calls(mock, '/api/transactions/?transaction_type=income')).toHaveLength(1)
    expect(transactionRequests(mock)).toBe(2)
  })

  it('keeps invalid dates visible and locks search, filters and reset while editing', async () => {
    compactLedger()
    const user = userEvent.setup()
    await screen.findByText('Weekly groceries run')
    const filters = screen.getByRole('button', { name: 'Filters' })
    await user.click(filters)
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-09-10' } })
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-09-01' } })
    await user.click(filters)
    expect(filters).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Start date must not be after end date.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Clear all filters' }))
    await user.click(filters)
    await user.type(screen.getByLabelText('Search'), 'grocer')
    await openEditorFor(user)
    expect(filters).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Clear all filters' })).toBeDisabled()
    expect(screen.getByLabelText('Search')).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(filters).toBeEnabled()
    expect(screen.getByLabelText('Search')).toHaveValue('grocer')
  })

  it('keeps filters and help collapsed when widening the viewport and shows the type selector', async () => {
    const { showDesktop } = compactLedger()
    const user = userEvent.setup()
    await screen.findByText('Weekly groceries run')
    const info = screen.getByRole('button', { name: 'How totals work' })
    const explanation = screen.getByText(/Plans stay out of totals/)
    expect(explanation).not.toBeVisible()
    await user.click(info)
    expect(info).toHaveAttribute('aria-expanded', 'true')
    expect(explanation).toBeVisible()
    await user.click(info)
    await showDesktop()
    expect(typeFilterGroup()).toBeVisible()
    expect(screen.queryByRole('combobox', { name: 'Account' })).toBeNull()
    expect(explanation).not.toBeVisible()
    await openFilters(user)
    await user.click(screen.getByRole('button', { name: 'How totals work' }))
    expect(explanation).toBeVisible()
  })
})

describe('transactions search', () => {
  it('keeps an unsaved search draft out of requests and the rendered result', async () => {
    const mock = installFetchMock(searchAwareHandler(searchableRows()))
    renderApp('/transactions')
    await screen.findByText('Weekly groceries run')
    const before = transactionRequests(mock)

    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Search'), 'coffee')

    expect(transactionRequests(mock)).toBe(before)
    expect(screen.getByText('Weekly groceries run')).toBeInTheDocument()
    expect(screen.getByText('Unrelated coffee payment')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Clear all filters' }),
    ).toBeInTheDocument()
  })

  it('applies a trimmed search on Enter and hides non-matching rows', async () => {
    const mock = installFetchMock(searchAwareHandler(searchableRows()))
    renderApp('/transactions')
    await screen.findByText('Weekly groceries run')

    const user = userEvent.setup()
    const input = screen.getByLabelText('Search')
    await user.type(input, '  grocer  ')
    await user.keyboard('{Enter}')

    await waitFor(() =>
      expect(calls(mock, '/api/transactions/?search=grocer')).toHaveLength(1),
    )
    expect(await screen.findByText('Weekly groceries run')).toBeInTheDocument()
    expect(screen.queryByText('Unrelated coffee payment')).not.toBeInTheDocument()
    expect(screen.queryByText('Corner Coffee Roasters')).not.toBeInTheDocument()
  })

  it('combines a submitted search with applied filters and uses the last applied search for live filter changes', async () => {
    const mock = installFetchMock(searchAwareHandler(searchableRows()))
    renderApp('/transactions')
    await screen.findByText('Weekly groceries run')

    const user = userEvent.setup()
    await openFilters(user)
    await user.selectOptions(screen.getByLabelText('Account'), '1')
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/?account=1')).toHaveLength(1),
    )

    await user.type(screen.getByLabelText('Search'), 'coffee')
    await user.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() =>
      expect(
        calls(mock, '/api/transactions/?account=1&search=coffee'),
      ).toHaveLength(1),
    )
    expect(await screen.findByText('Unrelated coffee payment')).toBeInTheDocument()
    expect(screen.queryByText('Weekly groceries run')).not.toBeInTheDocument()

    // A newer, unsaved draft must not leak into a live filter change; the
    // request keeps the last applied search.
    await user.clear(screen.getByLabelText('Search'))
    await user.type(screen.getByLabelText('Search'), 'grocer')
    await user.selectOptions(screen.getByLabelText('Category'), '2')
    await waitFor(() =>
      expect(
        calls(mock, '/api/transactions/?account=1&category=2&search=coffee'),
      ).toHaveLength(1),
    )
    expect(screen.queryByText('Weekly groceries run')).not.toBeInTheDocument()
  })

  it('keeps the search draft until the displayed date range and account can be applied together', async () => {
    const mock = installFetchMock(searchAwareHandler(searchableRows()))
    renderApp('/transactions')
    await screen.findByText('Weekly groceries run')
    const user = userEvent.setup()
    const search = screen.getByLabelText('Search')
    const submit = screen.getByRole('button', { name: 'Search' })
    await openFilters(user)
    const end = screen.getByLabelText('End date')
    fireEvent.change(screen.getByLabelText('Start date'), {
      target: { value: '2026-09-09' },
    })
    await waitFor(() => expect(screen.queryByText(/Corner Coffee Roasters/)).toBeNull())
    fireEvent.change(end, { target: { value: '2026-09-08' } })
    await user.selectOptions(screen.getByLabelText('Account'), '2')
    await user.type(search, 'shared')
    const before = transactionRequests(mock)
    fireEvent.submit(search.closest('form')!)
    expect(transactionRequests(mock)).toBe(before)
    expect(submit).toBeDisabled()
    expect(screen.getByText('Weekly groceries run')).toBeVisible()

    fireEvent.change(end, { target: { value: '2026-09-30' } })
    await waitFor(() => expect(screen.queryByText('Weekly groceries run')).toBeNull())
    expect(search).toHaveValue('shared')
    expect(submit).toBeEnabled()
    await user.click(submit)
    const expected =
      '/api/transactions/?account=2&start_date=2026-09-09&end_date=2026-09-30&search=shared'
    expect(calls(mock, expected)).toHaveLength(1)
    expect(screen.getByText('shared token income')).toBeVisible()
  })

  it('clears only the applied search on a blank submit while preserving other filters', async () => {
    const mock = installFetchMock(searchAwareHandler(searchableRows()))
    renderApp('/transactions')
    await screen.findByText('Weekly groceries run')

    const user = userEvent.setup()
    await openFilters(user)
    await user.selectOptions(screen.getByLabelText('Account'), '1')
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/?account=1')).toHaveLength(1),
    )
    await user.type(screen.getByLabelText('Search'), 'coffee')
    await user.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() =>
      expect(
        calls(mock, '/api/transactions/?account=1&search=coffee'),
      ).toHaveLength(1),
    )

    await user.clear(screen.getByLabelText('Search'))
    await user.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/?account=1')).toHaveLength(2),
    )
    expect(await screen.findByText('Weekly groceries run')).toBeInTheDocument()
    expect(screen.getByLabelText('Account')).toHaveValue('1')
    expect(screen.queryByText('Unrelated coffee payment')).toBeInTheDocument()
  })

  it('Clear all filters resets the search draft, applied search, and other filters', async () => {
    const mock = installFetchMock(searchAwareHandler(searchableRows()))
    renderApp('/transactions')
    await screen.findByText('Weekly groceries run')

    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Search'), 'coffee')
    await user.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/?search=coffee')).toHaveLength(1),
    )

    const unfilteredBefore = calls(mock, '/api/transactions/').length
    await user.click(screen.getByRole('button', { name: 'Clear all filters' }))

    await waitFor(() =>
      expect(calls(mock, '/api/transactions/')).toHaveLength(
        unfilteredBefore + 1,
      ),
    )
    expect(screen.getByLabelText('Search')).toHaveValue('')
    expect(
      screen.queryByRole('button', { name: 'Clear all filters' }),
    ).not.toBeInTheDocument()
    expect(await screen.findByText('Weekly groceries run')).toBeInTheDocument()
  })

  it('rejects an over-length search at the field with no request', async () => {
    const mock = installFetchMock(searchAwareHandler(searchableRows()))
    renderApp('/transactions')
    await screen.findByText('Weekly groceries run')
    const before = transactionRequests(mock)

    fireEvent.change(screen.getByLabelText('Search'), {
      target: { value: 'a'.repeat(201) },
    })
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))

    const input = screen.getByLabelText('Search')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAttribute(
      'aria-describedby',
      'transactions-search-error',
    )
    expect(screen.getByRole('alert')).toHaveTextContent('200 characters')
    expect(transactionRequests(mock)).toBe(before)
  })

  it('rejects a malformed search character at the field with no request', async () => {
    const mock = installFetchMock(searchAwareHandler(searchableRows()))
    renderApp('/transactions')
    await screen.findByText('Weekly groceries run')
    const before = transactionRequests(mock)

    fireEvent.change(screen.getByLabelText('Search'), {
      target: { value: 'bad\u0000value' },
    })
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))

    expect(screen.getByLabelText('Search')).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    expect(screen.getByRole('alert')).toHaveTextContent('cannot be used')
    expect(transactionRequests(mock)).toBe(before)
  })

  it('shows the no-matches empty state with no month groups when search matches nothing', async () => {
    installFetchMock(searchAwareHandler(searchableRows()))
    renderApp('/transactions')
    await screen.findByText('Weekly groceries run')

    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Search'), 'nothing-matches-this')
    await user.click(screen.getByRole('button', { name: 'Search' }))

    expect(
      await screen.findByText(/No matches for these filters/),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { name: 'September 2026' }),
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument()
  })

  it('lets the newest submitted search own the rendered result over a stale response', async () => {
    const first = deferred<Response>()
    const second = deferred<Response>()
    installFetchMock(
      authenticatedTransactionsHandler(
        (url) => {
          if (url === '/api/transactions/?search=coffee') return first.promise
          if (url === '/api/transactions/?search=grocer') return second.promise
          return jsonResponse(searchableRows())
        },
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')
    await screen.findByText('Weekly groceries run')

    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Search'), 'coffee')
    await user.keyboard('{Enter}')
    await user.clear(screen.getByLabelText('Search'))
    await user.type(screen.getByLabelText('Search'), 'grocer')
    await user.keyboard('{Enter}')

    await act(async () => {
      second.resolve(jsonResponse([searchableRows()[0]]))
    })
    expect(await screen.findByText('Weekly groceries run')).toBeInTheDocument()

    await act(async () => {
      first.resolve(jsonResponse([searchableRows()[1]]))
    })
    expect(screen.getByText('Weekly groceries run')).toBeInTheDocument()
    expect(screen.queryByText('Unrelated coffee payment')).not.toBeInTheDocument()
  })

  it('keeps the applied search on retry after a safe error', async () => {
    let searchCalls = 0
    const mock = installFetchMock(
      authenticatedTransactionsHandler(
        (url) => {
          if (url === '/api/transactions/?search=grocer') {
            searchCalls += 1
            if (searchCalls === 1) {
              return jsonResponse({ detail: 'Server exploded.' }, 500)
            }
            return jsonResponse([searchableRows()[0]])
          }
          return jsonResponse(searchableRows())
        },
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')
    await screen.findByText('Weekly groceries run')

    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Search'), 'grocer')
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Server exploded.',
    )
    expect(screen.getByLabelText('Search')).toHaveValue('grocer')

    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Weekly groceries run')).toBeInTheDocument()
    expect(
      calls(mock, '/api/transactions/?search=grocer'),
    ).toHaveLength(2)
  })

  it('clears only in-memory session and returns to login on search 401', async () => {
    const mock = installFetchMock(
      authenticatedTransactionsHandler((url) => {
        if (url === '/api/transactions/?search=grocer') {
          return jsonResponse(
            { detail: 'Authentication credentials were not provided.' },
            401,
          )
        }
        return jsonResponse(searchableRows())
      }, { accounts: defaultAccounts(), categories: defaultCategories() }),
    )
    renderApp('/transactions')
    await screen.findByText('Weekly groceries run')

    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Search'), 'grocer')
    await user.keyboard('{Enter}')

    expect(await screen.findByLabelText('Email')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(calls(mock, '/api/transactions/?search=grocer')).toHaveLength(1)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('refetches the applied search after an edit that removes the note match and focuses the heading', async () => {
    const rows = searchableRows()
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (url, init) => {
          if ((init?.method ?? 'GET') === 'PATCH') {
            const id = Number(url.split('/')[3])
            const body = JSON.parse(String(init?.body)) as Record<string, unknown>
            const index = rows.findIndex((row) => row.id === id)
            rows[index] = { ...rows[index], ...body }
            return jsonResponse(rows[index])
          }
          return jsonResponse(filterTransactionsByUrl(rows, url))
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Weekly groceries run')

    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Search'), 'grocer')
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/?search=grocer')).toHaveLength(1),
    )
    expect(await screen.findByText('Weekly groceries run')).toBeInTheDocument()

    await openEditorFor(user, 0)
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'misc')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    // Wait for the refetch to paint the discriminating empty result before
    // reading notice or focus; a dispatched GET is not a settled render.
    expect(
      await screen.findByText(/No matches for these filters/),
    ).toBeInTheDocument()
    expect(screen.queryByText('Weekly groceries run')).not.toBeInTheDocument()
    expect(screen.getByText('Transaction updated.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Transactions' })).toHaveFocus()
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1)
    expect(calls(mock, '/api/transactions/?search=grocer')).toHaveLength(2)
  })

  it('keeps a row whose provider description still matches the search after an edit', async () => {
    const rows = searchableRows()
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (url, init) => {
          if ((init?.method ?? 'GET') === 'PATCH') {
            const id = Number(url.split('/')[3])
            const body = JSON.parse(String(init?.body)) as Record<string, unknown>
            const index = rows.findIndex((row) => row.id === id)
            rows[index] = { ...rows[index], ...body }
            return jsonResponse(rows[index])
          }
          return jsonResponse(filterTransactionsByUrl(rows, url))
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Weekly groceries run')

    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Search'), 'roasters')
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/?search=roasters')).toHaveLength(1),
    )
    const bankTitle = await screen.findByText('Corner Coffee Roasters')
    expect(bankTitle).toHaveClass('transactions-title')
    expect(screen.getByText('Bank description')).toHaveClass('transactions-visually-hidden')
    expect(screen.getAllByText(/Corner Coffee Roasters/)).toHaveLength(1)

    await openEditorFor(user, 0)
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'updated note')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    // The server refetch must paint the updated note before the notice and the
    // retained provider description are read; dispatch alone does not settle.
    expect(await screen.findByText('updated note')).toBeInTheDocument()
    expect(screen.getByText('Transaction updated.')).toBeInTheDocument()
    expect(
      screen.getByText('Bank description: Corner Coffee Roasters'),
    ).toBeInTheDocument()
    expect(calls(mock, '/api/transactions/3/', 'PATCH')).toHaveLength(1)
    expect(calls(mock, '/api/transactions/?search=roasters')).toHaveLength(2)
  })

  it('locks search while an editor or delete confirmation is open and blocks programmatic submit', async () => {
    const mock = installFetchMock(searchAwareHandler(searchableRows()))
    renderApp('/transactions')
    await screen.findByText('Weekly groceries run')

    const user = userEvent.setup()
    // An unsaved, nonempty draft differs from the omitted applied search, so a
    // dropped lock guard cannot hide behind the equality early-return.
    await user.type(screen.getByLabelText('Search'), 'grocer')
    await openEditorFor(user, 0)
    expect(screen.getByLabelText('Search')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled()
    const searchForm = screen
      .getByLabelText('Search')
      .closest('form') as HTMLFormElement
    const before = transactionRequests(mock)
    await act(async () => {
      fireEvent.submit(searchForm)
    })
    expect(transactionRequests(mock)).toBe(before)

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await screen.findByText('Weekly groceries run')
    await openDeleteFor(user, 0)
    expect(screen.getByLabelText('Search')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled()
    await act(async () => {
      fireEvent.submit(searchForm)
    })
    expect(transactionRequests(mock)).toBe(before)
  })

  it('never writes a search query to local or session storage', async () => {
    installFetchMock(searchAwareHandler(searchableRows()))
    renderApp('/transactions')
    await screen.findByText('Weekly groceries run')

    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Search'), 'grocer')
    await user.keyboard('{Enter}')
    await waitFor(() =>
      screen.getByText('Weekly groceries run'),
    )

    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })
})

describe('transactions session expiry', () => {
  it('clears in-memory auth and redirects to login on 401 without logout or storage', async () => {
    const mock = installFetchMock(
      authenticatedTransactionsHandler(() =>
        jsonResponse(
          { detail: 'Authentication credentials were not provided.' },
          401,
        ),
      ),
    )
    renderApp('/transactions')

    expect(await screen.findByLabelText('Email')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(calls(mock, '/api/auth/me/')).toHaveLength(1)
    expect(calls(mock, '/api/transactions/')).toHaveLength(1)
    expect(calls(mock, '/api/accounts/')).toHaveLength(1)
    expect(calls(mock, '/api/categories/')).toHaveLength(1)
    expect(
      mock.mock.calls.some(([input]) =>
        String(input).includes('/api/auth/logout/'),
      ),
    ).toBe(false)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })
})

function authenticatedCreateHandler(
  options: {
    accounts?: unknown[]
    categories?: unknown[]
    transactions?: (url: string, init?: RequestInit) => Response | Promise<Response>
  } = {},
) {
  return (url: string, init?: RequestInit) => {
    if (url === '/api/auth/me/') {
      return jsonResponse({ id: 1, email: 'student@example.com' })
    }
    if (url === '/api/auth/csrf/') {
      setCsrfCookie()
      return jsonResponse({ detail: 'CSRF cookie set.' })
    }
    if (url === '/api/accounts/') {
      return jsonResponse(options.accounts ?? defaultAccounts())
    }
    if (url === '/api/categories/') {
      return jsonResponse(options.categories ?? defaultCategories())
    }
    if (url.startsWith('/api/transactions/')) {
      if (options.transactions !== undefined) {
        return options.transactions(url, init)
      }
      return jsonResponse([])
    }
    return jsonResponse({}, 404)
  }
}

function localToday(): string {
  const now = new Date()
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

async function fillValidCreateForm(
  user: ReturnType<typeof userEvent.setup>,
  overrides: {
    account?: string
    category?: string
    type?: string
    amount?: string
    date?: string
    note?: string
  } = {},
) {
  if (overrides.type !== undefined) {
    await user.selectOptions(
      screen.getByLabelText('New transaction type'),
      overrides.type,
    )
  }
  if (overrides.account !== undefined) {
    await user.selectOptions(
      screen.getByLabelText('New transaction account'),
      overrides.account,
    )
  }
  if (overrides.category !== undefined) {
    await user.selectOptions(
      screen.getByLabelText('New transaction category'),
      overrides.category,
    )
  }
  if (overrides.amount !== undefined) {
    const amountInput = screen.getByLabelText('Amount')
    await user.clear(amountInput)
    if (overrides.amount !== '') {
      await user.type(amountInput, overrides.amount)
    }
  }
  if (overrides.date !== undefined) {
    fireEvent.change(screen.getByLabelText('Date'), {
      target: { value: overrides.date },
    })
  }
  if (overrides.note !== undefined) {
    const noteInput = screen.getByLabelText('Note')
    await user.clear(noteInput)
    if (overrides.note !== '') {
      await user.type(noteInput, overrides.note)
    }
  }
}

describe('transaction creation form', () => {
  it('renders the ledger history before an accessible Add transaction form with local-date default', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-06T02:00:00Z'))
    const options = Intl.DateTimeFormat().resolvedOptions()
    const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockReturnValue({ ...options, timeZone: 'America/Chicago' })
    try {
      installFetchMock(authenticatedCreateHandler())
      renderApp('/transactions')

      await openAddTransaction()
      const heading = await screen.findByRole('heading', {
        name: 'Add transaction',
      })
      expect(await screen.findByText(/No transactions yet/)).toBeInTheDocument()
      const emptyState = screen.getByText(/No transactions yet/)
      // Ledger-first: the history precedes the entry form in document order.
      expect(
        emptyState.compareDocumentPosition(heading) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy()

      const addLink = screen.getByRole('link', { name: 'Add transaction' })
      expect(addLink).toHaveAttribute('href', '#transaction-create-heading')
      expect(heading).toHaveAttribute('id', 'transaction-create-heading')
      expect(heading).toHaveAttribute('tabindex', '-1')

      const accountSelect = screen.getByLabelText('New transaction account')
      expect(accountSelect).toHaveAttribute('name', 'account')
      expect(accountSelect).toBeRequired()
      const categorySelect = screen.getByLabelText('New transaction category')
      expect(categorySelect).toHaveAttribute('name', 'category')
      expect(categorySelect).toBeRequired()
      const typeSelect = screen.getByLabelText('New transaction type')
      expect(typeSelect).toHaveAttribute('name', 'transaction_type')
      expect(typeSelect).toHaveValue('expense')
      expect(typeSelect).toBeRequired()

      const amountInput = screen.getByLabelText('Amount')
      expect(amountInput).toHaveAttribute('type', 'text')
      expect(amountInput).toHaveAttribute('inputmode', 'decimal')
      expect(amountInput).toHaveAttribute('name', 'amount')
      expect(amountInput).toBeRequired()

      const dateInput = screen.getByLabelText('Date')
      expect(dateInput).toHaveAttribute('name', 'date')
      expect(dateInput).toHaveValue('2026-01-05')
      expect(dateInput).toBeRequired()

      const noteInput = screen.getByLabelText('Note')
      expect(noteInput).toHaveAttribute('name', 'note')

      expect(
        screen.getByRole('button', { name: 'Create transaction' }),
      ).toBeInTheDocument()
    } finally {
      zone.mockRestore()
      vi.useRealTimers()
    }
  })

  it('shows account and category names of 100 Unicode code points in the entry form', async () => {
    const account = 'x'.repeat(99) + '💰'
    const category = 'y'.repeat(99) + '🧾'
    installFetchMock(
      authenticatedCreateHandler({
        accounts: [accountFixture({ name: account })],
        categories: [categoryFixture({ name: category })],
      }),
    )
    renderApp('/transactions')

    await openAddTransaction()
    const accounts = await screen.findByRole('combobox', { name: 'New transaction account' })
    const categories = screen.getByRole('combobox', { name: 'New transaction category' })
    expect(await within(accounts).findByRole('option', { name: account })).toBeEnabled()
    expect(within(categories).getByRole('option', { name: category })).toBeEnabled()
  })

  it('limits create options to active accounts and type-matching active categories while archived names still resolve in old rows', async () => {
    installFetchMock(
      authenticatedCreateHandler({
        accounts: [
          accountFixture({ id: 1, name: 'Everyday Checking' }),
          accountFixture({
            id: 2,
            name: 'Old Card',
            account_type: 'credit_card',
            is_archived: true,
          }),
        ],
        categories: [
          categoryFixture({ id: 1, name: 'Salary', category_type: 'income' }),
          categoryFixture({ id: 2, name: 'Food', category_type: 'expense' }),
          categoryFixture({
            id: 3,
            name: 'Old Hobby',
            category_type: 'expense',
            is_archived: true,
          }),
        ],
        transactions: () =>
          jsonResponse([
            transactionFixture({
              id: 7,
              account: 2,
              category: 3,
              amount: '88.50',
              date: '2026-08-15',
              note: 'Vintage purchase',
            }),
          ]),
      }),
    )
    renderApp('/transactions')

    const item = (await screen.findAllByRole('listitem'))[0]
    expect(within(item).getByText('Old Card')).toBeInTheDocument()
    expect(within(item).getByText('Old Hobby')).toBeInTheDocument()

    await openAddTransaction()
    const accountOptions = within(
      screen.getByLabelText('New transaction account'),
    ).getAllByRole('option')
    expect(accountOptions.map((option) => option.textContent)).toEqual([
      'Select an account',
      'Everyday Checking',
    ])
    expect(
      accountOptions.map((option) => option.getAttribute('value')),
    ).toEqual(['', '1'])

    const typeSelect = screen.getByLabelText('New transaction type')
    expect(typeSelect).toHaveValue('expense')
    let categoryOptions = within(
      screen.getByLabelText('New transaction category'),
    ).getAllByRole('option')
    expect(categoryOptions.map((option) => option.textContent)).toEqual([
      'Select a category',
      'Food',
    ])

    const user = userEvent.setup()
    await user.selectOptions(typeSelect, 'income')
    categoryOptions = within(
      screen.getByLabelText('New transaction category'),
    ).getAllByRole('option')
    expect(categoryOptions.map((option) => option.textContent)).toEqual([
      'Select a category',
      'Salary',
    ])
  })

  it('clears an incompatible category when the type changes', async () => {
    installFetchMock(authenticatedCreateHandler())
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    const user = userEvent.setup()
    await openAddTransaction(user)
    const typeSelect = screen.getByLabelText('New transaction type')
    const categorySelect = screen.getByLabelText(
      'New transaction category',
    ) as HTMLSelectElement
    await user.selectOptions(categorySelect, '2')
    expect(categorySelect).toHaveValue('2')

    await user.selectOptions(typeSelect, 'income')
    expect(categorySelect).toHaveValue('')
    const categoryOptions = within(categorySelect).getAllByRole('option')
    expect(categoryOptions.map((option) => option.textContent)).toEqual([
      'Select a category',
      'Salary',
    ])
  })

  it.each([
    ['5', '5.00'],
    ['5.5', '5.50'],
    ['005.5', '5.50'],
    ['0.01', '0.01'],
    ['9999999999.99', '9999999999.99'],
  ])('submits a typed amount of %s as %s', async (input, expected) => {
    const mock = installFetchMock(
      authenticatedCreateHandler({
        transactions: (_url, init) =>
          init?.method === 'POST'
            ? jsonResponse(transactionFixture({ category: 2, amount: expected }), 201)
            : jsonResponse([]),
      }),
    )
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    const user = userEvent.setup()
    await openAddTransaction(user)
    await fillValidCreateForm(user, { account: '1', category: '2', amount: input })
    expect(screen.getByLabelText('Amount')).toHaveValue(input)
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))

    const posts = calls(mock, '/api/transactions/', 'POST')
    expect(posts).toHaveLength(1)
    expect(JSON.parse(String(posts[0][1]?.body)).amount).toBe(expected)
    expect(await screen.findByText('Transaction created.')).toBeInTheDocument()
  })

  it.each([
    ['whole zero', '0'],
    ['tenths zero', '0.0'],
    ['zero', '0.00'],
    ['double-zero', '00.00'],
    ['negative', '-12.50'],
    ['exponent', '1e3'],
    ['trailing point', '12.'],
    ['three decimals', '12.345'],
    ['eleven whole digits', '10000000000'],
    ['thirteen digits', '12345678901.23'],
  ])(
    'rejects an invalid %s amount before any network call',
    async (_label, amount) => {
      const mock = installFetchMock(
        authenticatedCreateHandler({
          transactions: (_url, init) => {
            if ((init?.method ?? 'GET') === 'GET') return jsonResponse([])
            return jsonResponse(transactionFixture(), 201)
          },
        }),
      )
      renderApp('/transactions')
      await screen.findByText(/No transactions yet/)

      const user = userEvent.setup()
      await openAddTransaction(user)
      await fillValidCreateForm(user, {
        account: '1',
        category: '2',
        amount,
        date: '2026-09-10',
        note: 'Dinner',
      })
      await user.click(
        screen.getByRole('button', { name: 'Create transaction' }),
      )

      expect(await screen.findByLabelText('Amount')).toHaveAttribute(
        'aria-invalid',
        'true',
      )
      expect(screen.getByLabelText('Amount')).toHaveAccessibleDescription(
        /positive amount.*up to 2 decimal places/i,
      )
      expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(0)
      expect(calls(mock, '/api/auth/csrf/')).toHaveLength(0)
    },
  )

  it('submits the exact six-key object on valid input', async () => {
    const mock = installFetchMock(
      authenticatedCreateHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') return jsonResponse([])
          return jsonResponse(
            transactionFixture({
              id: 10,
              account: 1,
              category: 2,
              transaction_type: 'expense',
              amount: '12.50',
              date: '2026-09-10',
              note: 'Dinner',
            }),
            201,
          )
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    const user = userEvent.setup()
    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1',
      category: '2',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Dinner',
    })
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))

    expect(await screen.findByText('Transaction created.')).toBeInTheDocument()
    expect(requestLog(mock)).toEqual([
      'GET /api/auth/me/',
      'GET /api/accounts/',
      'GET /api/categories/',
      'GET /api/transactions/',
      'GET /api/auth/csrf/',
      'POST /api/transactions/',
      expect.stringMatching(/^GET \/api\/transactions\/$/),
    ])
    const posts = calls(mock, '/api/transactions/', 'POST')
    expect(posts).toHaveLength(1)
    const [input, init] = posts[0]
    expect(String(input)).toBe('/api/transactions/')
    expect(init?.method).toBe('POST')
    const headers = init?.headers as Headers
    expect(headers.get('Content-Type')).toBe('application/json')
    expect(headers.get('X-CSRFToken')).toBe(CSRF_TOKEN)
    const body = JSON.parse(String(init?.body))
    expect(Object.keys(body).sort()).toEqual(
      ['account', 'amount', 'category', 'date', 'note', 'transaction_type'].sort(),
    )
    expect(body).toEqual({
      account: 1,
      category: 2,
      transaction_type: 'expense',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Dinner',
    })
  })

  it('disables the form while pending and prevents duplicate POSTs', async () => {
    const pending = deferred<Response>()
    const mock = installFetchMock(
      authenticatedCreateHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') return jsonResponse([])
          return pending.promise
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    const user = userEvent.setup()
    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1',
      category: '2',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Dinner',
    })
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))

    const pendingButton = await screen.findByRole('button', {
      name: 'Creating transaction…',
    })
    expect(pendingButton).toBeDisabled()
    expect(screen.getByLabelText('New transaction account')).toBeDisabled()
    expect(screen.getByLabelText('New transaction category')).toBeDisabled()
    expect(screen.getByLabelText('New transaction type')).toBeDisabled()
    expect(screen.getByLabelText('Amount')).toBeDisabled()
    expect(screen.getByLabelText('Date')).toBeDisabled()
    expect(screen.getByLabelText('Note')).toBeDisabled()

    await user.click(pendingButton)
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(1)

    await act(async () => {
      pending.resolve(
        jsonResponse(
          transactionFixture({
            id: 11,
            account: 1,
            category: 2,
            amount: '12.50',
            date: '2026-09-10',
            note: 'Dinner',
          }),
          201,
        ),
      )
    })
    expect(await screen.findByText('Transaction created.')).toBeInTheDocument()
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(1)
  })

  it('resets the form, preserves filter drafts, and refetches only filtered transactions with zero metadata refetch', async () => {
    const mock = installFetchMock(
      authenticatedCreateHandler({
        transactions: (url, init) => {
          if ((init?.method ?? 'GET') === 'POST') {
            return jsonResponse(
              transactionFixture({
                id: 12,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Dinner',
              }),
              201,
            )
          }
          if (url === '/api/transactions/?transaction_type=expense') {
            return jsonResponse([
              transactionFixture({
                id: 12,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Dinner',
              }),
            ])
          }
          return jsonResponse(serverOrderedTransactions())
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await chooseTypeFilter(user, 'Expense')
    await waitFor(() =>
      expect(
        calls(mock, '/api/transactions/?transaction_type=expense'),
      ).toHaveLength(1),
    )
    expect(calls(mock, '/api/accounts/')).toHaveLength(1)
    expect(calls(mock, '/api/categories/')).toHaveLength(1)

    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1',
      category: '2',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Dinner',
    })
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))

    const notice = await screen.findByText('Transaction created.')
    expect(notice).toHaveAttribute('role', 'status')
    expect(notice).toBeVisible()
    await waitFor(() => expect(notice).toHaveFocus())
    expect(screen.queryByRole('dialog', { name: 'Add transaction' })).not.toBeInTheDocument()
    expect(await screen.findByText('Dinner')).toBeInTheDocument()

    expect(typeFilterButton('Expense')).toHaveAttribute('aria-pressed', 'true')
    await openAddTransaction(user)
    expect(screen.getByLabelText('New transaction account')).toHaveValue('')
    expect(screen.getByLabelText('New transaction category')).toHaveValue('')
    expect(screen.getByLabelText('New transaction type')).toHaveValue('expense')
    expect(screen.getByLabelText('Amount')).toHaveValue('')
    expect(screen.getByLabelText('Date')).toHaveValue(localToday())
    expect(screen.getByLabelText('Note')).toHaveValue('')

    await waitFor(() =>
      expect(
        calls(mock, '/api/transactions/?transaction_type=expense'),
      ).toHaveLength(2),
    )
    expect(calls(mock, '/api/accounts/')).toHaveLength(1)
    expect(calls(mock, '/api/categories/')).toHaveLength(1)
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(1)
  })
})

describe('transaction creation client validation', () => {
  it('shows an alert summary with linked inline errors and preserves text when required fields are missing', async () => {
    const mock = installFetchMock(authenticatedCreateHandler())
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    await openAddTransaction()
    await userEvent.click(
      screen.getByRole('button', { name: 'Create transaction' }),
    )

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Please check the highlighted fields.',
    )
    const accountSelect = screen.getByLabelText('New transaction account')
    expect(accountSelect).toHaveAttribute('aria-invalid', 'true')
    expect(accountSelect).toHaveAttribute(
      'aria-describedby',
      'create-transaction-account-error',
    )
    expect(
      within(
        document.getElementById('create-transaction-account-error') as HTMLElement,
      ).getByText('Choose an account.'),
    ).toBeInTheDocument()

    const categorySelect = screen.getByLabelText('New transaction category')
    expect(categorySelect).toHaveAttribute('aria-invalid', 'true')
    expect(categorySelect).toHaveAttribute(
      'aria-describedby',
      'create-transaction-category-error',
    )

    const amountInput = screen.getByLabelText('Amount')
    expect(amountInput).toHaveAttribute('aria-invalid', 'true')
    expect(amountInput).toHaveAttribute(
      'aria-describedby',
      'create-transaction-amount-error',
    )
    expect(amountInput).toHaveValue('')
    expect(screen.getByLabelText('Date')).toHaveAttribute(
      'aria-invalid',
      'false',
    )
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(0)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(0)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('rejects forged account and category ids before any network call', async () => {
    const mock = installFetchMock(authenticatedCreateHandler())
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    await openAddTransaction()
    fireEvent.change(screen.getByLabelText('New transaction account'), {
      target: { value: '999' },
    })
    fireEvent.change(screen.getByLabelText('New transaction category'), {
      target: { value: '999' },
    })
    await fillValidCreateForm(userEvent.setup(), {
      amount: '12.50',
      date: '2026-09-10',
      note: 'Dinner',
    })
    await userEvent.click(
      screen.getByRole('button', { name: 'Create transaction' }),
    )

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Please check the highlighted fields.',
    )
    expect(screen.getByLabelText('New transaction account')).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    expect(screen.getByLabelText('New transaction category')).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(0)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(0)
  })

  it('rejects an archived account and archived category before any network call', async () => {
    const mock = installFetchMock(
      authenticatedCreateHandler({
        accounts: [
          accountFixture({ id: 1, name: 'Everyday Checking' }),
          accountFixture({
            id: 2,
            name: 'Old Card',
            account_type: 'credit_card',
            is_archived: true,
          }),
        ],
        categories: [
          categoryFixture({ id: 1, name: 'Salary', category_type: 'income' }),
          categoryFixture({ id: 2, name: 'Food', category_type: 'expense' }),
          categoryFixture({
            id: 3,
            name: 'Old Hobby',
            category_type: 'expense',
            is_archived: true,
          }),
        ],
      }),
    )
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    await openAddTransaction()
    fireEvent.change(screen.getByLabelText('New transaction account'), {
      target: { value: '2' },
    })
    fireEvent.change(screen.getByLabelText('New transaction category'), {
      target: { value: '3' },
    })
    await fillValidCreateForm(userEvent.setup(), {
      amount: '12.50',
      date: '2026-09-10',
    })
    await userEvent.click(
      screen.getByRole('button', { name: 'Create transaction' }),
    )

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Please check the highlighted fields.',
    )
    expect(screen.getByLabelText('New transaction account')).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    expect(screen.getByLabelText('New transaction category')).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(0)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(0)
  })

  it('rejects a category that does not match the selected type before any network call', async () => {
    const mock = installFetchMock(authenticatedCreateHandler())
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    await openAddTransaction()
    fireEvent.change(screen.getByLabelText('New transaction account'), {
      target: { value: '1' },
    })
    fireEvent.change(screen.getByLabelText('New transaction category'), {
      target: { value: '1' },
    })
    await fillValidCreateForm(userEvent.setup(), {
      amount: '12.50',
      date: '2026-09-10',
    })
    await userEvent.click(
      screen.getByRole('button', { name: 'Create transaction' }),
    )

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Please check the highlighted fields.',
    )
    const categorySelect = screen.getByLabelText('New transaction category')
    expect(categorySelect).toHaveAttribute('aria-invalid', 'true')
    expect(categorySelect).toHaveAttribute(
      'aria-describedby',
      'create-transaction-category-error',
    )
    expect(
      document.getElementById('create-transaction-category-error'),
    ).toBeInTheDocument()
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(0)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(0)
  })

  it('rejects an invalid transaction type by blocking submit before any network call', async () => {
    const mock = installFetchMock(authenticatedCreateHandler())
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    await openAddTransaction()
    fireEvent.change(screen.getByLabelText('New transaction type'), {
      target: { value: 'transfer' },
    })

    expect(
      await screen.findByText(
        'Create an active category for this type before adding transactions.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Create transaction' }),
    ).toBeDisabled()
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(0)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(0)
  })

  it.each([
    ['missing', ''],
    ['impossible', '2026-02-30'],
  ])('rejects a %s date before any network call', async (_label, date) => {
    const mock = installFetchMock(authenticatedCreateHandler())
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    const user = userEvent.setup()
    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1',
      category: '2',
      amount: '12.50',
      date: '2026-09-10',
    })
    fireEvent.change(screen.getByLabelText('Date'), {
      target: { value: date },
    })
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Please check the highlighted fields.',
    )
    expect(screen.getByLabelText('Date')).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(0)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(0)
  })

  it.each([
    ['leading space', ' 12.50'],
    ['trailing space', '12.50 '],
  ])(
    'rejects a whitespace-wrapped amount (%s) without changing it and before any network call',
    async (_label, amount) => {
      const mock = installFetchMock(authenticatedCreateHandler())
      renderApp('/transactions')
      await screen.findByText(/No transactions yet/)

      const user = userEvent.setup()
      await openAddTransaction(user)
      await fillValidCreateForm(user, {
        account: '1',
        category: '2',
        date: '2026-09-10',
      })
      fireEvent.change(screen.getByLabelText('Amount'), {
        target: { value: amount },
      })
      await user.click(
        screen.getByRole('button', { name: 'Create transaction' }),
      )

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Please check the highlighted fields.',
      )
      const amountInput = screen.getByLabelText('Amount')
      expect(amountInput).toHaveAttribute('aria-invalid', 'true')
      expect(amountInput).toHaveValue(amount)
      expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(0)
      expect(calls(mock, '/api/auth/csrf/')).toHaveLength(0)
      expect(localStorage.length).toBe(0)
      expect(sessionStorage.length).toBe(0)
    },
  )
})

describe('transaction creation backend errors', () => {
  it('renders every backend 400 field message at its linked field and keeps values', async () => {
    const mock = installFetchMock(
      authenticatedCreateHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') return jsonResponse([])
          return jsonResponse(
            {
              account: ['Bad account.', 'Second account message.'],
              category: ['Bad category.'],
              transaction_type: ['Bad type.'],
              amount: ['Bad amount.', 'Second amount message.'],
              date: ['Bad date.'],
              note: ['Bad note.'],
              non_field_errors: ['Check everything.'],
            },
            400,
          )
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    const user = userEvent.setup()
    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1',
      category: '2',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Dinner',
    })
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))

    expect(await screen.findByText('Bad account.')).toBeInTheDocument()
    expect(screen.getByText('Second account message.')).toBeInTheDocument()
    expect(screen.getByText('Bad category.')).toBeInTheDocument()
    expect(screen.getByText('Bad type.')).toBeInTheDocument()
    expect(screen.getByText('Bad amount.')).toBeInTheDocument()
    expect(screen.getByText('Second amount message.')).toBeInTheDocument()
    expect(screen.getByText('Bad date.')).toBeInTheDocument()
    expect(screen.getByText('Bad note.')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Check everything.')
    for (const label of [
      'New transaction account',
      'New transaction category',
      'New transaction type',
      'Amount',
      'Date',
      'Note',
    ]) {
      expect(screen.getByLabelText(label)).toHaveAttribute(
        'aria-invalid',
        'true',
      )
    }
    expect(screen.getByLabelText('New transaction account')).toHaveValue('1')
    expect(screen.getByLabelText('Amount')).toHaveValue('12.50')
    expect(screen.getByLabelText('Note')).toHaveValue('Dinner')
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(1)
    expect(screen.queryByText('Transaction created.')).not.toBeInTheDocument()
  })

  it('shows a generic alert for unknown-only 400 payloads without exposing contents', async () => {
    const mock = installFetchMock(
      authenticatedCreateHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') return jsonResponse([])
          return jsonResponse({ mystery: ['boom-exposed'], other: ['hidden'] }, 400)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    const user = userEvent.setup()
    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1',
      category: '2',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Dinner',
    })
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Something went wrong. Please try again.',
    )
    expect(screen.queryByText('boom-exposed')).not.toBeInTheDocument()
    expect(screen.queryByText('hidden')).not.toBeInTheDocument()
    expect(screen.queryByText('mystery')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Amount')).toHaveValue('12.50')
    expect(screen.getByLabelText('Note')).toHaveValue('Dinner')
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(1)
  })

  it.each([
    ['forbidden', 403, { detail: 'No permission here.' }, 'No permission here.'],
    ['missing', 404, { detail: 'Not found.' }, 'Not found.'],
    [
      'server error',
      500,
      { detail: 'Server exploded.' },
      'Server exploded.',
    ],
  ])(
    'shows a safe retryable error and preserves values on %s',
    async (_label, status, body, message) => {
      const mock = installFetchMock(
        authenticatedCreateHandler({
          transactions: (_url, init) => {
            if ((init?.method ?? 'GET') === 'GET') return jsonResponse([])
            return jsonResponse(body, status)
          },
        }),
      )
      renderApp('/transactions')
      await screen.findByText(/No transactions yet/)

      const user = userEvent.setup()
      await openAddTransaction(user)
      await fillValidCreateForm(user, {
        account: '1',
        category: '2',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Dinner',
      })
      await user.click(
        screen.getByRole('button', { name: 'Create transaction' }),
      )

      expect(await screen.findByRole('alert')).toHaveTextContent(message)
      expect(screen.getByLabelText('New transaction account')).toHaveValue('1')
      expect(screen.getByLabelText('Amount')).toHaveValue('12.50')
      expect(screen.getByLabelText('Note')).toHaveValue('Dinner')
      expect(
        screen.getByRole('button', { name: 'Create transaction' }),
      ).toBeEnabled()
      expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(1)
      expect(
        screen.queryByText('Transaction created.'),
      ).not.toBeInTheDocument()
    },
  )

  it('shows a safe retryable error and preserves values on a network failure', async () => {
    const mock = installFetchMock(
      authenticatedCreateHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') return jsonResponse([])
          throw new TypeError('Failed to fetch')
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    const user = userEvent.setup()
    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1',
      category: '2',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Dinner',
    })
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not reach the server.',
    )
    expect(screen.getByLabelText('Amount')).toHaveValue('12.50')
    expect(
      screen.getByRole('button', { name: 'Create transaction' }),
    ).toBeEnabled()
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(1)
  })
})

describe('transaction creation session expiry', () => {
  it('clears only in-memory session and returns to login on POST 401', async () => {
    const mock = installFetchMock(
      authenticatedCreateHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') return jsonResponse([])
          return jsonResponse(
            { detail: 'Authentication credentials were not provided.' },
            401,
          )
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    const user = userEvent.setup()
    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1',
      category: '2',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Dinner',
    })
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))

    expect(await screen.findByLabelText('Email')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(1)
    expect(
      mock.mock.calls.some(([input]) =>
        String(input).includes('/api/auth/logout/'),
      ),
    ).toBe(false)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('clears only in-memory session and returns to login on CSRF bootstrap 401', async () => {
    const mock = installFetchMock((url: string, init?: RequestInit) => {
      if (url === '/api/auth/me/') {
        return jsonResponse({ id: 1, email: 'student@example.com' })
      }
      if (url === '/api/auth/csrf/') {
        return jsonResponse(
          { detail: 'Authentication credentials were not provided.' },
          401,
        )
      }
      if (url === '/api/accounts/') {
        return jsonResponse(defaultAccounts())
      }
      if (url === '/api/categories/') {
        return jsonResponse(defaultCategories())
      }
      if (url.startsWith('/api/transactions/')) {
        if ((init?.method ?? 'GET') === 'GET') return jsonResponse([])
        return jsonResponse(transactionFixture(), 201)
      }
      return jsonResponse({}, 404)
    })
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    const user = userEvent.setup()
    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1',
      category: '2',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Dinner',
    })
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))

    expect(await screen.findByLabelText('Email')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(0)
    expect(
      mock.mock.calls.some(([input]) =>
        String(input).includes('/api/auth/logout/'),
      ),
    ).toBe(false)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('late create 401 after navigating away stays on accounts without logout or storage writes', async () => {
    const pending = deferred<Response>()
    const mock = installFetchMock(
      authenticatedCreateHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') return jsonResponse([])
          return pending.promise
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    const user = userEvent.setup()
    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1',
      category: '2',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Dinner',
    })
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Creating transaction…',
    )
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(1),
    )
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(1)

    expect(screen.getByRole('button', { name: 'Close Add transaction' })).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog', { name: 'Add transaction' })).toBeVisible()

    // Leaving through browser history can still unmount a busy modal.
    window.history.pushState(null, '', '/accounts')
    fireEvent(window, new PopStateEvent('popstate'))
    expect(await screen.findAllByText('Everyday Checking')).not.toHaveLength(0)
    expect(screen.getByRole('heading', { name: 'Accounts' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/accounts')
    expect(calls(mock, '/api/transactions/')).toHaveLength(1)
    expect(calls(mock, '/api/accounts/')).toHaveLength(2)
    expect(calls(mock, '/api/categories/')).toHaveLength(1)

    await act(async () => {
      pending.resolve(
        jsonResponse(
          { detail: 'Authentication credentials were not provided.' },
          401,
        ),
      )
    })

    expect(window.location.pathname).toBe('/accounts')
    expect(
      await screen.findByRole('heading', { name: 'Accounts' }),
    ).toBeInTheDocument()
    expect(screen.getAllByText('Everyday Checking').length).toBeGreaterThan(0)
    expect(
      await screen.findByRole('navigation', { name: 'Primary' }),
    ).toBeInTheDocument()
    expect(screen.queryByLabelText('Email')).not.toBeInTheDocument()
    expect(
      mock.mock.calls.some(([input]) =>
        String(input).includes('/api/auth/logout/'),
      ),
    ).toBe(false)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
    expect(calls(mock, '/api/transactions/')).toHaveLength(1)
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(1)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(1)
    expect(calls(mock, '/api/accounts/')).toHaveLength(2)
    expect(calls(mock, '/api/categories/')).toHaveLength(1)
  })
})

describe('transaction creation empty states', () => {
  it('explains an active account is required and disables submit when none exist', async () => {
    const mock = installFetchMock(
      authenticatedCreateHandler({
        accounts: [],
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') return jsonResponse([])
          return jsonResponse(transactionFixture(), 201)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    await openAddTransaction()
    expect(
      await screen.findByText(
        'Create an active account before adding transactions.',
      ),
    ).toBeInTheDocument()
    const submit = screen.getByRole('button', { name: 'Create transaction' })
    expect(submit).toBeDisabled()
    await userEvent.click(submit)
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(0)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(0)
  })

  it('explains an active category is required and disables submit when the type has none', async () => {
    const mock = installFetchMock(
      authenticatedCreateHandler({
        categories: [
          categoryFixture({ id: 1, name: 'Salary', category_type: 'income' }),
        ],
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') return jsonResponse([])
          return jsonResponse(transactionFixture(), 201)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    await openAddTransaction()
    expect(screen.getByLabelText('New transaction type')).toHaveValue('expense')
    expect(
      await screen.findByText(
        'Create an active category for this type before adding transactions.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Create transaction' }),
    ).toBeDisabled()

    const user = userEvent.setup()
    await user.selectOptions(
      screen.getByLabelText('New transaction type'),
      'income',
    )
    expect(
      screen.queryByText(
        'Create an active category for this type before adding transactions.',
      ),
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Create transaction' }),
    ).toBeEnabled()
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(0)
  })
})

describe('transaction creation pending announcement', () => {
  it('announces Creating transaction… via a live status while pending', async () => {
    const pending = deferred<Response>()
    const mock = installFetchMock(
      authenticatedCreateHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') return jsonResponse([])
          return pending.promise
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    const user = userEvent.setup()
    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1',
      category: '2',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Dinner',
    })
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))

    const status = await screen.findByRole('status')
    expect(status).toHaveTextContent('Creating transaction…')
    expect(screen.getByLabelText('Amount')).toBeDisabled()
    await user.click(
      screen.getByRole('button', { name: 'Creating transaction…' }),
    )
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(1)

    await act(async () => {
      pending.resolve(
        jsonResponse(
          transactionFixture({
            id: 22,
            account: 1,
            category: 2,
            amount: '12.50',
            date: '2026-09-10',
            note: 'Dinner',
          }),
          201,
        ),
      )
    })
    expect(await screen.findByText('Transaction created.')).toBeInTheDocument()
    expect(screen.queryByText('Creating transaction…')).not.toBeInTheDocument()
  })
})

describe('transaction creation filtered refresh', () => {
  it('closes the sheet and focuses the saved plan notice even if the list fails to refresh', async () => {
    const plan = transactionFixture({
      date: '2099-12-20', category: 2, note: 'Holiday dinner', is_planned: true,
    })
    let reads = 0
    const mock = installFetchMock(authenticatedCreateHandler({
      transactions: (_url, init) => {
        if (init?.method === 'POST') return jsonResponse(plan, 201)
        reads += 1
        if (reads === 1) return jsonResponse([])
        if (reads === 2) return jsonResponse({}, 500)
        return jsonResponse([plan])
      },
    }))
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)
    const user = userEvent.setup()
    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1', category: '2', amount: '12.50', date: plan.date, note: plan.note,
    })
    const add = within(screen.getByRole('region', { name: 'Add transaction' }))
    await user.click(add.getByRole('button', { name: 'Create transaction' }))
    const retry = await screen.findByRole('button', { name: 'Retry' })
    expect(screen.queryByRole('dialog', { name: 'Add transaction' })).not.toBeInTheDocument()
    const notice = screen.getByRole('status')
    expect(notice).toHaveTextContent(/Plan saved/)
    expect(notice).toBeVisible()
    await waitFor(() => expect(notice).toHaveFocus())
    await user.click(retry)
    expect(await screen.findByText(plan.note)).toBeVisible()
    expect(screen.getAllByText(/Plan saved/)).toHaveLength(1)
    const nextEntry = await openAddTransaction(user)
    expect(within(nextEntry).getByLabelText('Amount')).toHaveValue('')
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(1)
  })

  it('keeps the created row hidden when the authoritative filtered refresh excludes it', async () => {
    const mock = installFetchMock(
      authenticatedCreateHandler({
        transactions: (url, init) => {
          if ((init?.method ?? 'GET') === 'POST') {
            return jsonResponse(
              transactionFixture({
                id: 30,
                account: 1,
                category: 1,
                transaction_type: 'income',
                amount: '20.00',
                date: '2026-09-10',
                note: 'Side gig',
              }),
              201,
            )
          }
          if (url === '/api/transactions/?transaction_type=expense') {
            return jsonResponse([])
          }
          return jsonResponse(serverOrderedTransactions())
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await chooseTypeFilter(user, 'Expense')
    await waitFor(() =>
      expect(
        calls(mock, '/api/transactions/?transaction_type=expense'),
      ).toHaveLength(1),
    )

    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      type: 'income',
      account: '1',
      category: '1',
      amount: '20.00',
      date: '2026-09-10',
      note: 'Side gig',
    })
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))

    expect(await screen.findByText('Transaction created.')).toBeInTheDocument()
    await waitFor(() =>
      expect(
        calls(mock, '/api/transactions/?transaction_type=expense'),
      ).toHaveLength(2),
    )
    expect(screen.queryByText('Side gig')).not.toBeInTheDocument()
    expect(
      await screen.findByText(/No matches for these filters/),
    ).toBeInTheDocument()
    expect(typeFilterButton('Expense')).toHaveAttribute('aria-pressed', 'true')
    expect(calls(mock, '/api/accounts/')).toHaveLength(1)
    expect(calls(mock, '/api/categories/')).toHaveLength(1)
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(1)
  })
})

describe('transaction creation refresh race', () => {
  it('issues a distinct refresh GET for a second create while the first refresh is still pending', async () => {
    let getCalls = 0
    let postCalls = 0
    const firstRefresh = deferred<Response>()
    const secondRefresh = deferred<Response>()
    const mock = installFetchMock(
      authenticatedCreateHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'POST') {
            postCalls += 1
            if (postCalls === 1) {
              return jsonResponse(
                transactionFixture({
                  id: 40,
                  account: 1,
                  category: 2,
                  transaction_type: 'expense',
                  amount: '10.00',
                  date: '2026-09-10',
                  note: 'First create',
                }),
                201,
              )
            }
            return jsonResponse(
              transactionFixture({
                id: 41,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '20.00',
                date: '2026-09-10',
                note: 'Second create',
              }),
              201,
            )
          }
          getCalls += 1
          if (getCalls === 1) return jsonResponse([])
          if (getCalls === 2) return firstRefresh.promise
          return secondRefresh.promise
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    const user = userEvent.setup()
    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1',
      category: '2',
      amount: '10.00',
      date: '2026-09-10',
      note: 'First create',
    })
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))
    expect(await screen.findByText('Transaction created.')).toBeInTheDocument()
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/')).toHaveLength(2),
    )

    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1',
      category: '2',
      amount: '20.00',
      date: '2026-09-10',
      note: 'Second create',
    })
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(2),
    )
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/')).toHaveLength(3),
    )

    await act(async () => {
      secondRefresh.resolve(
        jsonResponse([
          transactionFixture({
            id: 40,
            account: 1,
            category: 2,
            transaction_type: 'expense',
            amount: '10.00',
            date: '2026-09-10',
            note: 'First create',
          }),
          transactionFixture({
            id: 41,
            account: 1,
            category: 2,
            transaction_type: 'expense',
            amount: '20.00',
            date: '2026-09-10',
            note: 'Second create',
          }),
        ]),
      )
    })
    expect(await screen.findByText('First create')).toBeInTheDocument()
    expect(screen.getByText('Second create')).toBeInTheDocument()

    await act(async () => {
      firstRefresh.resolve(
        jsonResponse([
          transactionFixture({
            id: 40,
            account: 1,
            category: 2,
            transaction_type: 'expense',
            amount: '10.00',
            date: '2026-09-10',
            note: 'First create',
          }),
        ]),
      )
    })
    expect(screen.getByText('First create')).toBeInTheDocument()
    expect(screen.getByText('Second create')).toBeInTheDocument()
    expect(calls(mock, '/api/accounts/')).toHaveLength(1)
    expect(calls(mock, '/api/categories/')).toHaveLength(1)
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(2)
    expect(calls(mock, '/api/transactions/')).toHaveLength(3)
  })
})

describe('transaction creation submit lock', () => {
  it('submits only once when the create form is submitted twice in the same tick while POST is pending', async () => {
    const pending = deferred<Response>()
    const mock = installFetchMock(
      authenticatedCreateHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') return jsonResponse([])
          return pending.promise
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    const user = userEvent.setup()
    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1',
      category: '2',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Dinner',
    })
    const form = screen
      .getByRole('button', { name: 'Create transaction' })
      .closest('form') as HTMLFormElement
    await act(async () => {
      fireEvent.submit(form)
      fireEvent.submit(form)
    })

    await waitFor(() =>
      expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(1),
    )
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(1)

    await act(async () => {
      pending.resolve(
        jsonResponse(
          transactionFixture({
            id: 50,
            account: 1,
            category: 2,
            amount: '12.50',
            date: '2026-09-10',
            note: 'Dinner',
          }),
          201,
        ),
      )
    })
    expect(await screen.findByText('Transaction created.')).toBeInTheDocument()
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(1)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(1)
  })
})

describe('transaction creation field error clearing', () => {
  it('clears only the edited client field error while preserving unrelated errors and values', async () => {
    const mock = installFetchMock(authenticatedCreateHandler())
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    await openAddTransaction()
    await userEvent.click(
      screen.getByRole('button', { name: 'Create transaction' }),
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Please check the highlighted fields.',
    )
    const accountSelect = screen.getByLabelText('New transaction account')
    const categorySelect = screen.getByLabelText('New transaction category')
    const amountInput = screen.getByLabelText('Amount')
    expect(accountSelect).toHaveAttribute('aria-invalid', 'true')
    expect(categorySelect).toHaveAttribute('aria-invalid', 'true')
    expect(amountInput).toHaveAttribute('aria-invalid', 'true')

    fireEvent.change(accountSelect, { target: { value: '1' } })
    expect(accountSelect).toHaveAttribute('aria-invalid', 'false')
    expect(accountSelect).toHaveValue('1')
    expect(
      document.getElementById('create-transaction-account-error'),
    ).not.toBeInTheDocument()
    expect(categorySelect).toHaveAttribute('aria-invalid', 'true')
    expect(amountInput).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Please check the highlighted fields.',
    )
    expect(amountInput).toHaveValue('')
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(0)

    fireEvent.change(categorySelect, { target: { value: '2' } })
    fireEvent.change(amountInput, { target: { value: '12.50' } })
    expect(categorySelect).toHaveAttribute('aria-invalid', 'false')
    expect(amountInput).toHaveAttribute('aria-invalid', 'false')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(accountSelect).toHaveValue('1')
    expect(categorySelect).toHaveValue('2')
    expect(amountInput).toHaveValue('12.50')
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(0)
  })

  it('clears only the edited server field error while keeping the non-field alert and values', async () => {
    const mock = installFetchMock(
      authenticatedCreateHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') return jsonResponse([])
          return jsonResponse(
            {
              amount: ['Bad amount.'],
              date: ['Bad date.'],
              non_field_errors: ['Check everything.'],
            },
            400,
          )
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    const user = userEvent.setup()
    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1',
      category: '2',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Dinner',
    })
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))

    expect(await screen.findByText('Bad amount.')).toBeInTheDocument()
    expect(screen.getByText('Bad date.')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Check everything.')
    const amountInput = screen.getByLabelText('Amount')
    const dateInput = screen.getByLabelText('Date')
    expect(amountInput).toHaveAttribute('aria-invalid', 'true')
    expect(dateInput).toHaveAttribute('aria-invalid', 'true')

    fireEvent.change(amountInput, { target: { value: '20.00' } })
    expect(amountInput).toHaveAttribute('aria-invalid', 'false')
    expect(amountInput).toHaveValue('20.00')
    expect(
      document.getElementById('create-transaction-amount-error'),
    ).not.toBeInTheDocument()
    expect(dateInput).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText('Bad date.')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Check everything.')

    fireEvent.change(dateInput, { target: { value: '2026-09-11' } })
    expect(dateInput).toHaveAttribute('aria-invalid', 'false')
    expect(dateInput).toHaveValue('2026-09-11')
    expect(screen.queryByText('Bad date.')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Check everything.')
    expect(amountInput).toHaveValue('20.00')
    expect(screen.getByLabelText('Note')).toHaveValue('Dinner')
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(1)
  })

  it('clears backend category and type errors when type changes because category validity depends on type', async () => {
    const mock = installFetchMock(
      authenticatedCreateHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') return jsonResponse([])
          return jsonResponse(
            {
              category: ['Bad category.'],
              transaction_type: ['Bad type.'],
              amount: ['Bad amount.'],
              non_field_errors: ['Check everything.'],
            },
            400,
          )
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    const user = userEvent.setup()
    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1',
      category: '2',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Dinner',
    })
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))

    expect(await screen.findByText('Bad category.')).toBeInTheDocument()
    expect(screen.getByText('Bad type.')).toBeInTheDocument()
    const categorySelect = screen.getByLabelText('New transaction category')
    const typeSelect = screen.getByLabelText('New transaction type')
    expect(categorySelect).toHaveAttribute('aria-invalid', 'true')
    expect(categorySelect).toHaveAttribute(
      'aria-describedby',
      'create-transaction-category-error',
    )
    expect(typeSelect).toHaveAttribute('aria-invalid', 'true')

    await user.selectOptions(typeSelect, 'income')

    expect(typeSelect).toHaveValue('income')
    expect(screen.queryByText('Bad type.')).not.toBeInTheDocument()
    expect(typeSelect).toHaveAttribute('aria-invalid', 'false')
    expect(
      document.getElementById('create-transaction-type-error'),
    ).not.toBeInTheDocument()
    expect(screen.queryByText('Bad category.')).not.toBeInTheDocument()
    expect(
      document.getElementById('create-transaction-category-error'),
    ).not.toBeInTheDocument()
    expect(categorySelect).toHaveAttribute('aria-invalid', 'false')
    expect(categorySelect).not.toHaveAttribute('aria-describedby')
    expect(categorySelect).toHaveValue('')
    expect(screen.getByText('Bad amount.')).toBeInTheDocument()
    expect(screen.getByLabelText('Amount')).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Check everything.')
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(1)
  })
})

describe('transaction creation pre-create race', () => {
  it('invalidates a pending pre-create GET when creation succeeds so it cannot commit stale rows', async () => {
    let getCalls = 0
    const preCreate = deferred<Response>()
    const createPending = deferred<Response>()
    const refresh = deferred<Response>()
    const mock = installFetchMock(
      authenticatedCreateHandler({
        transactions: (url, init) => {
          if ((init?.method ?? 'GET') === 'POST') return createPending.promise
          getCalls += 1
          if (getCalls === 1) return jsonResponse([])
          if (url === '/api/transactions/?transaction_type=expense') {
            if (getCalls === 2) return preCreate.promise
            return refresh.promise
          }
          return jsonResponse([])
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText(/No transactions yet/)

    const user = userEvent.setup()
    await chooseTypeFilter(user, 'Expense')
    await waitFor(() =>
      expect(
        calls(mock, '/api/transactions/?transaction_type=expense'),
      ).toHaveLength(1),
    )

    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1',
      category: '2',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Fresh create',
    })
    await user.click(screen.getByRole('button', { name: 'Create transaction' }))
    expect(
      await screen.findByRole('button', { name: 'Creating transaction…' }),
    ).toBeInTheDocument()

    await act(async () => {
      createPending.resolve(
        jsonResponse(
          transactionFixture({
            id: 60,
            account: 1,
            category: 2,
            transaction_type: 'expense',
            amount: '12.50',
            date: '2026-09-10',
            note: 'Fresh create',
          }),
          201,
        ),
      )
      await Promise.resolve()
      preCreate.resolve(
        jsonResponse([transactionFixture({ id: 61, note: 'Stale result' })]),
      )
    })

    expect(await screen.findByText('Transaction created.')).toBeInTheDocument()
    expect(screen.queryByText('Stale result')).not.toBeInTheDocument()
    expect(screen.queryByText('Fresh create')).not.toBeInTheDocument()

    await act(async () => {
      refresh.resolve(
        jsonResponse([
          transactionFixture({
            id: 60,
            account: 1,
            category: 2,
            transaction_type: 'expense',
            amount: '12.50',
            date: '2026-09-10',
            note: 'Fresh create',
          }),
        ]),
      )
    })
    expect(await screen.findByText('Fresh create')).toBeInTheDocument()
    expect(screen.queryByText('Stale result')).not.toBeInTheDocument()
  })
})

function authenticatedEditHandler(
  options: {
    accounts?: unknown[]
    categories?: unknown[]
    transactions?: (url: string, init?: RequestInit) => Response | Promise<Response>
  } = {},
) {
  return (url: string, init?: RequestInit) => {
    if (url === '/api/auth/me/') {
      return jsonResponse({ id: 1, email: 'student@example.com' })
    }
    if (url === '/api/auth/csrf/') {
      setCsrfCookie()
      return jsonResponse({ detail: 'CSRF cookie set.' })
    }
    if (url === '/api/accounts/') {
      return jsonResponse(options.accounts ?? defaultAccounts())
    }
    if (url === '/api/categories/') {
      return jsonResponse(options.categories ?? defaultCategories())
    }
    if (url.startsWith('/api/transactions/')) {
      if (options.transactions !== undefined) {
        return options.transactions(url, init)
      }
      return jsonResponse([])
    }
    return jsonResponse({}, 404)
  }
}

function editListHandler(
  rows: unknown[],
  patchImpl?: (url: string, init?: RequestInit) => Response | Promise<Response>,
) {
  return authenticatedEditHandler({
    transactions: (url, init) => {
      if ((init?.method ?? 'GET') === 'PATCH') {
        if (patchImpl !== undefined) return patchImpl(url, init)
        const id = Number(url.split('/')[3])
        const body = JSON.parse(String(init?.body))
        const original = (rows as Record<string, unknown>[]).find(
          (item) => item.id === id,
        ) as Record<string, unknown>
        return jsonResponse({ ...original, ...body })
      }
      return jsonResponse(rows)
    },
  })
}

async function openEditorFor(user: ReturnType<typeof userEvent.setup>, index = 0) {
  const edits = await screen.findAllByRole('button', { name: /^Edit/ })
  await user.click(edits[index])
  return edits
}

describe('transaction editing', () => {
  it.each([
    ['5', '5.00'],
    ['5.5', '5.50'],
  ])('edits a typed amount of %s as %s', async (input, expected) => {
    const mock = installFetchMock(
      editListHandler([transactionFixture({ category: 2 })]),
    )
    renderApp('/transactions')
    const user = userEvent.setup()
    await openEditorFor(user)
    const field = screen.getByLabelText('Edit transaction amount')
    expect(field).toHaveAttribute('inputmode', 'decimal')
    await user.clear(field)
    await user.type(field, input)
    expect(field).toHaveValue(input)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    const patches = calls(mock, '/api/transactions/1/', 'PATCH')
    expect(patches).toHaveLength(1)
    expect(JSON.parse(String(patches[0][1]?.body))).toEqual({ amount: expected })
    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()
  })

  it('ignores equivalent amounts when comparing edited fields', async () => {
    const mock = installFetchMock(
      editListHandler([transactionFixture({ category: 2, amount: '12.50' })]),
    )
    renderApp('/transactions')
    const user = userEvent.setup()
    await openEditorFor(user)
    const field = screen.getByLabelText('Edit transaction amount')
    await user.clear(field)
    await user.type(field, '12.5')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(screen.getByRole('alert')).toHaveTextContent('Make at least one change')
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(0)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(0)
    expect(field).toHaveValue('12.5')

    await user.type(screen.getByLabelText('Edit transaction note'), ' today')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    const patches = calls(mock, '/api/transactions/1/', 'PATCH')
    expect(patches).toHaveLength(1)
    expect(JSON.parse(String(patches[0][1]?.body))).toEqual({
      note: 'Groceries today',
    })
  })

  it('focuses the editable category and protects the bank account, date and direction', async () => {
    const mock = installFetchMock(
      editListHandler([plaidTransactionFixture({ category: 2, date: '2026-09-10' })]),
    )
    renderApp('/transactions')
    const user = userEvent.setup()
    await openEditorFor(user)
    const account = screen.getByLabelText('Edit transaction account')
    const direction = screen.getByLabelText('Edit transaction type')
    const date = screen.getByLabelText('Edit transaction date')
    const category = screen.getByLabelText('Edit transaction category')
    expect(category).toHaveFocus()
    expect(account).toBeDisabled()
    expect(direction).toBeDisabled()
    expect(date).toHaveAttribute('readonly')
    for (const field of [account, direction, date]) {
      expect(field).toHaveAccessibleDescription('Your bank provides the account, type, amount and date.')
    }

    fireEvent.change(account, { target: { value: '2' } })
    fireEvent.change(direction, { target: { value: 'income' } })
    fireEvent.change(date, { target: { value: '2026-01-10' } })
    expect(account).toHaveValue('1')
    expect(direction).toHaveValue('expense')
    expect(date).toHaveValue('2026-09-10')
    await user.selectOptions(category, '3')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    const patches = calls(mock, '/api/transactions/1/', 'PATCH')
    expect(patches).toHaveLength(1)
    expect(JSON.parse(String(patches[0][1]?.body))).toEqual({ category: 3 })
  })

  it('keeps the bank amount read-only while allowing a note edit', async () => {
    const mock = installFetchMock(
      editListHandler([transactionFixture({ category: 2, source: 'plaid' })]),
    )
    renderApp('/transactions')
    const user = userEvent.setup()
    await openEditorFor(user)
    const field = screen.getByLabelText('Edit transaction amount')
    expect(field).toHaveAttribute('readonly')
    expect(field).toHaveAccessibleDescription('Your bank provides the account, type, amount and date.')
    await user.type(field, '5')
    expect(field).toHaveValue('12.50')
    await user.type(screen.getByLabelText('Edit transaction note'), ' today')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    const patches = calls(mock, '/api/transactions/1/', 'PATCH')
    expect(patches).toHaveLength(1)
    expect(JSON.parse(String(patches[0][1]?.body))).toEqual({
      note: 'Groceries today',
    })
  })

  it('shows an Edit action on every row including archived-linked rows; cancel sends no request and restores the row', async () => {
    const mock = installFetchMock(
      authenticatedEditHandler({
        accounts: [
          accountFixture({ id: 1, name: 'Everyday Checking' }),
          accountFixture({
            id: 2,
            name: 'Old Card',
            account_type: 'credit_card',
            is_archived: true,
          }),
        ],
        categories: [
          categoryFixture({ id: 1, name: 'Salary', category_type: 'income' }),
          categoryFixture({ id: 2, name: 'Food', category_type: 'expense' }),
          categoryFixture({
            id: 3,
            name: 'Old Hobby',
            category_type: 'expense',
            is_archived: true,
          }),
        ],
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 7,
                account: 2,
                category: 3,
                amount: '88.50',
                date: '2026-08-15',
                note: 'Vintage purchase',
              }),
            ])
          }
          return jsonResponse(transactionFixture(), 200)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Vintage purchase')

    const edits = await screen.findAllByRole('button', { name: /^Edit/ })
    expect(edits).toHaveLength(1)

    const user = userEvent.setup()
    await user.click(edits[0])
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument()

    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'Changed')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument()
    expect(screen.getByText('Vintage purchase')).toBeInTheDocument()
    expect(calls(mock, '/api/transactions/7/', 'PATCH')).toHaveLength(0)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(0)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('prefills the editor with the exact account, category, type, amount, date, and note', async () => {
    installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 1,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Groceries',
              }),
            ])
          }
          return jsonResponse(transactionFixture(), 200)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)

    expect(screen.getByLabelText('Edit transaction account')).toHaveValue('1')
    expect(screen.getByLabelText('Edit transaction category')).toHaveValue('2')
    expect(screen.getByLabelText('Edit transaction type')).toHaveValue('expense')
    expect(screen.getByLabelText('Edit transaction amount')).toHaveValue('12.50')
    expect(screen.getByLabelText('Edit transaction date')).toHaveValue('2026-09-10')
    expect(screen.getByLabelText('Edit transaction note')).toHaveValue('Groceries')
  })

  it('keeps only one editor open at a time', async () => {
    installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse(serverOrderedTransactions())
          }
          return jsonResponse(transactionFixture(), 200)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    const edits = await screen.findAllByRole('button', { name: /^Edit/ })
    expect(edits).toHaveLength(3)
    await user.click(edits[0])
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Edit/ })).toHaveLength(2)

    const remaining = screen.getAllByRole('button', { name: /^Edit/ })
    for (const button of remaining) {
      expect(button).toBeDisabled()
    }
    await user.click(remaining[1])
    expect(screen.getAllByRole('button', { name: 'Cancel' })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Edit/ })).toHaveLength(2)
  })

  it('offers active choices plus the current archived account and category as marked historical options', async () => {
    installFetchMock(
      authenticatedEditHandler({
        accounts: [
          accountFixture({ id: 1, name: 'Everyday Checking' }),
          accountFixture({
            id: 2,
            name: 'Old Card',
            account_type: 'credit_card',
            is_archived: true,
          }),
        ],
        categories: [
          categoryFixture({ id: 1, name: 'Salary', category_type: 'income' }),
          categoryFixture({ id: 2, name: 'Food', category_type: 'expense' }),
          categoryFixture({
            id: 3,
            name: 'Old Hobby',
            category_type: 'expense',
            is_archived: true,
          }),
        ],
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 7,
                account: 2,
                category: 3,
                amount: '88.50',
                date: '2026-08-15',
                note: 'Vintage purchase',
              }),
            ])
          }
          return jsonResponse(transactionFixture(), 200)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Vintage purchase')

    const user = userEvent.setup()
    await openEditorFor(user, 0)

    const accountOptions = within(
      screen.getByLabelText('Edit transaction account'),
    ).getAllByRole('option')
    expect(accountOptions.map((option) => option.getAttribute('value'))).toEqual([
      '1',
      '2',
    ])
    const archivedAccount = accountOptions.find(
      (option) => option.getAttribute('value') === '2',
    ) as HTMLOptionElement
    expect(archivedAccount.textContent).toMatch(/archived/i)
    expect(screen.getByLabelText('Edit transaction account')).toHaveValue('2')

    const categoryOptions = within(
      screen.getByLabelText('Edit transaction category'),
    ).getAllByRole('option')
    expect(categoryOptions.map((option) => option.getAttribute('value'))).toEqual([
      '',
      '2',
      '3',
    ])
    const archivedCategory = categoryOptions.find(
      (option) => option.getAttribute('value') === '3',
    ) as HTMLOptionElement
    expect(archivedCategory.textContent).toMatch(/archived/i)
    expect(screen.getByLabelText('Edit transaction category')).toHaveValue('3')
  })

  it('sends only the changed note when archived relations are unchanged', async () => {
    const mock = installFetchMock(
      authenticatedEditHandler({
        accounts: [
          accountFixture({ id: 1, name: 'Everyday Checking' }),
          accountFixture({
            id: 2,
            name: 'Old Card',
            account_type: 'credit_card',
            is_archived: true,
          }),
        ],
        categories: [
          categoryFixture({ id: 2, name: 'Food', category_type: 'expense' }),
          categoryFixture({
            id: 3,
            name: 'Old Hobby',
            category_type: 'expense',
            is_archived: true,
          }),
        ],
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 7,
                account: 2,
                category: 3,
                amount: '88.50',
                date: '2026-08-15',
                note: 'Vintage purchase',
              }),
            ])
          }
          if ((init?.method ?? 'GET') === 'PATCH') {
            return jsonResponse(
              transactionFixture({
                id: 7,
                account: 2,
                category: 3,
                amount: '88.50',
                date: '2026-08-15',
                note: 'Corrected note',
              }),
            )
          }
          return jsonResponse({}, 404)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Vintage purchase')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'Corrected note')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() =>
      expect(calls(mock, '/api/transactions/7/', 'PATCH')).toHaveLength(1),
    )
    const [, init] = calls(mock, '/api/transactions/7/', 'PATCH')[0]
    expect(JSON.parse(String(init?.body))).toEqual({ note: 'Corrected note' })
    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()
  })

  it('sends exactly the changed writable fields', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Groceries',
      }),
    ]
    const mock = installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const amountInput = screen.getByLabelText('Edit transaction amount')
    await user.clear(amountInput)
    await user.type(amountInput, '20.00')
    fireEvent.change(screen.getByLabelText('Edit transaction date'), {
      target: { value: '2026-09-11' },
    })
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() =>
      expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1),
    )
    const [, init] = calls(mock, '/api/transactions/1/', 'PATCH')[0]
    expect(JSON.parse(String(init?.body))).toEqual({
      amount: '20.00',
      date: '2026-09-11',
    })
  })

  it('clears an incompatible category on type change and requires an active matching category', async () => {
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 1,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Groceries',
              }),
            ])
          }
          return jsonResponse(transactionFixture(), 200)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const typeSelect = screen.getByLabelText('Edit transaction type')
    await user.selectOptions(typeSelect, 'income')
    expect(
      screen.getByLabelText('Edit transaction category'),
    ).toHaveValue('')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Please check the highlighted fields.',
    )
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(0)

    await user.selectOptions(
      screen.getByLabelText('Edit transaction category'),
      '1',
    )
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1),
    )
    const [, init] = calls(mock, '/api/transactions/1/', 'PATCH')[0]
    expect(JSON.parse(String(init?.body))).toEqual({
      transaction_type: 'income',
      category: 1,
    })
  })

  it('blocks client-invalid edits before any network call without float conversion', async () => {
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 1,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Groceries',
              }),
            ])
          }
          return jsonResponse(transactionFixture(), 200)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const amountInput = screen.getByLabelText('Edit transaction amount')
    await user.clear(amountInput)
    await user.type(amountInput, '0.00')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Please check the highlighted fields.',
    )
    expect(amountInput).toHaveValue('0.00')
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(0)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(0)
  })

  it('maps backend 400 field errors safely and preserves editor values', async () => {
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 1,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Groceries',
              }),
            ])
          }
          return jsonResponse(
            {
              amount: ['Bad amount.'],
              note: ['Bad note.'],
              non_field_errors: ['Check everything.'],
            },
            400,
          )
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const amountInput = screen.getByLabelText('Edit transaction amount')
    await user.clear(amountInput)
    await user.type(amountInput, '20.00')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Bad amount.')).toBeInTheDocument()
    expect(screen.getByText('Bad note.')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Check everything.')
    expect(screen.getByLabelText('Edit transaction amount')).toHaveValue('20.00')
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1)
    expect(screen.queryByText('Transaction updated.')).not.toBeInTheDocument()
  })

  it('shows a generic alert for unknown-only 400 without exposing contents', async () => {
    installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 1,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Groceries',
              }),
            ])
          }
          return jsonResponse({ mystery: ['boom-exposed'] }, 400)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'New note')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Something went wrong. Please try again.',
    )
    expect(screen.queryByText('boom-exposed')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Edit transaction note')).toHaveValue('New note')
  })

  it.each([
    ['forbidden', 403],
    ['missing', 404],
    ['server error', 500],
  ])('preserves the editor for retry on %s', async (_label, status) => {
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 1,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Groceries',
              }),
            ])
          }
          return jsonResponse({ detail: 'Edit failed.' }, status)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'Retry me')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Edit failed.')
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled()
    expect(screen.getByLabelText('Edit transaction note')).toHaveValue('Retry me')
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1)
  })

  it('preserves the editor on network failure', async () => {
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 1,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Groceries',
              }),
            ])
          }
          throw new TypeError('Failed to fetch')
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'Retry me')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not reach the server.',
    )
    expect(screen.getByLabelText('Edit transaction note')).toHaveValue('Retry me')
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1)
  })

  it('disables editor controls, announces updating, and dedups same-tick duplicate PATCH', async () => {
    const pending = deferred<Response>()
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 1,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Groceries',
              }),
            ])
          }
          return pending.promise
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'Pending note')
    const form = screen
      .getByRole('button', { name: 'Save changes' })
      .closest('form') as HTMLFormElement
    await act(async () => {
      fireEvent.submit(form)
      fireEvent.submit(form)
    })

    await waitFor(() =>
      expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1),
    )
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(1)
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Updating transaction…',
    )
    expect(screen.getByLabelText('Edit transaction note')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Updating transaction…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()

    await act(async () => {
      pending.resolve(
        jsonResponse(
          transactionFixture({
            id: 1,
            account: 1,
            category: 2,
            transaction_type: 'expense',
            amount: '12.50',
            date: '2026-09-10',
            note: 'Pending note',
          }),
        ),
      )
    })
    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()
  })

  it.each([
    { action: 'editing a date', plan: false },
    { action: 'posting a plan early', plan: true },
  ])('keeps one subtotal per month after $action', async ({ plan }) => {
    const rows = [
      transactionFixture({ id: 1, category: 2, date: '2025-09-11', note: 'First' }),
      transactionFixture({
        id: 2, category: 2, date: '2025-09-10', note: 'Moved', is_planned: plan,
        created_at: '2025-09-12T10:00:00.000002Z',
      }),
      transactionFixture({ id: 3, category: 2, date: '2025-09-09', note: 'Second' }),
      transactionFixture({
        id: 5, category: 2, date: '2025-08-15', note: 'Same time', amount: '5.00',
        created_at: '2025-09-12T04:00:00.000002-06:00',
      }),
      transactionFixture({
        id: 4, category: 2, date: '2025-08-15', note: 'Existing', amount: '7.50',
        created_at: '2025-09-12T10:00:00.000001Z',
      }),
    ]
    const mock = installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    const user = userEvent.setup()
    await openEditorFor(user, 1)
    fireEvent.change(screen.getByLabelText('Edit transaction date'), {
      target: { value: '2025-08-15' },
    })
    if (plan) await user.click(screen.getByLabelText('Mark as posted'))
    await user.click(screen.getByRole('button', { name: plan ? 'Save and post' : 'Save changes' }))
    await screen.findByText(plan ? 'Transaction posted.' : 'Transaction updated.')

    expect(screen.getAllByRole('heading', { name: 'September 2025' })).toHaveLength(1)
    expect(screen.getAllByRole('heading', { name: 'August 2025' })).toHaveLength(1)
    expect(screen.getAllByText('In $0.00 · Out $25.00')).toHaveLength(2)
    const items = screen.getAllByRole('listitem')
    expect(items.map((item) => item.querySelector('.transactions-title')?.textContent))
      .toEqual(['First', 'Second', 'Same time', 'Moved', 'Existing'])
    expect(within(items[3]).getByRole('button', { name: /^Edit transaction/ })).toHaveFocus()
    expect(calls(mock, '/api/transactions/2/', 'PATCH')).toHaveLength(1)
    expect(calls(mock, '/api/transactions/')).toHaveLength(1)
  })

  it('replaces only the matching row at the same position without refetching list or metadata', async () => {
    const rows = serverOrderedTransactions()
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') return jsonResponse(rows)
          if ((init?.method ?? 'GET') === 'PATCH') {
            return jsonResponse(
              transactionFixture({
                id: 1,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '99.99',
                date: '2026-09-10',
                note: 'Updated row',
              }),
            )
          }
          return jsonResponse({}, 404)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')
    const beforeLists = calls(mock, '/api/transactions/').length
    const beforeAccounts = calls(mock, '/api/accounts/').length
    const beforeCategories = calls(mock, '/api/categories/').length

    const user = userEvent.setup()
    const edits = await screen.findAllByRole('button', { name: /^Edit/ })
    await user.click(edits[1])
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'Updated row')
    const amountInput = screen.getByLabelText('Edit transaction amount')
    await user.clear(amountInput)
    await user.type(amountInput, '99.99')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()
    const items = screen.getAllByRole('listitem')
    expect(items).toHaveLength(3)
    expect(items[0]).toHaveTextContent('Monthly paycheck')
    expect(items[1]).toHaveTextContent('Updated row')
    expect(items[1]).toHaveTextContent('-$99.99')
    expect(items[2]).toHaveTextContent('Dinner')
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument()
    expect(calls(mock, '/api/transactions/')).toHaveLength(beforeLists)
    expect(calls(mock, '/api/accounts/')).toHaveLength(beforeAccounts)
    expect(calls(mock, '/api/categories/')).toHaveLength(beforeCategories)
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('clears only in-memory session and returns to login on edit 401', async () => {
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 1,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Groceries',
              }),
            ])
          }
          return jsonResponse(
            { detail: 'Authentication credentials were not provided.' },
            401,
          )
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'New note')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByLabelText('Email')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1)
    expect(
      mock.mock.calls.some(([input]) =>
        String(input).includes('/api/auth/logout/'),
      ),
    ).toBe(false)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('opening an editor does not alter filter state or issue metadata refetches', async () => {
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') return jsonResponse(serverOrderedTransactions())
          return jsonResponse(transactionFixture(), 200)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await chooseTypeFilter(user, 'Expense')
    await waitFor(() =>
      expect(
        calls(mock, '/api/transactions/?transaction_type=expense'),
      ).toHaveLength(1),
    )
    const txCalls = transactionRequests(mock)
    const accountCalls = calls(mock, '/api/accounts/').length
    const categoryCalls = calls(mock, '/api/categories/').length

    const edits = await screen.findAllByRole('button', { name: /^Edit/ })
    await user.click(edits[0])

    expect(typeFilterButton('Expense')).toHaveAttribute('aria-pressed', 'true')
    expect(transactionRequests(mock)).toBe(txCalls)
    expect(calls(mock, '/api/accounts/')).toHaveLength(accountCalls)
    expect(calls(mock, '/api/categories/')).toHaveLength(categoryCalls)
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
  })

  it('blocks an archived account that is changed away and restored before any network call', async () => {
    const mock = installFetchMock(
      authenticatedEditHandler({
        accounts: [
          accountFixture({ id: 1, name: 'Everyday Checking' }),
          accountFixture({
            id: 2,
            name: 'Old Card',
            account_type: 'credit_card',
            is_archived: true,
          }),
        ],
        categories: [categoryFixture({ id: 2, name: 'Food', category_type: 'expense' })],
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 7,
                account: 2,
                category: 2,
                transaction_type: 'expense',
                amount: '88.50',
                date: '2026-08-15',
                note: 'Vintage purchase',
              }),
            ])
          }
          return jsonResponse(transactionFixture(), 200)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Vintage purchase')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const accountSelect = screen.getByLabelText('Edit transaction account')
    await user.selectOptions(accountSelect, '1')
    await user.selectOptions(accountSelect, '2')
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'Touched note')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Please check the highlighted fields.',
    )
    expect(screen.getByText('Choose an active account.')).toBeInTheDocument()
    expect(calls(mock, '/api/transactions/7/', 'PATCH')).toHaveLength(0)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument()
    expect(screen.getByLabelText('Edit transaction account')).toHaveValue('2')
  })

  it('blocks an archived category that is changed away, type-changed, and restored before any network call', async () => {
    const mock = installFetchMock(
      authenticatedEditHandler({
        accounts: [accountFixture({ id: 1, name: 'Everyday Checking' })],
        categories: [
          categoryFixture({ id: 1, name: 'Salary', category_type: 'income' }),
          categoryFixture({ id: 2, name: 'Food', category_type: 'expense' }),
          categoryFixture({
            id: 3,
            name: 'Old Hobby',
            category_type: 'expense',
            is_archived: true,
          }),
        ],
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 7,
                account: 1,
                category: 3,
                transaction_type: 'expense',
                amount: '88.50',
                date: '2026-08-15',
                note: 'Vintage purchase',
              }),
            ])
          }
          return jsonResponse(transactionFixture(), 200)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Vintage purchase')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    await user.selectOptions(screen.getByLabelText('Edit transaction category'), '2')
    await user.selectOptions(screen.getByLabelText('Edit transaction type'), 'income')
    await user.selectOptions(screen.getByLabelText('Edit transaction type'), 'expense')
    await user.selectOptions(screen.getByLabelText('Edit transaction category'), '3')
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'Touched note')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Please check the highlighted fields.',
    )
    expect(
      screen.getByText('Choose an active category matching the transaction type.'),
    ).toBeInTheDocument()
    expect(calls(mock, '/api/transactions/7/', 'PATCH')).toHaveLength(0)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument()
    expect(screen.getByLabelText('Edit transaction category')).toHaveValue('3')
  })

  it('blocks a no-op save without any network call and keeps the editor open', async () => {
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 1,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Groceries',
              }),
            ])
          }
          return jsonResponse(transactionFixture(), 200)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Make at least one change',
    )
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(0)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument()
    expect(screen.getByLabelText('Edit transaction note')).toHaveValue('Groceries')
  })

  it('removes an updated row that no longer matches the active expense filter without refetching', async () => {
    const expenseRow = transactionFixture({
      id: 1,
      account: 1,
      category: 2,
      transaction_type: 'expense',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Groceries',
    })
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'PATCH') {
            return jsonResponse(
              transactionFixture({
                id: 1,
                account: 1,
                category: 1,
                transaction_type: 'income',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Groceries',
              }),
            )
          }
          return jsonResponse([expenseRow])
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await chooseTypeFilter(user, 'Expense')
    await waitFor(() =>
      expect(
        calls(mock, '/api/transactions/?transaction_type=expense'),
      ).toHaveLength(1),
    )
    expect(await screen.findByText('Groceries')).toBeInTheDocument()
    const filteredLists = calls(
      mock,
      '/api/transactions/?transaction_type=expense',
    ).length
    const unfilteredLists = calls(mock, '/api/transactions/').length
    const accountCalls = calls(mock, '/api/accounts/').length
    const categoryCalls = calls(mock, '/api/categories/').length

    await openEditorFor(user, 0)
    await user.selectOptions(screen.getByLabelText('Edit transaction type'), 'income')
    await user.selectOptions(screen.getByLabelText('Edit transaction category'), '1')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()
    expect(screen.queryByText('Groceries')).not.toBeInTheDocument()
    expect(
      screen.getByText('No matches for these filters. Try clearing or changing a filter.'),
    ).toBeInTheDocument()
    expect(typeFilterButton('Expense')).toHaveAttribute('aria-pressed', 'true')
    expect(
      calls(mock, '/api/transactions/?transaction_type=expense'),
    ).toHaveLength(filteredLists)
    expect(calls(mock, '/api/transactions/')).toHaveLength(unfilteredLists)
    expect(calls(mock, '/api/accounts/')).toHaveLength(accountCalls)
    expect(calls(mock, '/api/categories/')).toHaveLength(categoryCalls)
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1)
  })
})

describe('transaction refunds', () => {
  const credit = {
    transaction_type: 'income',
    category: 1,
    amount: '25.00',
    note: 'Returned shoes',
  }
  const transfer = 'Mark as transfer or card payment'

  it.each(['manual', 'plaid'])('marks and undoes a settled %s inflow', async (source) => {
    const mock = installFetchMock(
      editListHandler([transactionFixture({ ...credit, source })]),
    )
    renderApp('/transactions')
    const user = userEvent.setup()
    await screen.findByText(credit.note)
    await openEditorFor(user)
    const field = screen.getByLabelText('Refund category')
    expect(field).toHaveValue('')
    expect(within(field).queryByText('Salary')).not.toBeInTheDocument()
    expect(within(field).getByText('Transport')).toBeInTheDocument()
    await user.selectOptions(field, '2')
    expect(screen.getByLabelText(transfer)).toBeDisabled()
    expect(screen.getByLabelText('Edit transaction type')).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()
    const [, mark] = calls(mock, '/api/transactions/1/', 'PATCH')[0]
    expect(JSON.parse(String(mark?.body))).toEqual({ refund_category: 2 })
    const row = within(screen.getByText(credit.note).closest('li')!)
    expect(row.getByText('Refund')).toBeInTheDocument()
    expect(row.getByText('Food')).toBeInTheDocument()
    expect(row.getByText('+$25.00')).toBeInTheDocument()
    expect(row.queryByText('Income')).not.toBeInTheDocument()
    expect(row.getByRole('button', { name: /^Edit.*Refund.*Food/ })).toBeEnabled()
    expect(screen.getByText('Money in $25.00')).toBeInTheDocument()

    await openEditorFor(user)
    expect(screen.getByLabelText('Edit transaction category')).toHaveValue('1')
    expect(screen.getByLabelText('Refund category')).toHaveValue('2')
    await user.selectOptions(screen.getByLabelText('Refund category'), '')
    expect(screen.getByLabelText(transfer)).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()
    const [, undo] = calls(mock, '/api/transactions/1/', 'PATCH')[1]
    expect(JSON.parse(String(undo?.body))).toEqual({ refund_category: null })
    const restored = within(screen.getByText(credit.note).closest('li')!)
    expect(restored.getByText('Salary')).toBeInTheDocument()
    expect(restored.getByText('Income')).toBeInTheDocument()
  })

  it('requires posting a plan before classifying it as a refund', async () => {
    const mock = installFetchMock(editListHandler([
      transactionFixture({ ...credit, is_planned: true, date: '2025-01-01' }),
    ]))
    renderApp('/transactions')
    const user = userEvent.setup()
    await openEditorFor(user)
    const field = screen.getByLabelText('Refund category')
    expect(field).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: 'Mark as posted' }))
    expect(field).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Save and post' }))
    expect(await screen.findByText('Transaction posted.')).toBeInTheDocument()
    expect(JSON.parse(String(calls(mock, '/api/transactions/1/', 'PATCH')[0][1]?.body)))
      .toEqual({ is_planned: false })
    await openEditorFor(user)
    expect(screen.getByLabelText('Refund category')).toBeEnabled()
  })

  it('requires clearing a refund before moving the inflow into the future', async () => {
    const mock = installFetchMock(editListHandler([
      transactionFixture({ ...credit, refund_category: 2 }),
    ], (_url, init) => jsonResponse(transactionFixture({
      ...credit, ...JSON.parse(String(init?.body)), is_planned: true,
    }))))
    renderApp('/transactions')
    const user = userEvent.setup()
    await openEditorFor(user)
    const date = screen.getByLabelText('Edit transaction date')
    const field = screen.getByLabelText('Refund category')
    fireEvent.change(date, { target: { value: '2099-12-31' } })
    expect(date).toHaveAttribute('aria-invalid', 'true')
    expect(date).toHaveAccessibleDescription(/No refund/)
    expect(field).toHaveAccessibleDescription(/No refund/)
    expect(within(field).getByRole('option', { name: 'Transport' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(0)
    expect(field).toHaveAttribute('aria-invalid', 'true')
    await user.selectOptions(field, '')
    expect(field).toBeDisabled()
    expect(field).toHaveAttribute('aria-invalid', 'false')
    expect(date).toHaveAttribute('aria-invalid', 'false')
    expect(date).toHaveAccessibleDescription(/saved as a plan/i)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Planned')).toBeVisible()
    expect(screen.getByText('Money in $0.00')).toBeInTheDocument()
    const patches = calls(mock, '/api/transactions/1/', 'PATCH')
    expect(patches).toHaveLength(1)
    expect(JSON.parse(String(patches[0][1]?.body))).toEqual({
      date: '2099-12-31', refund_category: null,
    })
  })

  it('does not offer a refund on an expense', async () => {
    installFetchMock(editListHandler([transactionFixture({ category: 2 })]))
    renderApp('/transactions')
    await screen.findByText('Groceries')
    await openEditorFor(userEvent.setup())
    expect(screen.queryByLabelText('Refund category')).not.toBeInTheDocument()
  })

  it.each([
    { label: 'pending', flags: { is_pending: true }, sync_pending: false },
    { label: 'importing', flags: { is_pending_initial_import: true }, sync_pending: false },
    { label: 'unsettled account', flags: {}, sync_pending: true },
    { label: 'transfer', flags: { is_transfer: true }, sync_pending: false },
  ])('prevents a new refund when the status is $label', async ({ flags, sync_pending }) => {
    installFetchMock(authenticatedEditHandler({
      accounts: [accountFixture({ sync_pending })],
      transactions: () => jsonResponse([plaidTransactionFixture({ ...credit, ...flags })]),
    }))
    renderApp('/transactions')
    const user = userEvent.setup()
    await screen.findByText(credit.note)
    await openEditorFor(user)
    expect(screen.getByLabelText('Refund category')).toBeDisabled()
    if ('is_transfer' in flags) {
      await user.click(screen.getByLabelText(transfer))
      expect(screen.getByLabelText('Refund category')).toBeEnabled()
    }
  })

  it('prevents moving a refund to an unsettled account until the classification is cleared', async () => {
    installFetchMock(authenticatedEditHandler({
      accounts: [
        accountFixture(),
        accountFixture({ id: 2, name: 'Importing', sync_pending: true }),
      ],
      transactions: () => jsonResponse([transactionFixture(credit)]),
    }))
    renderApp('/transactions')
    const user = userEvent.setup()
    await screen.findByText(credit.note)
    await openEditorFor(user)
    const field = screen.getByLabelText('Refund category')
    const account = screen.getByLabelText('Edit transaction account')
    const importing = within(account).getByRole('option', { name: 'Importing' })
    await user.selectOptions(field, '2')
    expect(importing).toBeDisabled()
    await user.selectOptions(field, '')
    expect(importing).toBeEnabled()
    await user.selectOptions(account, '2')
    expect(field).toBeDisabled()
  })

  it('preserves a previously marked bank refund on a note-only edit while pending', async () => {
    const mock = installFetchMock(editListHandler([
      plaidTransactionFixture({ ...credit, refund_category: 2, is_pending: true }),
    ]))
    renderApp('/transactions')
    const user = userEvent.setup()
    await screen.findByText(credit.note)
    await openEditorFor(user)
    expect(screen.getByLabelText('Refund category')).toBeDisabled()
    await user.type(screen.getByLabelText('Edit transaction note'), ' today')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()
    const [, init] = calls(mock, '/api/transactions/1/', 'PATCH')[0]
    expect(JSON.parse(String(init?.body))).toEqual({ note: 'Returned shoes today' })
  })

  it('lets the user clear a historic refund when all expense categories are archived', async () => {
    installFetchMock(authenticatedEditHandler({
      categories: [
        defaultCategories()[0],
        categoryFixture({ id: 2, name: 'Food', is_archived: true }),
        categoryFixture({ id: 3, name: 'Former bill', is_archived: true }),
      ],
      transactions: () => jsonResponse([transactionFixture({ ...credit, refund_category: 2 })]),
    }))
    renderApp('/transactions')
    const user = userEvent.setup()
    await screen.findByText(credit.note)
    await openEditorFor(user)
    const field = screen.getByLabelText('Refund category')
    expect(field).toHaveValue('2')
    expect(within(field).getByRole('option', { name: /Food.*archived/ })).toBeDisabled()
    expect(within(field).queryByText(/Former bill/)).not.toBeInTheDocument()
    await user.selectOptions(field, '')
    expect(field).toHaveValue('')
    expect(screen.getByLabelText(transfer)).toBeEnabled()
  })

  it('removes an inflow from a matching income category filter after marking a refund', async () => {
    const mock = installFetchMock(editListHandler([transactionFixture(credit)]))
    renderApp('/transactions')
    const user = userEvent.setup()
    await screen.findByText(credit.note)
    await openFilters(user)
    await user.selectOptions(screen.getByLabelText('Category'), '1')
    await waitFor(() => expect(calls(mock, '/api/transactions/?category=1')).toHaveLength(1))
    await openEditorFor(user)
    await user.selectOptions(screen.getByLabelText('Refund category'), '2')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()
    expect(screen.queryByText(credit.note)).not.toBeInTheDocument()
  })

  it('links server validation errors to the refund category and keeps the draft editable', async () => {
    const message = 'This expense category has been archived.'
    installFetchMock(editListHandler(
      [transactionFixture(credit)],
      () => jsonResponse({ refund_category: [message] }, 400),
    ))
    renderApp('/transactions')
    const user = userEvent.setup()
    await screen.findByText(credit.note)
    await openEditorFor(user)
    const field = screen.getByLabelText('Refund category')
    await user.selectOptions(field, '2')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(field).toHaveAccessibleDescription(/This expense category has been archived/)
    await user.selectOptions(field, '3')
    expect(field).toHaveAttribute('aria-invalid', 'false')
    expect(screen.queryByText(message)).not.toBeInTheDocument()
  })
})

describe('transaction transfer marking', () => {
  const TRANSFER_LABEL = 'Mark as transfer or card payment'
  const TRANSFER_HINT =
    'Only this transaction is marked. The other side is not verified.'

  it('sets the transfer flag, prefilled false, and patches only is_transfer', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Groceries',
        is_transfer: false,
      }),
    ]
    const mock = installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const checkbox = screen.getByLabelText(TRANSFER_LABEL)
    expect(checkbox).not.toBeChecked()
    expect(screen.getByText(TRANSFER_HINT)).toBeInTheDocument()
    await user.click(checkbox)
    expect(checkbox).toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() =>
      expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1),
    )
    const [, init] = calls(mock, '/api/transactions/1/', 'PATCH')[0]
    expect(JSON.parse(String(init?.body))).toEqual({ is_transfer: true })
    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()
  })

  it('clears a prefilled transfer flag and patches only is_transfer', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Groceries',
        is_transfer: true,
      }),
    ]
    const mock = installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const checkbox = screen.getByLabelText(TRANSFER_LABEL)
    expect(checkbox).toBeChecked()
    await user.click(checkbox)
    expect(checkbox).not.toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() =>
      expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1),
    )
    const [, init] = calls(mock, '/api/transactions/1/', 'PATCH')[0]
    expect(JSON.parse(String(init?.body))).toEqual({ is_transfer: false })
  })

  it('toggles the transfer flag on a posted bank-synced row', async () => {
    const rows = [
      plaidTransactionFixture({
        id: 4,
        account: 1,
        category: 2,
        amount: '25.00',
        date: '2026-09-12',
        note: 'Card payment',
        is_transfer: false,
      }),
    ]
    const mock = installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Card payment')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const checkbox = screen.getByLabelText(TRANSFER_LABEL)
    expect(checkbox).toBeEnabled()
    await user.click(checkbox)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() =>
      expect(calls(mock, '/api/transactions/4/', 'PATCH')).toHaveLength(1),
    )
    const [, init] = calls(mock, '/api/transactions/4/', 'PATCH')[0]
    expect(JSON.parse(String(init?.body))).toEqual({ is_transfer: true })
  })

  it('clears the transfer flag on a posted bank-synced row', async () => {
    const rows = [
      plaidTransactionFixture({
        id: 4,
        account: 1,
        category: 2,
        amount: '25.00',
        date: '2026-09-12',
        note: 'Card payment',
        is_transfer: true,
      }),
    ]
    const mock = installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Card payment')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const checkbox = screen.getByLabelText(TRANSFER_LABEL)
    expect(checkbox).toBeEnabled()
    await user.click(checkbox)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() =>
      expect(calls(mock, '/api/transactions/4/', 'PATCH')).toHaveLength(1),
    )
    const [, init] = calls(mock, '/api/transactions/4/', 'PATCH')[0]
    expect(JSON.parse(String(init?.body))).toEqual({ is_transfer: false })
  })

  it('disables the transfer checkbox for a pending row', async () => {
    const rows = [
      plaidTransactionFixture({
        id: 4,
        account: 1,
        category: 2,
        amount: '25.00',
        date: '2026-09-12',
        note: 'Pending purchase',
        is_pending: true,
      }),
    ]
    installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Pending purchase')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    expect(screen.getByLabelText(TRANSFER_LABEL)).toBeDisabled()
  })

  it('disables the transfer checkbox while the row is still initially importing', async () => {
    const rows = [
      plaidTransactionFixture({
        id: 6,
        account: 1,
        category: 2,
        amount: '40.00',
        date: '2026-09-12',
        note: 'History row',
        is_pending_initial_import: true,
      }),
    ]
    installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('History row')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    expect(screen.getByLabelText(TRANSFER_LABEL)).toBeDisabled()
    expect(
      screen.getByText('Wait for posting or history import before marking.'),
    ).toBeInTheDocument()
  })

  it('allows a manual row on an account still importing history', async () => {
    installFetchMock(
      authenticatedEditHandler({
        accounts: [
          accountFixture({ id: 1, name: 'Everyday Checking' }),
          accountFixture({ id: 2, name: 'Savings', sync_pending: true }),
        ],
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 5,
                account: 2,
                category: 2,
                amount: '30.00',
                date: '2026-09-12',
                note: 'Importing account row',
              }),
            ])
          }
          return jsonResponse(transactionFixture(), 200)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Importing account row')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    expect(screen.getByLabelText(TRANSFER_LABEL)).toBeEnabled()
  })

  it('maps an is_transfer backend error at the checkbox without exposing unknown fields', async () => {
    const mock = installFetchMock(
      editListHandler(
        [
          transactionFixture({
            id: 1,
            account: 1,
            category: 2,
            amount: '12.50',
            date: '2026-09-10',
            note: 'Groceries',
          }),
        ],
        () =>
          jsonResponse(
            {
              is_transfer: ['Transfers cannot be classified here.'],
              mystery: ['boom-exposed'],
            },
            400,
          ),
      ),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    await user.click(screen.getByLabelText(TRANSFER_LABEL))
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(
      await screen.findByText('Transfers cannot be classified here.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Please check the highlighted fields.',
    )
    expect(screen.getByLabelText(TRANSFER_LABEL)).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    expect(screen.queryByText('boom-exposed')).not.toBeInTheDocument()
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1)
  })

  it('dedups a same-tick transfer submit while the patch is in flight', async () => {
    const pending = deferred<Response>()
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 1,
                account: 1,
                category: 2,
                amount: '12.50',
                date: '2026-09-10',
                note: 'Groceries',
              }),
            ])
          }
          return pending.promise
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    await user.click(screen.getByLabelText(TRANSFER_LABEL))
    const form = screen
      .getByRole('button', { name: 'Save changes' })
      .closest('form') as HTMLFormElement
    await act(async () => {
      fireEvent.submit(form)
      fireEvent.submit(form)
    })

    await waitFor(() =>
      expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1),
    )
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(1)
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Updating transaction…',
    )
    expect(screen.getByLabelText(TRANSFER_LABEL)).toBeDisabled()

    await act(async () => {
      pending.resolve(
        jsonResponse(
          transactionFixture({
            id: 1,
            account: 1,
            category: 2,
            amount: '12.50',
            date: '2026-09-10',
            note: 'Groceries',
            is_transfer: true,
          }),
        ),
      )
    })
    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()
  })

  it('shows a compact Transfer label on a marked row and keeps the signed amount', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            transactionFixture({
              id: 1,
              account: 1,
              category: 2,
              transaction_type: 'expense',
              amount: '12.50',
              date: '2026-09-10',
              note: 'Card payment',
              is_transfer: true,
            }),
          ]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    const item = (await screen.findAllByRole('listitem'))[0]
    expect(within(item).getByText('Transfer')).toBeInTheDocument()
    expect(within(item).getByText('Other side unverified')).toBeInTheDocument()
    expect(within(item).queryByText('Expense')).not.toBeInTheDocument()
    const transferAmount = within(item).getByText('-$12.50')
    expect(transferAmount).toBeInTheDocument()
    // A marked transfer is neutral even though its transaction_type is expense,
    // so a card payment is never tinted green as if it were income.
    expect(transferAmount).toHaveClass('transaction-amount-transfer')
    expect(transferAmount).not.toHaveClass('transaction-amount-expense')
    expect(transferAmount).not.toHaveClass('transaction-amount-income')
    expect(within(item).getByText('Transfer')).toHaveClass(
      'transaction-type-transfer',
    )
    expect(item.querySelector('.transaction-mark-transfer')).not.toBeNull()
    expect(item.querySelector('.transaction-mark-expense')).toBeNull()
  })
})

describe('transaction editing independent review defects', () => {
  it('(a) sends the exact account-only patch on active account change', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Groceries',
      }),
    ]
    const mock = installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    await user.selectOptions(
      screen.getByLabelText('Edit transaction account'),
      '2',
    )
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() =>
      expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1),
    )
    const [, init] = calls(mock, '/api/transactions/1/', 'PATCH')[0]
    expect(JSON.parse(String(init?.body))).toEqual({ account: 2 })
  })

  it('(b-account) removes an updated row that no longer matches the active account filter', async () => {
    const row = transactionFixture({
      id: 1,
      account: 1,
      category: 2,
      transaction_type: 'expense',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Groceries',
    })
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'PATCH') {
            return jsonResponse(
              transactionFixture({
                id: 1,
                account: 2,
                category: 2,
                transaction_type: 'expense',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Groceries',
              }),
            )
          }
          return jsonResponse([row])
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openFilters(user)
    await user.selectOptions(screen.getByLabelText('Account'), '1')
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/?account=1')).toHaveLength(1),
    )
    expect(await screen.findByText('Groceries')).toBeInTheDocument()

    await openEditorFor(user, 0)
    await user.selectOptions(
      screen.getByLabelText('Edit transaction account'),
      '2',
    )
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()
    expect(screen.queryByText('Groceries')).not.toBeInTheDocument()
    expect(
      screen.getByText('No matches for these filters. Try clearing or changing a filter.'),
    ).toBeInTheDocument()
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1)
  })

  it('(b-category) removes an updated row that no longer matches the active category filter', async () => {
    const row = transactionFixture({
      id: 1,
      account: 1,
      category: 2,
      transaction_type: 'expense',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Groceries',
    })
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'PATCH') {
            return jsonResponse(
              transactionFixture({
                id: 1,
                account: 1,
                category: 3,
                transaction_type: 'expense',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Groceries',
              }),
            )
          }
          return jsonResponse([row])
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openFilters(user)
    await user.selectOptions(screen.getByLabelText('Category'), '2')
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/?category=2')).toHaveLength(1),
    )
    expect(await screen.findByText('Groceries')).toBeInTheDocument()

    await openEditorFor(user, 0)
    await user.selectOptions(
      screen.getByLabelText('Edit transaction category'),
      '3',
    )
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()
    expect(screen.queryByText('Groceries')).not.toBeInTheDocument()
    expect(
      screen.getByText('No matches for these filters. Try clearing or changing a filter.'),
    ).toBeInTheDocument()
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1)
  })

  it('(b-dates) removes an updated row that falls outside the active start/end range', async () => {
    const row = transactionFixture({
      id: 1,
      account: 1,
      category: 2,
      transaction_type: 'expense',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Groceries',
    })
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'PATCH') {
            return jsonResponse(
              transactionFixture({
                id: 1,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '12.50',
                date: '2026-08-01',
                note: 'Groceries',
              }),
            )
          }
          return jsonResponse([row])
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    await openFilters()
    fireEvent.change(screen.getByLabelText('Start date'), {
      target: { value: '2026-09-01' },
    })
    fireEvent.change(screen.getByLabelText('End date'), {
      target: { value: '2026-09-30' },
    })
    await waitFor(() =>
      expect(
        calls(
          mock,
          '/api/transactions/?start_date=2026-09-01&end_date=2026-09-30',
        ),
      ).toHaveLength(1),
    )
    expect(await screen.findByText('Groceries')).toBeInTheDocument()

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    fireEvent.change(screen.getByLabelText('Edit transaction date'), {
      target: { value: '2026-08-01' },
    })
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()
    expect(screen.queryByText('Groceries')).not.toBeInTheDocument()
    expect(
      screen.getByText('No matches for these filters. Try clearing or changing a filter.'),
    ).toBeInTheDocument()
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1)
  })

  it('(c) filter change while PATCH pending is impossible; save still applies and unlocks', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Groceries',
      }),
    ]
    const patchPending = deferred<Response>()
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'PATCH') return patchPending.promise
          return jsonResponse(rows)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openFilters(user)
    await openEditorFor(user, 0)
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'Pending raced')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Updating transaction…',
    )
    expect(screen.getByLabelText('Account')).toBeDisabled()
    expect(screen.getByLabelText('Category')).toBeDisabled()
    for (const button of within(typeFilterGroup()).getAllByRole('button')) {
      expect(button).toBeDisabled()
    }
    expect(screen.getByLabelText('Start date')).toBeDisabled()
    expect(screen.getByLabelText('End date')).toBeDisabled()
    await openAddTransaction(user)
    expect(
      screen.getByRole('button', { name: 'Create transaction' }),
    ).toBeDisabled()
    await closeAddTransaction(user)
    const listsBefore = transactionRequests(mock)
    fireEvent.click(typeFilterButton('Expense'))
    expect(typeFilterButton('All')).toHaveAttribute('aria-pressed', 'true')
    expect(typeFilterButton('Income')).toHaveAttribute('aria-pressed', 'false')
    expect(typeFilterButton('Expense')).toHaveAttribute('aria-pressed', 'false')
    expect(transactionRequests(mock)).toBe(listsBefore)

    await act(async () => {
      patchPending.resolve(
        jsonResponse(
          transactionFixture({
            id: 1,
            account: 1,
            category: 2,
            transaction_type: 'expense',
            amount: '12.50',
            date: '2026-09-10',
            note: 'Pending raced',
          }),
        ),
      )
    })

    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument()
    expect(screen.getByText('Pending raced')).toBeInTheDocument()
    const editButtons = screen.getAllByRole('button', { name: /^Edit transaction / })
    expect(editButtons).toHaveLength(1)
    for (const button of editButtons) {
      expect(button).toBeEnabled()
    }
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1)
  })

  it('(d) filter controls stay locked while an editor is open so the typed draft cannot be destroyed', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Groceries',
      }),
    ]
    const mock = installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openFilters(user)
    await openEditorFor(user, 0)
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'Draft keeps me')

    const accountFilter = screen.getByLabelText('Account')
    expect(accountFilter).toBeDisabled()
    await user.selectOptions(accountFilter, '1')

    expect(accountFilter).toHaveValue('')
    const listsBefore = transactionRequests(mock)
    fireEvent.click(typeFilterButton('Expense'))
    expect(typeFilterButton('All')).toHaveAttribute('aria-pressed', 'true')
    expect(typeFilterButton('Expense')).toHaveAttribute('aria-pressed', 'false')
    expect(transactionRequests(mock)).toBe(listsBefore)
    expect(
      screen.getByRole('button', { name: 'Save changes' }),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Edit transaction note')).toHaveValue(
      'Draft keeps me',
    )
    expect(calls(mock, '/api/transactions/')).toHaveLength(1)
  })

  it('(e) other rows Edit buttons are disabled while an editor is open and re-enabled after cancel', async () => {
    installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET')
            return jsonResponse(serverOrderedTransactions())
          return jsonResponse(transactionFixture(), 200)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    const edits = await screen.findAllByRole('button', { name: /^Edit/ })
    expect(edits).toHaveLength(3)
    await user.click(edits[0])

    const remaining = screen.getAllByRole('button', { name: /^Edit/ })
    expect(remaining).toHaveLength(2)
    for (const button of remaining) {
      expect(button).toBeDisabled()
    }

    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    const after = await screen.findAllByRole('button', { name: /^Edit/ })
    expect(after).toHaveLength(3)
    for (const button of after) {
      expect(button).toBeEnabled()
    }
  })

  it('(f) updateNotice clears after a filter change', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Groceries',
      }),
    ]
    const mock = installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'Second note')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()

    await openFilters(user)
    await user.selectOptions(screen.getByLabelText('Account'), '1')
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/?account=1')).toHaveLength(1),
    )
    await waitFor(() =>
      expect(screen.queryByText('Transaction updated.')).not.toBeInTheDocument(),
    )
  })

  it('(g-open) moves focus into the editor on open', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Groceries',
      }),
    ]
    installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)

    expect(screen.getByLabelText('Edit transaction account')).toHaveFocus()
  })

  it('(g-save) returns focus to the Edit button after save', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Groceries',
      }),
    ]
    installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'Focused save')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    const editButton = await screen.findByRole('button', {
      name: /^Edit transaction /,
    })
    expect(editButton).toHaveAttribute('id', 'transaction-edit-1')
    expect(editButton).toHaveFocus()
    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()
  })

  it('(g-cancel) returns focus to the Edit button after cancel', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Groceries',
      }),
    ]
    installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    const editButton = await screen.findByRole('button', {
      name: /^Edit transaction /,
    })
    expect(editButton).toHaveAttribute('id', 'transaction-edit-1')
    expect(editButton).toHaveFocus()
  })

  it('(h-six) sends the exact six-field body when every writable field changes', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Groceries',
      }),
    ]
    const mock = installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    await user.selectOptions(
      screen.getByLabelText('Edit transaction account'),
      '2',
    )
    await user.selectOptions(screen.getByLabelText('Edit transaction type'), 'income')
    await user.selectOptions(
      screen.getByLabelText('Edit transaction category'),
      '1',
    )
    const amountInput = screen.getByLabelText('Edit transaction amount')
    await user.clear(amountInput)
    await user.type(amountInput, '20.00')
    fireEvent.change(screen.getByLabelText('Edit transaction date'), {
      target: { value: '2026-09-11' },
    })
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'New note')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() =>
      expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1),
    )
    const [, init] = calls(mock, '/api/transactions/1/', 'PATCH')[0]
    expect(JSON.parse(String(init?.body))).toEqual({
      account: 2,
      category: 1,
      transaction_type: 'income',
      amount: '20.00',
      date: '2026-09-11',
      note: 'New note',
    })
  })

  it('(h-type-category) sends the exact type plus category body', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Groceries',
      }),
    ]
    const mock = installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    await user.selectOptions(screen.getByLabelText('Edit transaction type'), 'income')
    await user.selectOptions(
      screen.getByLabelText('Edit transaction category'),
      '1',
    )
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() =>
      expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1),
    )
    const [, init] = calls(mock, '/api/transactions/1/', 'PATCH')[0]
    expect(JSON.parse(String(init?.body))).toEqual({
      transaction_type: 'income',
      category: 1,
    })
  })

  it('(i) late edit 401 after navigating away stays on accounts without logout or storage writes', async () => {
    const patchPending = deferred<Response>()
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 1,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Groceries',
              }),
            ])
          }
          return patchPending.promise
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'Late 401 note')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Updating transaction…',
    )
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1),
    )
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(1)

    const nav = await screen.findByRole('navigation', { name: 'Primary' })
    await user.click(within(nav).getByRole('link', { name: 'Accounts' }))
    expect(
      await screen.findByRole('heading', { name: 'Accounts' }),
    ).toBeInTheDocument()
    expect(await screen.findAllByText('Everyday Checking')).not.toHaveLength(0)
    expect(window.location.pathname).toBe('/accounts')
    expect(calls(mock, '/api/transactions/')).toHaveLength(1)
    expect(calls(mock, '/api/accounts/')).toHaveLength(2)
    expect(calls(mock, '/api/categories/')).toHaveLength(1)

    await act(async () => {
      patchPending.resolve(
        jsonResponse(
          { detail: 'Authentication credentials were not provided.' },
          401,
        ),
      )
    })

    expect(window.location.pathname).toBe('/accounts')
    expect(
      await screen.findByRole('heading', { name: 'Accounts' }),
    ).toBeInTheDocument()
    expect(screen.getAllByText('Everyday Checking').length).toBeGreaterThan(0)
    expect(
      await screen.findByRole('navigation', { name: 'Primary' }),
    ).toBeInTheDocument()
    expect(screen.queryByLabelText('Email')).not.toBeInTheDocument()
    expect(
      mock.mock.calls.some(([input]) =>
        String(input).includes('/api/auth/logout/'),
      ),
    ).toBe(false)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
    expect(calls(mock, '/api/transactions/')).toHaveLength(1)
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(1)
    expect(calls(mock, '/api/accounts/')).toHaveLength(2)
    expect(calls(mock, '/api/categories/')).toHaveLength(1)
  })

  it('(swr) keeps ready rows with Updating results while a filter refresh is pending', async () => {
    const refreshPending = deferred<Response>()
    installFetchMock(
      authenticatedTransactionsHandler(
        (url) => {
          if (url === '/api/transactions/?transaction_type=expense') {
            return refreshPending.promise
          }
          return jsonResponse(serverOrderedTransactions())
        },
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await chooseTypeFilter(user, 'Expense')

    expect(await screen.findByText('Updating results…')).toBeInTheDocument()
    expect(screen.queryByText('Loading your transactions…')).not.toBeInTheDocument()
    expect(screen.getByText('Monthly paycheck')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Updating results…')

    await act(async () => {
      refreshPending.resolve(
        jsonResponse([
          transactionFixture({ id: 9, note: 'Filtered result' }),
        ]),
      )
    })
    expect(await screen.findByText('Filtered result')).toBeInTheDocument()
    expect(screen.queryByText('Updating results…')).not.toBeInTheDocument()
  })

  it('(refresh-lock) disables every Edit button while a filter refresh is in flight, then re-enables', async () => {
    const refreshPending = deferred<Response>()
    installFetchMock(
      authenticatedTransactionsHandler(
        (url) => {
          if (url === '/api/transactions/?transaction_type=expense') {
            return refreshPending.promise
          }
          return jsonResponse(serverOrderedTransactions())
        },
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const initialEdits = await screen.findAllByRole('button', {
      name: /^Edit transaction /,
    })
    expect(initialEdits).toHaveLength(3)
    for (const button of initialEdits) {
      expect(button).toBeEnabled()
    }

    const user = userEvent.setup()
    await chooseTypeFilter(user, 'Expense')

    expect(await screen.findByText('Updating results…')).toBeInTheDocument()
    expect(screen.getByText('Monthly paycheck')).toBeInTheDocument()
    const lockedEdits = screen.getAllByRole('button', {
      name: /^Edit transaction /,
    })
    expect(lockedEdits).toHaveLength(3)
    for (const button of lockedEdits) {
      expect(button).toBeDisabled()
    }

    await act(async () => {
      refreshPending.resolve(
        jsonResponse([
          transactionFixture({ id: 9, note: 'Filtered result' }),
        ]),
      )
    })
    expect(await screen.findByText('Filtered result')).toBeInTheDocument()
    expect(screen.queryByText('Updating results…')).not.toBeInTheDocument()
    const unlockedEdits = screen.getAllByRole('button', {
      name: /^Edit transaction /,
    })
    expect(unlockedEdits).toHaveLength(1)
    for (const button of unlockedEdits) {
      expect(button).toBeEnabled()
    }
  })

  it('(create-lock) disables create submit while an editor is open, then re-enables after cancel', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Groceries',
      }),
    ]
    installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    await openAddTransaction()
    expect(
      screen.getByRole('button', { name: 'Create transaction' }),
    ).toBeEnabled()

    const user = userEvent.setup()
    await closeAddTransaction(user)
    await openEditorFor(user, 0)
    await openAddTransaction(user)
    expect(
      screen.getByRole('button', { name: 'Create transaction' }),
    ).toBeDisabled()

    await closeAddTransaction(user)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    const editButton = await screen.findByRole('button', {
      name: /^Edit transaction /,
    })
    expect(editButton).toHaveAttribute('id', 'transaction-edit-1')
    await openAddTransaction(user)
    expect(
      screen.getByRole('button', { name: 'Create transaction' }),
    ).toBeEnabled()
  })

  it('(filters-locked) disables all five filter controls while an editor is open and re-enables after cancel', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Groceries',
      }),
    ]
    const mock = installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openFilters(user)
    await openEditorFor(user, 0)

    expect(screen.getByLabelText('Account')).toBeDisabled()
    expect(screen.getByLabelText('Category')).toBeDisabled()
    for (const button of within(typeFilterGroup()).getAllByRole('button')) {
      expect(button).toBeDisabled()
    }
    expect(screen.getByLabelText('Start date')).toBeDisabled()
    expect(screen.getByLabelText('End date')).toBeDisabled()

    const listsBefore = transactionRequests(mock)
    fireEvent.click(typeFilterButton('Expense'))
    expect(typeFilterButton('All')).toHaveAttribute('aria-pressed', 'true')
    expect(typeFilterButton('Income')).toHaveAttribute('aria-pressed', 'false')
    expect(typeFilterButton('Expense')).toHaveAttribute('aria-pressed', 'false')
    expect(transactionRequests(mock)).toBe(listsBefore)
    expect(
      screen.getByText('Finish or cancel your edit to change filters.'),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    const editButton = await screen.findByRole('button', {
      name: /^Edit transaction /,
    })
    expect(editButton).toHaveAttribute('id', 'transaction-edit-1')

    expect(screen.getByLabelText('Account')).toBeEnabled()
    expect(screen.getByLabelText('Category')).toBeEnabled()
    for (const button of within(typeFilterGroup()).getAllByRole('button')) {
      expect(button).toBeEnabled()
    }
    expect(screen.getByLabelText('Start date')).toBeEnabled()
    expect(screen.getByLabelText('End date')).toBeEnabled()
  })

  it('(filters-locked-draft) attempting a filter change with an open editor leaves the filter, editor, and draft untouched', async () => {
    const row = transactionFixture({
      id: 1,
      account: 1,
      category: 2,
      transaction_type: 'expense',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Groceries',
    })
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (url, init) => {
          if ((init?.method ?? 'GET') === 'PATCH') {
            return jsonResponse(
              transactionFixture({
                id: 1,
                account: 2,
                category: 2,
                transaction_type: 'expense',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Groceries',
              }),
            )
          }
          if (url === '/api/transactions/?account=2') {
            return jsonResponse([])
          }
          return jsonResponse([row])
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openFilters(user)
    await openEditorFor(user, 0)
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'Unsaved draft here')

    const accountFilter = screen.getByLabelText('Account')
    await user.selectOptions(accountFilter, '2')

    expect(accountFilter).toHaveValue('')
    expect(
      screen.getByRole('button', { name: 'Save changes' }),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Edit transaction note')).toHaveValue(
      'Unsaved draft here',
    )
    expect(calls(mock, '/api/transactions/?account=2')).toHaveLength(0)
  })

  it('(filters-locked-hint) renders and links the filters-locked hint while an editor is open', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Groceries',
      }),
    ]
    installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    expect(
      screen.queryByText('Finish or cancel your edit to change filters.'),
    ).not.toBeInTheDocument()

    const user = userEvent.setup()
    await openEditorFor(user, 0)

    expect(
      screen.getByText('Finish or cancel your edit to change filters.'),
    ).toBeInTheDocument()
    expect(document.querySelector('.transaction-filters')).toHaveAttribute(
      'aria-describedby',
      'transactions-filters-locked-hint',
    )

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    const editButton = await screen.findByRole('button', {
      name: /^Edit transaction /,
    })
    expect(editButton).toHaveAttribute('id', 'transaction-edit-1')
    expect(
      screen.queryByText('Finish or cancel your edit to change filters.'),
    ).not.toBeInTheDocument()
  })

  it('(filters-locked-save) no refresh can start with an editor open; save applies, notices, and refocuses', async () => {
    const row = transactionFixture({
      id: 1,
      account: 1,
      category: 2,
      transaction_type: 'expense',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Groceries',
    })
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'PATCH') {
            return jsonResponse(
              transactionFixture({
                id: 1,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Saved and focused',
              }),
            )
          }
          return jsonResponse([row])
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openFilters(user)
    await openEditorFor(user, 0)

    expect(screen.getByLabelText('Account')).toBeDisabled()
    expect(screen.getByLabelText('Category')).toBeDisabled()
    for (const button of within(typeFilterGroup()).getAllByRole('button')) {
      expect(button).toBeDisabled()
    }
    expect(screen.getByLabelText('Start date')).toBeDisabled()
    expect(screen.getByLabelText('End date')).toBeDisabled()
    expect(calls(mock, '/api/transactions/')).toHaveLength(1)

    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'Saved and focused')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument()
    expect(screen.getByText('Saved and focused')).toBeInTheDocument()
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1)
    expect(calls(mock, '/api/transactions/')).toHaveLength(1)
    const editButton = screen.getByRole('button', {
      name: /^Edit transaction /,
    })
    expect(editButton).toHaveAttribute('id', 'transaction-edit-1')
    expect(editButton).toHaveFocus()
    expect(editButton).toBeEnabled()
  })

  it('(create-submit-guard) requestSubmit on the create form with an editor open sends nothing and preserves the draft', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Groceries',
      }),
    ]
    const mock = installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    const noteInput = screen.getByLabelText('Edit transaction note')
    await user.clear(noteInput)
    await user.type(noteInput, 'Draft under edit')

    await openAddTransaction(user)
    await fillValidCreateForm(user, {
      account: '1',
      category: '2',
      amount: '20.00',
      date: '2026-09-10',
      note: 'Create attempt',
    })
    expect(
      screen.getByRole('button', { name: 'Create transaction' }),
    ).toBeDisabled()

    const createForm = screen
      .getByRole('button', { name: 'Create transaction' })
      .closest('form') as HTMLFormElement
    await act(async () => {
      createForm.requestSubmit()
    })

    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(0)
    expect(calls(mock, '/api/transactions/', 'POST')).toHaveLength(0)
    await closeAddTransaction(user)
    expect(calls(mock, '/api/transactions/')).toHaveLength(1)
    expect(
      screen.getByRole('button', { name: 'Save changes' }),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Edit transaction note')).toHaveValue(
      'Draft under edit',
    )
    expect(screen.queryByText('Transaction created.')).not.toBeInTheDocument()
  })

  it('(focus-heading) save that removes the row from filtered results focuses the Transactions heading', async () => {
    const row = transactionFixture({
      id: 1,
      account: 1,
      category: 2,
      transaction_type: 'expense',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Groceries',
    })
    const mock = installFetchMock(
      authenticatedEditHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'PATCH') {
            return jsonResponse(
              transactionFixture({
                id: 1,
                account: 1,
                category: 1,
                transaction_type: 'income',
                amount: '12.50',
                date: '2026-09-10',
                note: 'Groceries',
              }),
            )
          }
          return jsonResponse([row])
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await chooseTypeFilter(user, 'Expense')
    await waitFor(() =>
      expect(
        calls(mock, '/api/transactions/?transaction_type=expense'),
      ).toHaveLength(1),
    )
    expect(await screen.findByText('Groceries')).toBeInTheDocument()

    await openEditorFor(user, 0)
    await user.selectOptions(screen.getByLabelText('Edit transaction type'), 'income')
    await user.selectOptions(
      screen.getByLabelText('Edit transaction category'),
      '1',
    )
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Transaction updated.')).toBeInTheDocument()
    expect(screen.queryByText('Groceries')).not.toBeInTheDocument()
    expect(
      screen.getByText('No matches for these filters. Try clearing or changing a filter.'),
    ).toBeInTheDocument()
    expect(calls(mock, '/api/transactions/1/', 'PATCH')).toHaveLength(1)
    const heading = screen.getByRole('heading', { name: 'Transactions' })
    expect(heading).toHaveFocus()
    expect(document.activeElement).not.toBe(document.body)
  })
})

function authenticatedDeleteHandler(
  options: {
    accounts?: unknown[]
    categories?: unknown[]
    transactions?: (url: string, init?: RequestInit) => Response | Promise<Response>
  } = {},
) {
  return (url: string, init?: RequestInit) => {
    if (url === '/api/auth/me/') {
      return jsonResponse({ id: 1, email: 'student@example.com' })
    }
    if (url === '/api/auth/csrf/') {
      setCsrfCookie()
      return jsonResponse({ detail: 'CSRF cookie set.' })
    }
    if (url === '/api/accounts/') {
      return jsonResponse(options.accounts ?? defaultAccounts())
    }
    if (url === '/api/categories/') {
      return jsonResponse(options.categories ?? defaultCategories())
    }
    if (url.startsWith('/api/transactions/')) {
      if (options.transactions !== undefined) {
        return options.transactions(url, init)
      }
      return jsonResponse([])
    }
    return jsonResponse({}, 404)
  }
}

function deleteListHandler(
  rows: unknown[],
  deleteImpl?: (url: string, init?: RequestInit) => Response | Promise<Response>,
) {
  return authenticatedDeleteHandler({
    transactions: (url, init) => {
      if ((init?.method ?? 'GET') === 'DELETE') {
        if (deleteImpl !== undefined) return deleteImpl(url, init)
        return emptyResponse(204)
      }
      return jsonResponse(rows)
    },
  })
}

async function openDeleteFor(user: ReturnType<typeof userEvent.setup>, index = 0) {
  const deletes = await screen.findAllByRole('button', {
    name: /^Delete transaction /,
  })
  await user.click(deletes[index])
  return deletes
}

describe('transaction deletion', () => {
  it('shows an accessible Delete control on every row including archived-linked rows', async () => {
    installFetchMock(
      authenticatedDeleteHandler({
        accounts: [
          accountFixture({ id: 1, name: 'Everyday Checking' }),
          accountFixture({
            id: 2,
            name: 'Old Card',
            account_type: 'credit_card',
            is_archived: true,
          }),
        ],
        categories: [
          categoryFixture({ id: 1, name: 'Salary', category_type: 'income' }),
          categoryFixture({ id: 2, name: 'Food', category_type: 'expense' }),
          categoryFixture({
            id: 3,
            name: 'Old Hobby',
            category_type: 'expense',
            is_archived: true,
          }),
        ],
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return jsonResponse([
              transactionFixture({
                id: 7,
                account: 2,
                category: 3,
                amount: '88.50',
                date: '2026-08-15',
                note: 'Vintage purchase',
              }),
            ])
          }
          return emptyResponse(204)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Vintage purchase')

    const deletes = await screen.findAllByRole('button', {
      name: /^Delete transaction /,
    })
    expect(deletes).toHaveLength(1)
    expect(deletes[0]).toHaveAttribute('id', 'transaction-delete-7')
    expect(deletes[0]).toHaveAccessibleName(
      'Delete transaction Old Hobby, -$88.50, 2026-08-15, Old Card',
    )
    expect(deletes[0]).toBeEnabled()
  })

  it('shows a Delete control on every row of a multi-row list', async () => {
    installFetchMock(deleteListHandler(serverOrderedTransactions()))
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const deletes = await screen.findAllByRole('button', {
      name: /^Delete transaction /,
    })
    expect(deletes).toHaveLength(3)
    expect(deletes[0]).toHaveAttribute('id', 'transaction-delete-3')
    expect(deletes[0]).toHaveAccessibleName(
      'Delete transaction Salary, +$2,500.00, 2026-09-11, Savings',
    )
    expect(deletes[1]).toHaveAttribute('id', 'transaction-delete-1')
    expect(deletes[1]).toHaveAccessibleName(
      'Delete transaction Food, -$12.50, 2026-09-10, Everyday Checking',
    )
    expect(deletes[2]).toHaveAttribute('id', 'transaction-delete-2')
    expect(deletes[2]).toHaveAccessibleName(
      'Delete transaction Food, -$45.00, 2026-09-09, Everyday Checking',
    )
  })

  it('opens a two-step confirmation naming date, signed amount, account and category and stating permanence without archiving language', async () => {
    installFetchMock(deleteListHandler(serverOrderedTransactions()))
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openDeleteFor(user, 0)

    const confirm = await screen.findByRole('button', { name: 'Delete transaction' })
    expect(confirm).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Keep transaction' })).toBeInTheDocument()
    const dialog = confirm.closest('li') as HTMLElement
    expect(within(dialog).getByText('2026-09-11')).toBeInTheDocument()
    expect(within(dialog).getByText('+$2,500.00')).toBeInTheDocument()
    expect(within(dialog).getByText('Savings')).toBeInTheDocument()
    expect(within(dialog).getByText('Salary')).toBeInTheDocument()
    expect(within(dialog).getByText(/permanent/i)).toBeInTheDocument()
    expect(within(dialog).getByText(/cannot be undone/i)).toBeInTheDocument()
    expect(within(dialog).queryByText(/archiv/i)).not.toBeInTheDocument()
    expect(dialog.textContent).not.toMatch(/recover|restor/i)
    expect(screen.getByRole('button', { name: 'Keep transaction' })).toHaveFocus()
    expect(confirm).not.toHaveFocus()
  })

  it('cancel closes the confirmation, sends no request, and returns focus to the Delete button', async () => {
    const mock = installFetchMock(deleteListHandler(serverOrderedTransactions()))
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openDeleteFor(user, 1)
    expect(await screen.findByRole('button', { name: 'Delete transaction' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Keep transaction' }))

    expect(screen.queryByRole('button', { name: 'Keep transaction' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete transaction' })).not.toBeInTheDocument()
    expect(await screen.findByText('Monthly paycheck')).toBeInTheDocument()
    expect(calls(mock, '/api/transactions/1/', 'DELETE')).toHaveLength(0)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(0)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
    const deleteButton = document.getElementById('transaction-delete-1')
    expect(deleteButton).toBeInstanceOf(HTMLButtonElement)
    expect(deleteButton).toHaveFocus()
  })

  it('confirm sends exactly one DELETE to the transaction detail URL with CSRF', async () => {
    const mock = installFetchMock(deleteListHandler(serverOrderedTransactions()))
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openDeleteFor(user, 1)
    await user.click(await screen.findByRole('button', { name: 'Delete transaction' }))

    await waitFor(() =>
      expect(calls(mock, '/api/transactions/1/', 'DELETE')).toHaveLength(1),
    )
    const [input, init] = calls(mock, '/api/transactions/1/', 'DELETE')[0]
    expect(String(input)).toBe('/api/transactions/1/')
    expect(init?.method).toBe('DELETE')
    const headers = init?.headers as Headers
    expect(headers.get('X-CSRFToken')).toBe(CSRF_TOKEN)
    expect(calls(mock, '/api/auth/csrf/')).toHaveLength(1)
  })

  it('pending announces Deleting transaction…, disables controls, and dedups same-tick double confirm', async () => {
    const pending = deferred<Response>()
    const mock = installFetchMock(
      authenticatedDeleteHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'DELETE') return pending.promise
          return jsonResponse(serverOrderedTransactions())
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openDeleteFor(user, 1)
    const confirm = await screen.findByRole('button', { name: 'Delete transaction' })
    const form = confirm.closest('li') as HTMLElement
    void form
    await act(async () => {
      fireEvent.click(confirm)
      fireEvent.click(confirm)
    })

    expect(await screen.findByRole('status')).toHaveTextContent('Deleting transaction…')
    expect(screen.getByRole('button', { name: 'Delete transaction' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Keep transaction' })).toBeDisabled()
    for (const button of screen.getAllByRole('button', { name: /^Edit transaction / })) {
      expect(button).toBeDisabled()
    }
    for (const button of screen.getAllByRole('button', { name: /^Delete transaction / })) {
      expect(button).toBeDisabled()
    }
    expect(calls(mock, '/api/transactions/1/', 'DELETE')).toHaveLength(1)

    await act(async () => {
      pending.resolve(emptyResponse(204))
    })
    expect(await screen.findByText('Transaction deleted.')).toBeInTheDocument()
    expect(calls(mock, '/api/transactions/1/', 'DELETE')).toHaveLength(1)
  })

  it('success removes only that row in place with no refetch, keeps filters, and announces Transaction deleted.', async () => {
    const rows = serverOrderedTransactions()
    const incomeRows = rows.filter(
      (row) => (row as { transaction_type: string }).transaction_type === 'income',
    )
    const mock = installFetchMock(
      authenticatedDeleteHandler({
        transactions: (url, init) => {
          if ((init?.method ?? 'GET') === 'DELETE') return emptyResponse(204)
          if (url === '/api/transactions/?transaction_type=income') {
            return jsonResponse(incomeRows)
          }
          return jsonResponse(rows)
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await chooseTypeFilter(user, 'Income')
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/?transaction_type=income')).toHaveLength(1),
    )
    const listsBefore = calls(mock, '/api/transactions/?transaction_type=income').length
    const unfilteredBefore = calls(mock, '/api/transactions/').length
    const accountsBefore = calls(mock, '/api/accounts/').length
    const categoriesBefore = calls(mock, '/api/categories/').length

    await openDeleteFor(user, 0)
    await user.click(await screen.findByRole('button', { name: 'Delete transaction' }))

    expect(await screen.findByText('Transaction deleted.')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Transaction deleted.')
    expect(
      screen.getByText('No matches for these filters. Try clearing or changing a filter.'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/No transactions yet/)).not.toBeInTheDocument()
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument()
    expect(screen.queryByText('Monthly paycheck')).not.toBeInTheDocument()
    expect(typeFilterButton('Income')).toHaveAttribute('aria-pressed', 'true')
    expect(calls(mock, '/api/transactions/?transaction_type=income')).toHaveLength(
      listsBefore,
    )
    expect(calls(mock, '/api/transactions/')).toHaveLength(unfilteredBefore)
    expect(calls(mock, '/api/accounts/')).toHaveLength(accountsBefore)
    expect(calls(mock, '/api/categories/')).toHaveLength(categoriesBefore)
    expect(calls(mock, '/api/transactions/3/', 'DELETE')).toHaveLength(1)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('focus moves to the Transactions heading after successful deletion', async () => {
    installFetchMock(deleteListHandler(serverOrderedTransactions()))
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openDeleteFor(user, 0)
    await user.click(await screen.findByRole('button', { name: 'Delete transaction' }))

    expect(await screen.findByText('Transaction deleted.')).toBeInTheDocument()
    const heading = screen.getByRole('heading', { name: 'Transactions' })
    expect(heading).toHaveFocus()
    expect(document.activeElement).not.toBe(document.body)
  })

  it('delete controls are disabled while an editor is open and edit controls are disabled while a confirmation is open', async () => {
    installFetchMock(deleteListHandler(serverOrderedTransactions()))
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    for (const button of screen.getAllByRole('button', { name: /^Delete transaction / })) {
      expect(button).toBeDisabled()
    }
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByText('Monthly paycheck')).toBeInTheDocument()
    for (const button of await screen.findAllByRole('button', { name: /^Delete transaction / })) {
      expect(button).toBeEnabled()
    }

    await openDeleteFor(user, 0)
    for (const button of screen.getAllByRole('button', { name: /^Edit transaction / })) {
      expect(button).toBeDisabled()
    }
    const otherDeletes = screen.getAllByRole('button', { name: /^Delete transaction / })
    for (const button of otherDeletes) {
      expect(button).toBeDisabled()
    }
    await user.click(screen.getByRole('button', { name: 'Keep transaction' }))
    for (const button of await screen.findAllByRole('button', { name: /^Edit transaction / })) {
      expect(button).toBeEnabled()
    }
  })

  it('filters are locked while a delete confirmation is open with the visible hint', async () => {
    const mock = installFetchMock(deleteListHandler(serverOrderedTransactions()))
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openFilters(user)
    await openDeleteFor(user, 0)

    expect(screen.getByLabelText('Account')).toBeDisabled()
    expect(screen.getByLabelText('Category')).toBeDisabled()
    for (const button of within(typeFilterGroup()).getAllByRole('button')) {
      expect(button).toBeDisabled()
    }
    expect(screen.getByLabelText('Start date')).toBeDisabled()
    expect(screen.getByLabelText('End date')).toBeDisabled()
    await openAddTransaction(user)
    expect(screen.getByRole('button', { name: 'Create transaction' })).toBeDisabled()
    await closeAddTransaction(user)
    expect(screen.getByText(/Finish or cancel your delet/i)).toBeInTheDocument()
    expect(document.querySelector('.transaction-filters')).toHaveAttribute(
      'aria-describedby',
      'transactions-filters-locked-hint',
    )
    const listsBefore = transactionRequests(mock)
    await user.selectOptions(screen.getByLabelText('Account'), '1')
    expect(screen.getByLabelText('Account')).toHaveValue('')
    fireEvent.click(typeFilterButton('Expense'))
    expect(typeFilterButton('All')).toHaveAttribute('aria-pressed', 'true')
    expect(typeFilterButton('Expense')).toHaveAttribute('aria-pressed', 'false')
    expect(transactionRequests(mock)).toBe(listsBefore)

    await user.click(screen.getByRole('button', { name: 'Keep transaction' }))
    expect(await screen.findByText('Monthly paycheck')).toBeInTheDocument()
    expect(document.getElementById('transaction-delete-3')).not.toBeNull()
    expect(screen.getByLabelText('Account')).toBeEnabled()
  })

  it.each([
    ['forbidden', 403],
    ['missing', 404],
    ['server error', 500],
  ])('preserves the confirmation and list with a safe alert on delete %s', async (_label, status) => {
    const mock = installFetchMock(
      authenticatedDeleteHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'DELETE') {
            return jsonResponse({ detail: 'Delete failed.' }, status)
          }
          return jsonResponse(serverOrderedTransactions())
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openDeleteFor(user, 1)
    await user.click(await screen.findByRole('button', { name: 'Delete transaction' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Delete failed.')
    expect(screen.getByRole('button', { name: 'Delete transaction' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Keep transaction' })).toBeEnabled()
    expect(screen.getByText('Monthly paycheck')).toBeInTheDocument()
    expect(screen.getAllByRole('listitem').length).toBeGreaterThan(0)
    expect(calls(mock, '/api/transactions/1/', 'DELETE')).toHaveLength(1)
    expect(screen.queryByText('Transaction deleted.')).not.toBeInTheDocument()
  })

  it('preserves the confirmation and list with a safe alert on delete network failure', async () => {
    const mock = installFetchMock(
      authenticatedDeleteHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'DELETE') throw new TypeError('Failed to fetch')
          return jsonResponse(serverOrderedTransactions())
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openDeleteFor(user, 1)
    await user.click(await screen.findByRole('button', { name: 'Delete transaction' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the server.')
    expect(screen.getByRole('button', { name: 'Delete transaction' })).toBeEnabled()
    expect(screen.getByText('Monthly paycheck')).toBeInTheDocument()
    expect(calls(mock, '/api/transactions/1/', 'DELETE')).toHaveLength(1)
  })

  it('clears only in-memory session and returns to login on delete 401 without logout or storage', async () => {
    const mock = installFetchMock(
      authenticatedDeleteHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'DELETE') {
            return jsonResponse(
              { detail: 'Authentication credentials were not provided.' },
              401,
            )
          }
          return jsonResponse(serverOrderedTransactions())
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openDeleteFor(user, 1)
    await user.click(await screen.findByRole('button', { name: 'Delete transaction' }))

    expect(await screen.findByLabelText('Email')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(calls(mock, '/api/transactions/1/', 'DELETE')).toHaveLength(1)
    expect(
      mock.mock.calls.some(([input]) =>
        String(input).includes('/api/auth/logout/'),
      ),
    ).toBe(false)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  // Once the transactions screen is gone, the absence of a parent callback is
  // the only observable claim left for late success/error: the destination
  // accounts screen must still render correctly with no error escaping.
  it('late delete success after navigating away leaves the accounts screen intact with no escaped update', async () => {
    const pending = deferred<Response>()
    const mock = installFetchMock(
      authenticatedDeleteHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'DELETE') return pending.promise
          return jsonResponse(serverOrderedTransactions())
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openDeleteFor(user, 1)
    await user.click(await screen.findByRole('button', { name: 'Delete transaction' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Deleting transaction…')

    const nav = await screen.findByRole('navigation', { name: 'Primary' })
    await user.click(within(nav).getByRole('link', { name: 'Accounts' }))
    expect(await screen.findByRole('heading', { name: 'Accounts' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/accounts')
    expect(screen.queryByRole('heading', { name: 'Transactions' })).not.toBeInTheDocument()

    await act(async () => {
      pending.resolve(emptyResponse(204))
    })

    expect(window.location.pathname).toBe('/accounts')
    expect(await screen.findByRole('heading', { name: 'Accounts' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText('Transaction deleted.')).not.toBeInTheDocument()
    expect(calls(mock, '/api/transactions/1/', 'DELETE')).toHaveLength(1)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  // Same observability note as above: with the screen gone, only the intact
  // destination screen and the absence of an escaped error can be observed.
  it('late delete error after navigating away leaves the accounts screen intact with no escaped alert', async () => {
    const pending = deferred<Response>()
    installFetchMock(
      authenticatedDeleteHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'DELETE') return pending.promise
          return jsonResponse(serverOrderedTransactions())
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openDeleteFor(user, 1)
    await user.click(await screen.findByRole('button', { name: 'Delete transaction' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Deleting transaction…')

    const nav = await screen.findByRole('navigation', { name: 'Primary' })
    await user.click(within(nav).getByRole('link', { name: 'Accounts' }))
    expect(await screen.findByRole('heading', { name: 'Accounts' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/accounts')

    await act(async () => {
      pending.resolve(jsonResponse({ detail: 'Server exploded.' }, 500))
    })

    expect(window.location.pathname).toBe('/accounts')
    expect(await screen.findByRole('heading', { name: 'Accounts' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText('Transaction deleted.')).not.toBeInTheDocument()
  })

  it('late delete 401 after navigating away stays on accounts without logout or storage writes', async () => {
    const pending = deferred<Response>()
    const mock = installFetchMock(
      authenticatedDeleteHandler({
        transactions: (_url, init) => {
          if ((init?.method ?? 'GET') === 'DELETE') return pending.promise
          return jsonResponse(serverOrderedTransactions())
        },
      }),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openDeleteFor(user, 1)
    await user.click(await screen.findByRole('button', { name: 'Delete transaction' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Deleting transaction…')

    const nav = await screen.findByRole('navigation', { name: 'Primary' })
    await user.click(within(nav).getByRole('link', { name: 'Accounts' }))
    expect(await screen.findByRole('heading', { name: 'Accounts' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/accounts')

    await act(async () => {
      pending.resolve(
        jsonResponse(
          { detail: 'Authentication credentials were not provided.' },
          401,
        ),
      )
    })

    expect(window.location.pathname).toBe('/accounts')
    expect(await screen.findByRole('heading', { name: 'Accounts' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Email')).not.toBeInTheDocument()
    expect(
      mock.mock.calls.some(([input]) =>
        String(input).includes('/api/auth/logout/'),
      ),
    ).toBe(false)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('shows the filtered no-matches empty state after deleting the last matching row', async () => {
    const row = transactionFixture({
      id: 1,
      account: 1,
      category: 2,
      transaction_type: 'expense',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Groceries',
    })
    const mock = installFetchMock(deleteListHandler([row]))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await chooseTypeFilter(user, 'Expense')
    await waitFor(() =>
      expect(calls(mock, '/api/transactions/?transaction_type=expense')).toHaveLength(1),
    )
    expect(await screen.findByText('Groceries')).toBeInTheDocument()

    await openDeleteFor(user, 0)
    await user.click(await screen.findByRole('button', { name: 'Delete transaction' }))

    expect(await screen.findByText('Transaction deleted.')).toBeInTheDocument()
    expect(
      screen.getByText('No matches for these filters. Try clearing or changing a filter.'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/No transactions yet/)).not.toBeInTheDocument()
    expect(typeFilterButton('Expense')).toHaveAttribute('aria-pressed', 'true')
    expect(calls(mock, '/api/transactions/1/', 'DELETE')).toHaveLength(1)
  })

  it('shows the unfiltered empty state after deleting the last transaction', async () => {
    const row = transactionFixture({
      id: 1,
      account: 1,
      category: 2,
      transaction_type: 'expense',
      amount: '12.50',
      date: '2026-09-10',
      note: 'Groceries',
    })
    const mock = installFetchMock(deleteListHandler([row]))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openDeleteFor(user, 0)
    await user.click(await screen.findByRole('button', { name: 'Delete transaction' }))

    expect(await screen.findByText('Transaction deleted.')).toBeInTheDocument()
    expect(screen.getByText(/No transactions yet/)).toBeInTheDocument()
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument()
    expect(calls(mock, '/api/transactions/1/', 'DELETE')).toHaveLength(1)
  })
})

describe('transaction deletion confirmation safety', () => {
  it('moves focus to the safe Keep action when the confirmation opens', async () => {
    installFetchMock(deleteListHandler(serverOrderedTransactions()))
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openDeleteFor(user, 0)

    const keep = await screen.findByRole('button', { name: 'Keep transaction' })
    expect(keep).toHaveFocus()
    expect(
      screen.getByRole('button', { name: 'Delete transaction' }),
    ).not.toHaveFocus()
  })

  it('places the safe action before the destructive action in document order', async () => {
    installFetchMock(deleteListHandler(serverOrderedTransactions()))
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openDeleteFor(user, 0)

    const keep = await screen.findByRole('button', { name: 'Keep transaction' })
    const confirm = screen.getByRole('button', { name: 'Delete transaction' })
    expect(
      keep.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('gives the destructive action the distinct destructive class while the safe action stays primary', async () => {
    installFetchMock(deleteListHandler(serverOrderedTransactions()))
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openDeleteFor(user, 0)

    const keep = await screen.findByRole('button', { name: 'Keep transaction' })
    const confirm = screen.getByRole('button', { name: 'Delete transaction' })
    expect(confirm.classList.contains('btn-danger')).toBe(true)
    expect(keep.classList.contains('btn')).toBe(true)
    expect(keep.classList.contains('btn-danger')).toBe(false)
  })

  it('labels the confirmation as a group and links the permanence warning to the destructive action', async () => {
    installFetchMock(deleteListHandler(serverOrderedTransactions()))
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openDeleteFor(user, 0)

    const confirm = await screen.findByRole('button', { name: 'Delete transaction' })
    const group = await screen.findByRole('group', {
      name: 'Delete transaction Salary, +$2,500.00, 2026-09-11, Savings confirmation',
    })
    expect(group).toContainElement(confirm)
    expect(within(group).getByText(/permanent/i)).toBeInTheDocument()
    const describedBy = confirm.getAttribute('aria-describedby') ?? ''
    expect(describedBy).not.toBe('')
    const warning = document.getElementById(describedBy)
    expect(warning).not.toBeNull()
    expect(warning).toHaveTextContent(/permanent/i)
    expect(warning).toHaveTextContent(/cannot be undone/i)
  })
})

describe('transactions result summary', () => {
  it('shows the exact count, money in, and money out for the loaded rows', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse(serverOrderedTransactions()),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    await screen.findByText('Monthly paycheck')
    expect(screen.getByText('3 transactions shown')).toBeInTheDocument()
    expect(screen.getByText('Money in $2,500.00')).toBeInTheDocument()
    expect(screen.getByText('Money out $57.50')).toBeInTheDocument()
    expect(screen.getByText('Money in $2,500.00')).toHaveClass(
      'transactions-summary-money-in',
    )
    expect(screen.getByText('Money out $57.50')).toHaveClass(
      'transactions-summary-money-out',
    )
  })

  it('excludes pending and still-importing rows from money figures but keeps them in the count', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            transactionFixture({
              id: 1,
              account: 1,
              category: 1,
              transaction_type: 'income',
              amount: '100.00',
              date: '2026-09-10',
              note: 'Settled income',
            }),
            plaidTransactionFixture({
              id: 2,
              category: 2,
              amount: '50.00',
              date: '2026-09-09',
              note: 'Pending row',
              is_pending: true,
            }),
            plaidTransactionFixture({
              id: 3,
              category: 2,
              amount: '25.00',
              date: '2026-09-08',
              note: 'Importing row',
              is_pending_initial_import: true,
            }),
          ]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    await screen.findByText('Settled income')
    expect(screen.getByText('3 transactions shown')).toBeInTheDocument()
    expect(screen.getByText('Money in $100.00')).toBeInTheDocument()
    expect(screen.getByText('Money out $0.00')).toBeInTheDocument()
    expect(screen.queryByText('Money out $75.00')).not.toBeInTheDocument()
    // A zero figure stays neutral; only an actual settled outflow turns red.
    expect(document.querySelector('.transactions-summary-money-in')).not.toBeNull()
    expect(document.querySelector('.transactions-summary-money-out')).toBeNull()
  })

  it('explains which amounts count on demand even when every row is settled', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse(serverOrderedTransactions()),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    await screen.findByText('Monthly paycheck')
    const info = screen.getByRole('button', { name: 'How totals work' })
    expect(info).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(info)
    expect(info).toHaveAttribute('aria-expanded', 'true')
    expect(
      screen.getByText(
        'Totals include settled transfers and exclude pending and importing activity. Plans stay out of totals until you mark them as posted. Refunds count as money in here. Dashboard, Cash Flow, and budgets exclude transfers and subtract refunds from spending.',
      ),
    ).toBeVisible()
  })

  it('sums large money values exactly without floating-point drift', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            transactionFixture({
              id: 1,
              account: 2,
              category: 1,
              transaction_type: 'income',
              amount: '9999999999.99',
              date: '2026-09-10',
              note: 'Huge income',
            }),
            transactionFixture({
              id: 2,
              account: 1,
              category: 1,
              transaction_type: 'income',
              amount: '0.01',
              date: '2026-09-09',
              note: 'Cent income',
            }),
            transactionFixture({
              id: 3,
              account: 1,
              category: 2,
              amount: '0.10',
              date: '2026-09-08',
              note: 'Dime',
            }),
            transactionFixture({
              id: 4,
              account: 1,
              category: 2,
              amount: '0.20',
              date: '2026-09-07',
              note: 'Two dimes',
            }),
          ]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    await screen.findByText('Huge income')
    expect(
      screen.getByText('Money in $10,000,000,000.00'),
    ).toBeInTheDocument()
    expect(screen.getByText('Money out $0.30')).toBeInTheDocument()
  })

  it('excludes rows on accounts still importing history from money figures even when their own flags are clear', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            transactionFixture({
              id: 1,
              account: 1,
              category: 1,
              transaction_type: 'income',
              amount: '100.00',
              date: '2026-09-10',
              note: 'Settled income',
            }),
            transactionFixture({
              id: 2,
              account: 2,
              category: 2,
              amount: '50.00',
              date: '2026-09-09',
              note: 'Manual on importing account',
            }),
            transactionFixture({
              id: 3,
              account: 2,
              category: 1,
              transaction_type: 'income',
              amount: '25.00',
              date: '2026-09-08',
              note: 'Income on importing account',
            }),
          ]),
        {
          accounts: [
            accountFixture({ id: 1, name: 'Everyday Checking' }),
            accountFixture({ id: 2, name: 'Savings', sync_pending: true }),
          ],
          categories: defaultCategories(),
        },
      ),
    )
    renderApp('/transactions')

    await screen.findByText('Settled income')
    expect(screen.getByText('3 transactions shown')).toBeInTheDocument()
    expect(screen.getByText('Money in $100.00')).toBeInTheDocument()
    expect(screen.getByText('Money out $0.00')).toBeInTheDocument()
    expect(screen.queryByText('Money out $50.00')).not.toBeInTheDocument()
    expect(screen.getByText('In $100.00 · Out $0.00')).toBeInTheDocument()
  })

  it('uses the exact scoped identity and title classes the CSS targets', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse([transactionFixture({ id: 1, note: 'Groceries' })]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    await screen.findByText('Groceries')
    const identity = document.querySelector('.transactions-identity')
    expect(identity).not.toBeNull()
    const title = document.querySelector('.transactions-title')
    expect(title).not.toBeNull()
    expect(title?.textContent).toBe('Groceries')
    expect(identity?.contains(title)).toBe(true)
    const meta = document.querySelector('.transaction-meta')
    expect(meta).not.toBeNull()
    expect(within(meta as HTMLElement).getByText('Salary')).toBeInTheDocument()
  })

  it('does not paint zero money in with the positive class', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            transactionFixture({
              id: 1,
              account: 1,
              category: 2,
              amount: '12.50',
              date: '2026-09-10',
              note: '',
            }),
            transactionFixture({
              id: 2,
              account: 1,
              category: 2,
              amount: '45.00',
              date: '2026-09-09',
              note: '',
            }),
          ]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    await screen.findByText('-$12.50')
    expect(document.querySelector('.transactions-summary-money-in')).toBeNull()
  })

  it('paints positive money in with the positive class', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            transactionFixture({
              id: 1,
              account: 2,
              category: 1,
              transaction_type: 'income',
              amount: '100.00',
              date: '2026-09-10',
              note: 'Income row',
            }),
          ]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    await screen.findByText('+$100.00')
    const moneyIn = document.querySelector('.transactions-summary-money-in')
    expect(moneyIn).not.toBeNull()
    expect(moneyIn?.textContent).toBe('Money in $100.00')
  })
})

describe('transactions month grouping', () => {
  it('renders one month heading per group in the order the server returned the rows', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            transactionFixture({
              id: 1,
              account: 1,
              category: 2,
              amount: '10.00',
              date: '2026-09-11',
              note: 'September one',
            }),
            transactionFixture({
              id: 2,
              account: 1,
              category: 2,
              amount: '20.00',
              date: '2026-09-10',
              note: 'September two',
            }),
            transactionFixture({
              id: 3,
              account: 1,
              category: 2,
              amount: '30.00',
              date: '2026-08-15',
              note: 'August one',
            }),
            transactionFixture({
              id: 4,
              account: 2,
              category: 1,
              transaction_type: 'income',
              amount: '40.00',
              date: '2026-07-01',
              note: 'July one',
            }),
          ]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    await screen.findByText('September one')
    const list = document.querySelector('.transaction-list') as HTMLElement
    expect(
      within(list)
        .getAllByRole('heading')
        .map((heading) => heading.textContent),
    ).toEqual(['September 2026', 'August 2026', 'July 2026'])
    const items = screen.getAllByRole('listitem')
    expect(items).toHaveLength(4)
    expect(items[0]).toHaveTextContent('September one')
    expect(items[1]).toHaveTextContent('September two')
    expect(items[2]).toHaveTextContent('August one')
    expect(items[3]).toHaveTextContent('July one')
  })

  it('shows each month subtotal as the exact settled sum for that group', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            transactionFixture({
              id: 1,
              account: 2,
              category: 1,
              transaction_type: 'income',
              amount: '2500.00',
              date: '2026-09-11',
              note: 'Paycheck',
            }),
            transactionFixture({
              id: 2,
              account: 1,
              category: 2,
              amount: '12.50',
              date: '2026-09-10',
              note: 'Groceries',
            }),
            transactionFixture({
              id: 3,
              account: 1,
              category: 2,
              amount: '45.00',
              date: '2026-09-09',
              note: 'Dinner',
            }),
            transactionFixture({
              id: 4,
              account: 1,
              category: 3,
              amount: '88.50',
              date: '2026-08-15',
              note: 'Vintage',
            }),
          ]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    await screen.findByText('Paycheck')
    expect(screen.getByText('In $2,500.00 · Out $57.50')).toBeInTheDocument()
    expect(screen.getAllByText('In $2,500.00 · Out $57.50')).toHaveLength(1)
    expect(screen.getByText('In $0.00 · Out $88.50')).toBeInTheDocument()
  })

  it('never lets a single-transaction month subtotal collide with the row own signed amount', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            transactionFixture({
              id: 1,
              account: 1,
              category: 2,
              amount: '45.00',
              date: '2026-09-10',
              note: '',
            }),
          ]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    expect(await screen.findByText('-$45.00')).toBeInTheDocument()
    expect(screen.getAllByText('-$45.00')).toHaveLength(1)
    expect(screen.getByText('In $0.00 · Out $45.00')).toBeInTheDocument()
  })

  it('renders non-adjacent runs of the same month as separate groups without reordering', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            transactionFixture({
              id: 1,
              account: 2,
              category: 1,
              transaction_type: 'income',
              amount: '100.00',
              date: '2026-09-11',
              note: 'Sept first',
            }),
            transactionFixture({
              id: 2,
              account: 1,
              category: 2,
              amount: '50.00',
              date: '2026-08-15',
              note: 'August row',
            }),
            transactionFixture({
              id: 3,
              account: 1,
              category: 2,
              amount: '25.00',
              date: '2026-09-10',
              note: 'Sept second',
            }),
          ]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    await screen.findByText('Sept first')
    expect(
      screen.getAllByRole('heading', { name: 'September 2026' }),
    ).toHaveLength(2)
    expect(screen.getByText('In $100.00 · Out $0.00')).toBeInTheDocument()
    expect(screen.getByText('In $0.00 · Out $25.00')).toBeInTheDocument()
    const items = screen.getAllByRole('listitem')
    expect(items).toHaveLength(3)
    expect(items[0]).toHaveTextContent('Sept first')
    expect(items[1]).toHaveTextContent('August row')
    expect(items[2]).toHaveTextContent('Sept second')
  })

  it('keeps exactly one listitem per transaction with grouping in place and none for headers or subtotals', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            transactionFixture({
              id: 1,
              account: 1,
              category: 2,
              amount: '12.50',
              date: '2026-09-10',
              note: 'Groceries',
            }),
            transactionFixture({
              id: 3,
              account: 2,
              category: 1,
              transaction_type: 'income',
              amount: '2500.00',
              date: '2026-09-11',
              note: 'Paycheck',
            }),
            transactionFixture({
              id: 2,
              account: 1,
              category: 3,
              amount: '88.50',
              date: '2026-08-15',
              note: 'Vintage',
            }),
          ]),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')

    await screen.findByText('Paycheck')
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    const months = document.querySelectorAll('.transactions-month')
    expect(months).toHaveLength(2)
    expect(
      within(months[0] as HTMLElement).getAllByRole('listitem'),
    ).toHaveLength(2)
    expect(
      within(months[1] as HTMLElement).getAllByRole('listitem'),
    ).toHaveLength(1)
  })
})

describe('transactions filter clearing', () => {
  it('Clear all filters resets every control and issues a single unfiltered request', async () => {
    const mock = installFetchMock(
      authenticatedTransactionsHandler(
        (url) => {
          if (
            url ===
            '/api/transactions/?account=2&category=3&transaction_type=income&start_date=2026-09-01&end_date=2026-09-30'
          ) {
            return jsonResponse([])
          }
          return jsonResponse(serverOrderedTransactions())
        },
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    const user = userEvent.setup()
    await openFilters(user)
    await user.selectOptions(screen.getByLabelText('Account'), '2')
    await user.selectOptions(screen.getByLabelText('Category'), '3')
    await chooseTypeFilter(user, 'Income')
    fireEvent.change(screen.getByLabelText('Start date'), {
      target: { value: '2026-09-01' },
    })
    fireEvent.change(screen.getByLabelText('End date'), {
      target: { value: '2026-09-30' },
    })
    await waitFor(() =>
      expect(
        calls(
          mock,
          '/api/transactions/?account=2&category=3&transaction_type=income&start_date=2026-09-01&end_date=2026-09-30',
        ),
      ).toHaveLength(1),
    )

    const unfilteredBefore = calls(mock, '/api/transactions/').length
    await user.click(screen.getByRole('button', { name: 'Clear all filters' }))

    await waitFor(() =>
      expect(calls(mock, '/api/transactions/')).toHaveLength(unfilteredBefore + 1),
    )
    expect(screen.getByLabelText('Account')).toHaveValue('')
    expect(screen.getByLabelText('Category')).toHaveValue('')
    expect(typeFilterButton('All')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('Start date')).toHaveValue('')
    expect(screen.getByLabelText('End date')).toHaveValue('')
    expect(
      calls(
        mock,
        '/api/transactions/?account=2&category=3&transaction_type=income&start_date=2026-09-01&end_date=2026-09-30',
      ),
    ).toHaveLength(1)
    expect(
      screen.queryByRole('button', { name: 'Clear all filters' }),
    ).not.toBeInTheDocument()
  })

  it('shows the clear control only while a filter is active', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse(serverOrderedTransactions()),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')

    expect(
      screen.queryByRole('button', { name: 'Clear all filters' }),
    ).not.toBeInTheDocument()

    const user = userEvent.setup()
    await openFilters(user)
    await user.selectOptions(screen.getByLabelText('Account'), '2')
    expect(
      await screen.findByRole('button', { name: 'Clear all filters' }),
    ).toBeInTheDocument()
  })
})

describe('transactions empty state distinction', () => {
  it('keeps the no-matches state distinct from the no-transactions state', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(() => jsonResponse([])),
    )
    renderApp('/transactions')
    expect(await screen.findByText(/No transactions yet/)).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Clear all filters' }),
    ).not.toBeInTheDocument()

    const user = userEvent.setup()
    await chooseTypeFilter(user, 'Expense')

    expect(
      await screen.findByText(/No matches for these filters/),
    ).toBeInTheDocument()
    expect(screen.queryByText(/No transactions yet/)).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Clear all filters' }),
    ).toBeInTheDocument()
  })
})

describe('transaction action accessible names', () => {
  it('names each row action with the visible category, exact signed amount, date, and resolved account, falling back honestly when metadata is missing', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(
        () =>
          jsonResponse([
            transactionFixture({
              id: 1,
              account: 1,
              category: 2,
              transaction_type: 'expense',
              amount: '9999999999.99',
              date: '2026-09-10',
              note: 'Large',
            }),
            transactionFixture({
              id: 2,
              account: 99,
              category: 98,
              transaction_type: 'income',
              amount: '5.00',
              date: '2026-09-11',
              note: 'Mystery',
            }),
          ]),
        {
          accounts: [
            accountFixture({ id: 1, name: '"Everyday Checking"' }),
          ],
          categories: [
            categoryFixture({ id: 2, name: '"Food"', category_type: 'expense' }),
          ],
        },
      ),
    )
    renderApp('/transactions')

    const edit = await screen.findByRole('button', {
      name: 'Edit transaction "Food", -$9,999,999,999.99, 2026-09-10, "Everyday Checking"',
    })
    expect(edit).toHaveAttribute('id', 'transaction-edit-1')
    const remove = screen.getByRole('button', {
      name: 'Delete transaction "Food", -$9,999,999,999.99, 2026-09-10, "Everyday Checking"',
    })
    expect(remove).toHaveAttribute('id', 'transaction-delete-1')

    const fallback = screen.getByRole('button', {
      name: 'Edit transaction Uncategorized, +$5.00, 2026-09-11',
    })
    expect(fallback).toHaveAttribute('id', 'transaction-edit-2')
    const fallbackRow = fallback.closest('li')
    expect(fallbackRow).not.toBeNull()
    expect(
      within(fallbackRow as HTMLElement).getByText('Uncategorized'),
    ).toBeInTheDocument()
  })

  it('resolves a duplicated-looking record label to the correct second row native action on cancel without mutating', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Same one',
      }),
      transactionFixture({
        id: 2,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Same two',
      }),
    ]
    const mock = installFetchMock(deleteListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Same two')

    const user = userEvent.setup()
    const secondDelete = document.getElementById('transaction-delete-2')
    expect(secondDelete).toBeInstanceOf(HTMLButtonElement)
    await user.click(secondDelete as HTMLButtonElement)
    expect(
      await screen.findByRole('button', { name: 'Delete transaction' }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Keep transaction' }))

    expect(calls(mock, '/api/transactions/2/', 'DELETE')).toHaveLength(0)
    expect(document.getElementById('transaction-delete-2')).toHaveFocus()
  })
})

function installDownloadCapture() {
  const blobs: Blob[] = []
  const createObjectURL = vi.fn((blob: Blob | MediaSource) => {
    blobs.push(blob as Blob)
    return `blob:mohr-${blobs.length}`
  })
  const revokeObjectURL = vi.fn()
  class CapturedUrl extends URL {}
  Object.assign(CapturedUrl, { createObjectURL, revokeObjectURL })
  vi.stubGlobal('URL', CapturedUrl)
  return {
    blobs,
    createObjectURL,
    revokeObjectURL,
    async readBytes(blob: Blob): Promise<Uint8Array> {
      return await new Promise<Uint8Array>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () =>
          resolve(new Uint8Array(reader.result as ArrayBuffer))
        reader.onerror = () => reject(reader.error)
        reader.readAsArrayBuffer(blob)
      })
    },
    async readText(blob: Blob): Promise<string> {
      return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsText(blob)
      })
    },
  }
}

describe('transactions CSV export', () => {
  function exportButton(): HTMLElement {
    return screen.getByRole('button', { name: 'Export CSV' })
  }

  it('CSV export downloads the shown rows in order with the exact header, filename, and a deferred revoke', async () => {
    const download = installDownloadCapture()
    const mock = installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse(serverOrderedTransactions()),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    const clicks: HTMLAnchorElement[] = []
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        clicks.push(this)
        // The object URL must still be alive while the native click runs; the
        // revoke is deferred to a later task.
        expect(download.revokeObjectURL).not.toHaveBeenCalled()
      })
    try {
      renderApp('/transactions')
      await screen.findByText('Monthly paycheck')

      const user = userEvent.setup()
      await user.click(exportButton())

      expect(download.createObjectURL).toHaveBeenCalledTimes(1)
      const blob = download.blobs[0]
      expect(blob.type).toBe('text/csv;charset=utf-8')
      expect(clicks).toHaveLength(1)
      expect(clicks[0].download).toBe('mohr-transactions.csv')
      expect(clicks[0].href).toContain('blob:mohr-1')
      expect(clicks[0].isConnected).toBe(false)

      const expected =
        '\uFEFF"Date","Type","Amount (USD)","Account","Category","Note","Bank description","Source","Planned","Pending","Transaction import pending","Account import pending","Transfer","Refund category"\r\n' +
        '"2026-09-11","income","2500.00","Savings","Salary","Monthly paycheck","","manual","no","no","no","no","no",""\r\n' +
        '"2026-09-10","expense","12.50","Everyday Checking","Food","","","manual","no","no","no","no","no",""\r\n' +
        '"2026-09-09","expense","45.00","Everyday Checking","Food","Dinner","","manual","no","no","no","no","no",""\r\n'
      const bytes = await download.readBytes(blob)
      expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf])
      expect(
        new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes),
      ).toBe(expected)

      await waitFor(() =>
        expect(download.revokeObjectURL).toHaveBeenCalledWith('blob:mohr-1'),
      )

      expect(transactionRequests(mock)).toBe(1)
      expect(calls(mock, '/api/accounts/')).toHaveLength(1)
      expect(calls(mock, '/api/categories/')).toHaveLength(1)
    } finally {
      clickSpy.mockRestore()
    }
  })

  it('blocks CSV export for an unapplied search and downloads only the matching result', async () => {
    const download = installDownloadCapture()
    const mock = installFetchMock(searchAwareHandler(searchableRows()))
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    try {
      renderApp('/transactions')
      await screen.findByText('Weekly groceries run')
      const user = userEvent.setup()
      const search = screen.getByLabelText('Search')
      const button = exportButton()
      const initialCalls = mock.mock.calls.length

      await user.type(search, '  ')
      expect(button).toBeEnabled()
      await user.type(search, 'roasters  ')
      expect(button).toBeDisabled()
      expect(button).toHaveAccessibleDescription(/Apply your search before exporting/)
      expect(mock.mock.calls).toHaveLength(initialCalls)

      await user.keyboard('{Enter}')
      await waitFor(() => expect(screen.queryByText('Weekly groceries run')).not.toBeInTheDocument())
      expect(screen.getByText('Corner Coffee Roasters')).toHaveClass('transactions-title')
      expect(button).toBeEnabled()
      const beforeDownload = mock.mock.calls.length
      await user.click(button)
      expect(download.blobs).toHaveLength(1)
      const lines = (await download.readText(download.blobs[0])).trimEnd().split('\r\n')
      expect(lines).toHaveLength(2) // Header and the one matching bank description.
      expect(lines[1]).toContain('"Corner Coffee Roasters"')
      expect(mock.mock.calls).toHaveLength(beforeDownload)

      await user.clear(search)
      expect(button).toBeDisabled()
      await user.type(search, 'roasters')
      expect(button).toBeEnabled()
    } finally {
      click.mockRestore()
    }
  })

  it('CSV export honors the selected account filter after a delayed response and is disabled while the refresh is in flight', async () => {
    const download = installDownloadCapture()
    const filtered = deferred<Response>()
    installFetchMock(
      authenticatedTransactionsHandler(
        (url) => {
          if (url === '/api/transactions/?account=2') return filtered.promise
          return jsonResponse(serverOrderedTransactions())
        },
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {})
    try {
      renderApp('/transactions')
      await screen.findByText('Monthly paycheck')

      const user = userEvent.setup()
      await openFilters(user)
      await user.selectOptions(screen.getByLabelText('Account'), '2')

      expect(exportButton()).toBeDisabled()
      expect(download.createObjectURL).not.toHaveBeenCalled()

      await act(async () => {
        filtered.resolve(
          jsonResponse([
            transactionFixture({
              id: 9,
              account: 2,
              category: 1,
              transaction_type: 'income',
              amount: '2500.00',
              date: '2026-09-11',
              note: 'Filtered paycheck',
            }),
          ]),
        )
      })
      expect(await screen.findByText('Filtered paycheck')).toBeInTheDocument()
      expect(exportButton()).toBeEnabled()

      await user.click(exportButton())
      const text = await download.readText(download.blobs[0])
      expect(text).toContain('"Filtered paycheck"')
      expect(text).not.toContain('Dinner')
      expect(text).not.toContain('"Monthly paycheck"')
    } finally {
      clickSpy.mockRestore()
    }
  })

  it('CSV export is disabled during initial load', async () => {
    const loading = deferred<Response>()
    installFetchMock(authenticatedTransactionsHandler(() => loading.promise))
    renderApp('/transactions')
    expect(
      await screen.findByText('Loading your transactions…'),
    ).toBeInTheDocument()
    expect(exportButton()).toBeDisabled()
  })

  it('CSV export is disabled when there are no results', async () => {
    installFetchMock(authenticatedTransactionsHandler(() => jsonResponse([])))
    renderApp('/transactions')
    expect(await screen.findByText(/No transactions yet/)).toBeInTheDocument()
    expect(exportButton()).toBeDisabled()
  })

  it('CSV export is disabled after a list error', async () => {
    installFetchMock(
      authenticatedTransactionsHandler(() =>
        jsonResponse({ detail: 'Server exploded.' }, 500),
      ),
    )
    renderApp('/transactions')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Server exploded.',
    )
    expect(exportButton()).toBeDisabled()
  })

  it('CSV export is disabled while an edit form is open', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Groceries',
      }),
    ]
    installFetchMock(editListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openEditorFor(user, 0)
    expect(exportButton()).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await screen.findByRole('button', { name: /^Edit transaction / })
    expect(exportButton()).toBeEnabled()
  })

  it('CSV export is disabled while a delete confirmation is open', async () => {
    const rows = [
      transactionFixture({
        id: 1,
        account: 1,
        category: 2,
        transaction_type: 'expense',
        amount: '12.50',
        date: '2026-09-10',
        note: 'Groceries',
      }),
    ]
    installFetchMock(deleteListHandler(rows))
    renderApp('/transactions')
    await screen.findByText('Groceries')

    const user = userEvent.setup()
    await openDeleteFor(user, 0)
    expect(exportButton()).toBeDisabled()
  })

  it('CSV export is disabled for a reversed date draft and never creates a file', async () => {
    const download = installDownloadCapture()
    installFetchMock(
      authenticatedTransactionsHandler(
        (url) => {
          if (url === '/api/transactions/?start_date=2026-09-30') {
            return jsonResponse([
              transactionFixture({
                id: 11,
                account: 1,
                category: 2,
                transaction_type: 'expense',
                amount: '77.00',
                date: '2026-09-30',
                note: 'After September start',
              }),
            ])
          }
          return jsonResponse(serverOrderedTransactions())
        },
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    renderApp('/transactions')
    await screen.findByText('Monthly paycheck')
    expect(exportButton()).toBeEnabled()

    await openFilters()
    fireEvent.change(screen.getByLabelText('Start date'), {
      target: { value: '2026-09-30' },
    })
    expect(await screen.findByText('After September start')).toBeInTheDocument()
    expect(exportButton()).toBeEnabled()

    fireEvent.change(screen.getByLabelText('End date'), {
      target: { value: '2026-09-01' },
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Start date must not be after end date.',
    )
    expect(exportButton()).toBeDisabled()
    fireEvent.click(exportButton())
    expect(download.createObjectURL).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('End date'), {
      target: { value: '2026-10-01' },
    })
    await waitFor(() => expect(exportButton()).toBeEnabled())
  })

  it('CSV export shows a fixed alert and creates no file when the object URL cannot be created', async () => {
    const createObjectURL = vi.fn(() => {
      throw new Error('object URL unavailable')
    })
    class FailingUrl extends URL {}
    Object.assign(FailingUrl, {
      createObjectURL,
      revokeObjectURL: vi.fn(),
    })
    vi.stubGlobal('URL', FailingUrl)
    installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse(serverOrderedTransactions()),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {})
    try {
      renderApp('/transactions')
      await screen.findByText('Monthly paycheck')

      const user = userEvent.setup()
      await user.click(exportButton())

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('Could not prepare the CSV download.')
      expect(alert).not.toHaveTextContent('object URL unavailable')
      expect(clickSpy).not.toHaveBeenCalled()
      expect(document.querySelector('a[download]')).toBeNull()
    } finally {
      clickSpy.mockRestore()
    }
  })

  it('CSV export cleans up the anchor and defers the revoke when the native click fails', async () => {
    const download = installDownloadCapture()
    installFetchMock(
      authenticatedTransactionsHandler(
        () => jsonResponse(serverOrderedTransactions()),
        { accounts: defaultAccounts(), categories: defaultCategories() },
      ),
    )
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {
        throw new Error('click blocked')
      })
    try {
      renderApp('/transactions')
      await screen.findByText('Monthly paycheck')

      const user = userEvent.setup()
      await user.click(exportButton())

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Could not prepare the CSV download.',
      )
      expect(document.querySelector('a[download]')).toBeNull()
      await waitFor(() =>
        expect(download.revokeObjectURL).toHaveBeenCalledWith('blob:mohr-1'),
      )
    } finally {
      clickSpy.mockRestore()
    }
  })
})
