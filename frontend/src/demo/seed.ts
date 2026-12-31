import type { Category } from '../api/categories'
import type { Transaction } from '../api/transactions'
import { addDays } from '../planning/calendar'
import { fromCents, type DemoAccount, type DemoBudget, type DemoLedger } from './model'

const expenseNames = ['Housing', 'Food', 'Travel', 'Shopping', 'Transit', 'Leisure'] as const
const incomeNames = ['Salary', 'Freelance', 'Interest', 'Credits'] as const
const names = [...expenseNames, ...incomeNames]
type ExpenseName = typeof expenseNames[number]
type Name = typeof names[number]

const limits: [ExpenseName, string][] = [
  ['Housing', '1900.00'],
  ['Food', '550.00'],
  ['Shopping', '450.00'],
  ['Travel', '1050.00'],
]

// Six complete months, in cents. Each row holds pay, freelance, food, shopping, travel and leisure.
const history = [
  [432000n, 32000n, 47187n, 22619n, 45823n, 10950n],
  [486000n, 83000n, 52433n, 43055n, 104347n, 22347n],
  [460000n, 15000n, 41872n, 18651n, 22715n, 9250n],
  [490000n, 183000n, 53990n, 55213n, 120750n, 24485n],
  [510000n, 38000n, 46277n, 34105n, 59516n, 19478n],
  [548000n, 72000n, 51309n, 42592n, 152750n, 22630n],
]

export function seedDemo(today: string): DemoLedger {
  const month = today.slice(0, 7)
  const elapsed = Number(today.slice(8))
  // Treat the device's calendar date as a plain date, independent of DST.
  const cursor = new Date(month + '-01T00:00:00Z')
  cursor.setUTCMonth(cursor.getUTCMonth() - history.length)
  const start = cursor.toISOString()
  const stamp = { created_at: start, updated_at: start }
  const checking = 1, savings = 2, card = 3
  const common = { ...stamp, sync_pending: false, is_archived: false }
  const accounts: DemoAccount[] = [
    { ...common, id: checking, name: 'Everyday checking', account_type: 'checking', opening_balance: '3215.43' },
    { ...common, id: savings, name: 'Rainy day fund', account_type: 'savings', opening_balance: '6450.00' },
    { ...common, id: card, name: 'Rewards card', account_type: 'credit_card', opening_balance: '-126.40' },
  ]
  const categories: Category[] = names.map((name, index) => ({
    ...stamp,
    id: index + 1,
    name,
    category_type: index < expenseNames.length ? 'expense' : 'income',
    is_archived: false,
  }))
  const category = (name: Name) => categories[names.indexOf(name)]
  const transactions: Transaction[] = []
  const budgets: DemoBudget[] = []

  function add(date: string, account: number, name: Name, cents: bigint, note: string, refund?: ExpenseName) {
    const { id, category_type } = category(name)
    transactions.push({
      // New visitor entries must sort first even before UTC reaches their local date.
      ...stamp,
      id: transactions.length + 1,
      date, account, note,
      category: id,
      transaction_type: category_type,
      amount: fromCents(cents),
      source: 'manual',
      provider_name: '',
      is_planned: date > today,
      is_pending: false,
      is_pending_initial_import: false,
      is_transfer: false,
      refund_category: refund ? category(refund).id : null,
    })
  }

  function addBudgets(period: string) {
    for (const [name, budgeted] of limits) {
      budgets.push({
        ...stamp, id: budgets.length + 1, category: category(name).id, month: period + '-01', budgeted,
      })
    }
  }

  for (const [index, [pay, freelance, food, shopping, travel, leisure]] of history.entries()) {
    const period = cursor.toISOString().slice(0, 7)
    addBudgets(period)
    add(period + '-01', checking, 'Salary', pay / 2n, 'Willow Design Co.')
    add(period + '-02', checking, 'Housing', 158000n, 'Maplewood Apartments')
    add(period + '-04', checking, 'Transit', 8000n, 'City Rail Pass')
    add(period + '-07', checking, 'Food', food / 2n, 'Juniper Market')
    add(period + '-10', checking, 'Travel', travel, index % 2 ? 'Hillside Resort' : 'Cascade Air')
    add(period + '-12', checking, 'Housing', 17933n, 'Coastal Electric')
    add(period + '-14', checking, 'Shopping', shopping, index % 2 ? 'Harbor Home' : 'Northstar Outfitters')
    add(period + '-15', checking, 'Salary', pay / 2n, 'Willow Design Co.')
    add(period + '-18', checking, 'Food', food - food / 2n, 'Green Valley Grocer')
    add(period + '-21', savings, 'Freelance', freelance, 'Fieldstone Studio')
    const music = 1299n
    add(period + '-26', checking, 'Leisure', leisure - music, 'Parkway Concert Hall')
    cursor.setUTCMonth(cursor.getUTCMonth() + 1)
    const monthEnd = addDays(cursor.toISOString().slice(0, 10), -1)
    add(monthEnd, checking, 'Leisure', music, 'Canopy Music')
  }

  // Fit all posted activity into elapsed days, even on the first of the month.
  const day = (slot: number) => month + '-' + String(Math.ceil(slot * elapsed / 31)).padStart(2, '0')
  cursor.setUTCDate(elapsed + 4)
  const planned = cursor.toISOString().slice(0, 10)
  addBudgets(month)
  add(day(1), checking, 'Salary', 305000n, 'Willow Design Co.')
  add(day(1), checking, 'Housing', 158000n, 'Maplewood Apartments')
  add(day(2), card, 'Food', 8845n, 'Juniper Market')
  add(day(3), checking, 'Transit', 8000n, 'City Rail Pass')
  add(day(4), card, 'Shopping', 13995n, 'Northstar Outfitters')
  add(day(5), checking, 'Leisure', 2800n, 'Oak Street Cinema')
  add(day(6), card, 'Food', 6233n, 'Green Valley Grocer')
  add(day(7), checking, 'Housing', 12112n, 'Coastal Electric')
  add(day(8), checking, 'Travel', 31540n, 'Cascade Air')
  add(day(9), card, 'Food', 4670n, 'Olive & Rye')
  add(day(11), checking, 'Shopping', 8600n, 'Harbor Home')
  add(day(12), card, 'Transit', 2050n, 'Metro Bike')
  add(day(13), checking, 'Food', 7490n, 'Saturday Market')
  add(day(14), card, 'Leisure', 5400n, 'Botanical Gardens')
  add(day(15), checking, 'Salary', 305000n, 'Willow Design Co.')
  add(day(16), checking, 'Housing', 4900n, 'Fiber Internet')
  add(day(17), card, 'Food', 4235n, 'Golden Kimchi')
  add(day(18), checking, 'Travel', 12840n, 'Harbor Inn')
  add(day(19), checking, 'Transit', 3600n, 'Parkside Fuel')
  add(day(20), card, 'Shopping', 4400n, 'Elm Street Books')
  add(day(21), checking, 'Food', 6375n, 'Fresh Basket')
  add(day(22), savings, 'Interest', 2175n, 'Monthly interest')
  add(day(23), checking, 'Leisure', 7400n, 'Parkway Concert Hall')
  add(day(24), card, 'Shopping', 5150n, 'Paper & Pine')
  add(day(25), checking, 'Food', 1125n, 'Poppy Bakery')
  add(day(27), card, 'Transit', 1780n, 'Union Station')
  add(day(28), checking, 'Freelance', 36000n, 'Fieldstone Studio')
  add(day(29), card, 'Credits', 3995n, 'Northstar Outfitters', 'Shopping')
  add(day(30), checking, 'Food', 2647n, 'Sage Café')
  add(day(31), card, 'Food', 4876n, 'Juniper Market')
  add(planned, checking, 'Travel', 9200n, 'Lakeside Lodge')

  return { accounts, categories, transactions, budgets }
}
