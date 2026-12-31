import { isValidBudgetMonth } from '../format/month'
import { reportingDate } from '../format/reporting'
import { writeCollection } from './collections'
import { DemoError } from './model'
import { matchedPayments, writePayment } from './payments'
import { paymentHistory, planningSnapshot, seedPlanning, writeBill, writeDismissal, writePlan } from './planning'
import {
  demoAccounts, demoBudgets, demoCashFlow, demoDashboard, demoTransactions, demoTrend,
} from './reports'
import { seedDemo } from './seed'
import { writeTransaction } from './transactions'

// Loaded only in /demo. Each document gets its own ledger with no persistence.
const opened = reportingDate()
const ledger = seedDemo(opened)
const planning = seedPlanning(opened)

function json(value: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(value), {
    status, headers: { 'Content-Type': 'application/json', ...headers },
  })
}

function unavailable(): never {
  throw new DemoError('This action is unavailable in the demo.', undefined, 404)
}

const dismissalPath = /^\/api\/planning\/dismissals\/(\d+)\/$/
const paymentPath = /^\/api\/planning\/bills\/(\d+)\/payments\/(\d+)\/$/

function read(path: string, query: URLSearchParams, today: string, headers?: HeadersInit) {
  if (dismissalPath.test(path) || paymentPath.test(path)) throw new DemoError('Method not allowed.', undefined, 405)
  switch (path) {
    case '/api/auth/me/':
      return json({ id: 1, email: 'demo@mohr.example' })
    case '/api/plaid/configuration/':
      return json({ environment: 'sandbox', can_connect: false, item_limit: null })
    case '/api/plaid/connections/':
      return json([])
    case '/api/accounts/':
      return json(demoAccounts(ledger))
    case '/api/categories/':
      return json(ledger.categories)
    case '/api/budgets/':
      return json(demoBudgets(ledger))
    case '/api/transactions/':
      return json(demoTransactions(ledger, query))
    case '/api/planning/': {
      const snapshot = planningSnapshot(ledger, planning)
      if (new Headers(headers).get('X-Mohr-Payments') === '1') {
        snapshot.payments = matchedPayments(ledger, planning, today)
      }
      return json(snapshot)
    }
    case '/api/planning/history/':
      return json(paymentHistory(ledger, planning, today))
    case '/api/dashboard/summary/': {
      const month = today.slice(0, 7)
      return json(demoDashboard(ledger, month), 200, { 'X-Mohr-Reporting-Month': month })
    }
    case '/api/dashboard/trend/':
    case '/api/cash-flow/summary/': {
      const month = query.get('month')
      if (!month || !isValidBudgetMonth(month)) throw new DemoError('Invalid month.')
      return path === '/api/dashboard/trend/'
        ? json({ months: demoTrend(ledger, month) })
        : json(demoCashFlow(ledger, month))
    }
    default:
      return unavailable()
  }
}

function fields(body: RequestInit['body']): Record<string, unknown> {
  if (typeof body === 'string') {
    const value: unknown = JSON.parse(body)
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, unknown>
    }
  }
  throw new DemoError('Invalid data.')
}

function write(path: string, method: string, body: RequestInit['body'], today: string) {
  const payment = paymentPath.exec(path)
  if (payment) {
    if (method !== 'PUT') throw new DemoError('Method not allowed.', undefined, 405)
    writePayment(ledger, planning, today, Number(payment[1]), Number(payment[2]), fields(body))
    return new Response(null, { status: 204 })
  }
  if (path === '/api/planning/history/') throw new DemoError('Method not allowed.', undefined, 405)
  const dismissal = dismissalPath.exec(path)
  if (dismissal) {
    if (method !== 'POST' && method !== 'DELETE') throw new DemoError('Method not allowed.', undefined, 405)
    writeDismissal(ledger, planning, method, Number(dismissal[1]), today)
    return new Response(null, { status: 204 })
  }
  if (path === '/api/planning/plan/') {
    if (method !== 'PUT' && method !== 'DELETE') throw new DemoError('Method not allowed.', undefined, 405)
    const plan = writePlan(ledger, planning, method, fields(body))
    return plan ? json(plan) : new Response(null, { status: 204 })
  }
  const match = /^\/api\/([a-z]+|planning\/bills)\/(?:(\d+)\/)?$/.exec(path)
  if (!match) return unavailable()
  const resource = match[1]
  const id = match[2] ? Number(match[2]) : null
  if (resource !== 'accounts' && resource !== 'categories' &&
      resource !== 'budgets' && resource !== 'transactions' && resource !== 'planning/bills') {
    return unavailable()
  }
  if ((method !== 'POST' && method !== 'PATCH' && method !== 'DELETE') ||
      (method === 'POST') !== (id === null)) {
    throw new DemoError('Method not allowed.', undefined, 405)
  }

  const data = method === 'DELETE' ? {} : fields(body)
  const status = method === 'POST' ? 201 : 200
  if (resource === 'transactions') {
    const wasPlanned = id !== null && ledger.transactions.find(row => row.id === id)?.is_planned
    const entry = writeTransaction(ledger, method, id, data, today)
    if (entry) {
      if (method === 'POST' || (wasPlanned && !entry.is_planned)) {
        planning.chargeOrder.set(entry.id, ++planning.lastCharge)
      }
      return json(entry, status)
    }
    if (id !== null) {
      planning.chargeOrder.delete(id)
      planning.ignored = planning.ignored.filter(item => item.transaction !== id)
    }
  } else if (resource === 'planning/bills') {
    const entry = writeBill(ledger, planning, method, id, data, today)
    if (entry) return json(entry, status)
  } else {
    const saved = writeCollection(ledger, resource, method, id, data)
    if (saved !== null) {
      const rows = resource === 'accounts' ? demoAccounts(ledger)
        : resource === 'budgets' ? demoBudgets(ledger) : ledger.categories
      return json(rows.find(row => row.id === saved), status)
    }
  }
  return new Response(null, { status: 204 })
}

// Keep the normal response validators and form errors on the demo path.
// Unknown routes fail here, even when the browser has a real session cookie.
export function demoRequest(url: string, { method = 'GET', body, headers }: RequestInit = {}): Response {
  const [path, query] = url.split('?')
  const today = reportingDate()
  try {
    return method === 'GET'
      ? read(path, new URLSearchParams(query), today, headers)
      : write(path, method, body, today)
  } catch (error) {
    if (error instanceof SyntaxError) return json({ detail: 'Invalid data.' }, 400)
    if (!(error instanceof DemoError)) throw error
    return json(error.field ? { [error.field]: [error.message] } : { detail: error.message }, error.status)
  }
}
