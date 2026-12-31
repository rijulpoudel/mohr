import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createBill, deleteBill, updateBill } from '../api/planning'
import { ApiError } from '../api/types'
import type { Bill, PlanningAccount } from '../planning/types'
import { usePlanning } from '../planning/usePlanning'
import { BillsScreen } from './BillsScreen'

vi.mock('../planning/usePlanning', () => ({ usePlanning: vi.fn() }))
vi.mock('../api/planning', () => ({ createBill: vi.fn(), deleteBill: vi.fn(), updateBill: vi.fn() }))
vi.mock('../format/reporting', () => ({ reportingDate: () => '2027-02-28' }))

const checking: PlanningAccount = {
  id: 4, name: 'Everyday checking', account_type: 'checking', current_balance: '500.00',
  is_archived: false, sync_status: 'manual', last_synced_at: null,
}
const internet: Bill = {
  id: 8, name: 'Internet', amount: '52.33', kind: 'bill', frequency: 'monthly',
  start_date: '2027-01-31', account: 4, next_index: 1, paused: false,
}
const streaming: Bill = {
  ...internet, id: 9, kind: 'subscription', name: 'Movies', amount: '1.25',
  frequency: 'weekly', start_date: '2027-02-21', next_index: 0,
}
const reload = vi.fn()
const handleError = vi.fn()
const button = (name: string) => screen.getByRole('button', { name })
const dialog = () => within(screen.getByRole('dialog'))

function setup(bills: Bill[] = [internet], accounts: PlanningAccount[] = [checking]) {
  vi.mocked(usePlanning).mockReturnValue({
    data: { bills, accounts, plan: null, expenses: [] }, loading: false, error: null, reload, handleError,
  })
  render(<MemoryRouter><BillsScreen /></MemoryRouter>)
  return userEvent.setup()
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(createBill).mockResolvedValue(internet)
  vi.mocked(updateBill).mockResolvedValue(internet)
})

afterEach(cleanup)

it('counts all due dates in the next 30 days, separates overdue and omits paused payments', async () => {
  const user = setup([
    internet, { ...internet, id: 11, name: 'Club', paused: true }, streaming,
    { ...internet, id: 10, name: 'Insurance', start_date: '2027-03-30', next_index: 0 },
  ])
  const summary = within(screen.getByRole('region', { name: 'Next 30 days' }))
  // Feb 28 to Mar 29 includes five weekly charges and one monthly bill.
  expect(summary.getByText('$58.58')).toBeInTheDocument()
  expect(screen.getByText('Overdue')).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: /^Edit / })[0]).toHaveAccessibleName('Edit Movies')
  expect(screen.getByRole('link', { name: 'Safe to spend' })).toHaveAttribute('href', '/safe-to-spend')
  await user.click(button('Subscriptions'))
  expect(button('Edit Movies')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Edit Internet' })).not.toBeInTheDocument()
  await user.click(button('Paused'))
  expect(button('Edit Club')).toBeVisible()
  await user.click(button('Resume Club'))
  expect(updateBill).toHaveBeenCalledWith(11, { paused: false })
})

it('sends a new subscription with exact cents and rejects invalid drafts', async () => {
  const user = setup([])
  await user.click(button('Add bill'))
  const form = dialog()
  expect(form.getByLabelText('Next due')).toHaveValue('2027-02-28')
  await user.type(form.getByLabelText('Name'), '  Music  ')
  await user.selectOptions(form.getByLabelText('Type'), 'subscription')
  await user.type(form.getByLabelText('Amount'), '0')
  await user.click(button('Save bill'))
  expect(form.getByRole('alert')).toBeInTheDocument()
  expect(createBill).not.toHaveBeenCalled()
  await user.clear(form.getByLabelText('Amount'))
  await user.type(form.getByLabelText('Amount'), '9.5')
  await user.selectOptions(form.getByLabelText('Repeats'), 'yearly')
  await user.click(button('Save bill'))
  expect(createBill).toHaveBeenCalledWith({
    name: 'Music', kind: 'subscription', amount: '9.50', account: 4, frequency: 'yearly',
    start_date: '2027-02-28', next_index: 0, paused: false,
  })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(reload).toHaveBeenCalledTimes(1)
})

it('edits the price without losing a month-end anchor and resets it on a new date', async () => {
  const user = setup()
  await user.click(button('Edit Internet'))
  expect(dialog().getByLabelText('Next due')).toHaveValue('2027-02-28')
  await user.clear(dialog().getByLabelText('Amount'))
  await user.type(dialog().getByLabelText('Amount'), '49')
  await user.click(button('Save changes'))
  expect(updateBill).toHaveBeenCalledWith(8, { amount: '49.00' })
  await user.click(button('Edit Internet'))
  fireEvent.change(dialog().getByLabelText('Next due'), { target: { value: '2027-03-15' } })
  await user.click(button('Save changes'))
  expect(updateBill).toHaveBeenLastCalledWith(8, { start_date: '2027-03-15', next_index: 0 })
})

it('advances one occurrence without changing the anchor and can undo the change', async () => {
  const user = setup()
  await user.click(button('Mark Internet handled'))
  expect(updateBill).toHaveBeenCalledWith(8, { next_index: 2 })
  expect(screen.getByRole('status')).toHaveTextContent('Mar 31, 2027')
  expect(button('Undo')).toHaveFocus()
  await user.click(button('Undo'))
  expect(updateBill).toHaveBeenLastCalledWith(8, { next_index: 1 })
  expect(reload).toHaveBeenCalledTimes(2)
})

it('pauses a schedule and confirms before removing it', async () => {
  const user = setup()
  await user.click(button('Edit Internet'))
  await user.click(button('Pause'))
  expect(updateBill).toHaveBeenCalledWith(8, { paused: true })
  await user.click(button('Edit Internet'))
  await user.click(button('Delete'))
  expect(deleteBill).not.toHaveBeenCalled()
  await user.click(button('Delete bill'))
  expect(deleteBill).toHaveBeenCalledWith(8)
  expect(button('Add bill')).toHaveFocus()
})

it('preserves a rejected draft and passes session errors to the shared hook', async () => {
  const user = setup()
  vi.mocked(updateBill).mockRejectedValueOnce(new ApiError('Invalid', 400, null, { name: ['Change this name.'] }))
  await user.click(button('Edit Internet'))
  await user.type(dialog().getByLabelText('Name'), ' Plus')
  await user.click(button('Save changes'))
  expect(dialog().getByRole('alert')).toHaveTextContent('Change this name.')
  expect(dialog().getByLabelText('Name')).toHaveValue('Internet Plus')
  const unauthorized = new ApiError('Session ended', 401, null, {})
  vi.mocked(updateBill).mockRejectedValueOnce(unauthorized)
  await user.click(button('Save changes'))
  expect(handleError).toHaveBeenCalledWith(unauthorized)
  expect(reload).not.toHaveBeenCalled()
})

it('takes someone without an active account to account setup', () => {
  setup([], [{ ...checking, is_archived: true }])
  expect(screen.getByRole('link', { name: 'Add account' })).toHaveAttribute('href', '/accounts#account-create-heading')
  expect(screen.queryByRole('button', { name: 'Add bill' })).not.toBeInTheDocument()
})

it('preserves edits when a removal is canceled and focuses the safe action', async () => {
  const user = setup()
  await user.click(button('Edit Internet'))
  await user.type(dialog().getByLabelText('Name'), ' Plus')
  await user.click(button('Delete'))
  expect(button('Cancel')).toHaveFocus()
  await user.click(button('Cancel'))
  expect(dialog().getByLabelText('Name')).toHaveValue('Internet Plus')
  expect(deleteBill).not.toHaveBeenCalled()
})

it('describes the schedule to screen readers and resets the series when the cadence changes', async () => {
  const user = setup()
  expect(button('Edit Internet')).toHaveAccessibleDescription(/Feb 28, 2027.*\$52\.33.*Everyday checking/)
  await user.click(button('Edit Internet'))
  await user.selectOptions(dialog().getByLabelText('Repeats'), 'quarterly')
  await user.click(button('Save changes'))
  expect(updateBill).toHaveBeenCalledWith(8, { frequency: 'quarterly', start_date: '2027-02-28', next_index: 0 })
})

it('keeps the schedule intact if an action fails and does not show a false Undo', async () => {
  const user = setup()
  vi.mocked(updateBill).mockRejectedValueOnce(new ApiError('Failed', 400, null, { next_index: ['Review the date.'] }))
  await user.click(button('Mark Internet handled'))
  expect(screen.getByRole('alert')).toHaveTextContent('Review the date.')
  expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
  expect(reload).not.toHaveBeenCalled()
})
