import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  createBill, deleteBill, fetchChargeHistory, fetchPlanning, setDismissed, setPaymentIgnored, updateBill,
} from '../api/planning'
import { ApiError } from '../api/types'
import { dueDate } from '../planning/calendar'
import type { Bill, Payment, PlanningAccount } from '../planning/types'
import { usePlanning } from '../planning/usePlanning'
import { BillsScreen } from './BillsScreen'

vi.mock('../planning/usePlanning', () => ({ usePlanning: vi.fn() }))
vi.mock('../api/planning', () => ({
  createBill: vi.fn(), deleteBill: vi.fn(), updateBill: vi.fn(), fetchChargeHistory: vi.fn(), setDismissed: vi.fn(),
  fetchPlanning: vi.fn(), setPaymentIgnored: vi.fn(),
}))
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

function setup(bills: Bill[] = [internet], accounts: PlanningAccount[] = [checking], payments: Payment[] = []) {
  const data = { bills, accounts, plan: null, expenses: [], payments }
  vi.mocked(fetchPlanning).mockResolvedValue(data)
  vi.mocked(usePlanning).mockReturnValue({
    data, loading: false, error: null, reload, handleError,
  })
  render(<MemoryRouter><BillsScreen /></MemoryRouter>)
  return userEvent.setup()
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(createBill).mockResolvedValue(internet)
  vi.mocked(updateBill).mockResolvedValue(internet)
  vi.mocked(fetchChargeHistory).mockResolvedValue([])
})

afterEach(cleanup)

const paid: Payment = {
  bill: 8, transaction: 51, name: 'River Fiber', amount: '52.33', date: '2027-02-27',
  due_date: '2027-02-28', index: 1, ignored: false,
}

it('shows the posted charge, advances the schedule and lets me undo the match without editing the ledger', async () => {
  const user = setup([internet], [checking], [paid])
  const matches = within(screen.getByRole('region', { name: 'Matched payments' }))
  expect(matches.getByText('Paid')).toBeVisible()
  expect(matches.getByText(/River Fiber/)).toBeVisible()
  expect(matches.getByText(/Feb 27, 2027/)).toBeVisible()
  expect(matches.getByText(/Feb 28, 2027/)).toBeVisible()
  const outlook = within(screen.getByRole('region', { name: 'Next 30 days' }))
  expect(outlook.getByText('$0.00', { selector: 'strong' })).toBeVisible()
  expect(button('Edit Internet')).toHaveAccessibleDescription(/Mar 31, 2027/)
  await user.click(button('Undo match for Internet'))
  expect(setPaymentIgnored).toHaveBeenCalledWith(paid, true)
  expect(reload).toHaveBeenCalledOnce()
  expect(updateBill).not.toHaveBeenCalled()
})

it('reserves an unmatched bill again and offers to restore the match', async () => {
  const ignored = { ...paid, ignored: true }
  const user = setup([internet], [checking], [ignored])
  expect(button('Edit Internet')).toHaveAccessibleDescription(/Feb 28, 2027/)
  expect(within(screen.getByRole('region', { name: 'Next 30 days' }))
    .getByText('$52.33', { selector: 'strong' })).toBeVisible()
  await user.click(button('Restore match for Internet'))
  expect(setPaymentIgnored).toHaveBeenCalledWith(ignored, false)
  expect(reload).toHaveBeenCalledOnce()
})

it('keeps the match visible on a failed correction and offers a refresh', async () => {
  const user = setup([internet], [checking], [paid])
  const cause = new ApiError('Stale', 400, null, {})
  vi.mocked(setPaymentIgnored).mockRejectedValueOnce(cause)
  await user.click(button('Undo match for Internet'))
  expect(handleError).toHaveBeenCalledWith(cause)
  expect(screen.getByRole('alert')).toBeVisible()
  expect(button('Undo match for Internet')).toBeVisible()
  await user.click(button('Refresh payments'))
  expect(reload).toHaveBeenCalledOnce()
})

it('applies price changes to the next open occurrence instead of reopening a paid month', async () => {
  const user = setup([internet], [checking], [paid])
  await user.click(button('Edit Internet'))
  const form = dialog()
  expect(form.getByLabelText('Next due')).toHaveValue('2027-03-31')
  await user.clear(form.getByLabelText('Amount'))
  await user.type(form.getByLabelText('Amount'), '59')
  await user.click(button('Save changes'))
  expect(updateBill).toHaveBeenCalledWith(8, { amount: '59.00', next_index: 2 })
})

it('handles the next open occurrence and restores the original cursor on undo', async () => {
  const user = setup([internet], [checking], [paid])
  await user.click(button('Mark Internet handled'))
  expect(updateBill).toHaveBeenCalledWith(8, { next_index: 3 })
  expect(screen.getByText(/next due Apr 30, 2027/)).toBeVisible()
  await user.click(button('Undo'))
  expect(updateBill).toHaveBeenLastCalledWith(8, { next_index: 1 })
})

it('does not close a missed payment when the following payment posts', async () => {
  const overdue = { ...internet, next_index: 0 }
  const user = setup([overdue], [checking], [paid])
  expect(button('Edit Internet')).toHaveAccessibleDescription(/Jan 31, 2027/)
  await user.click(button('Mark Internet handled'))
  expect(updateBill).toHaveBeenCalledWith(8, { next_index: 1 })
  expect(screen.getByText(/next due Mar 31, 2027/)).toBeVisible()
})

it('does not apply a new amount across a missed date and a paid date', async () => {
  const user = setup([{ ...internet, next_index: 0 }], [checking], [paid])
  await user.click(button('Edit Internet'))
  await user.clear(dialog().getByLabelText('Amount'))
  await user.type(dialog().getByLabelText('Amount'), '60')
  await user.click(button('Save changes'))
  expect(dialog().getByRole('alert')).toHaveTextContent(/earlier unpaid date/i)
  expect(updateBill).not.toHaveBeenCalled()
})

it('does not skip a reversed charge when saving a draft or marking the next date handled', async () => {
  const user = setup([internet], [checking], [paid])
  await user.click(button('Edit Internet'))
  vi.mocked(fetchPlanning).mockResolvedValue({
    accounts: [checking], bills: [internet], plan: null, expenses: [], payments: [],
  })
  await user.type(dialog().getByLabelText('Name'), ' Direct')
  await user.click(button('Save changes'))
  expect(dialog().getByRole('alert')).toHaveTextContent(/changed/)
  await user.keyboard('{Escape}')
  await user.click(button('Mark Internet handled'))
  expect(updateBill).not.toHaveBeenCalled()
  expect(reload).toHaveBeenCalledOnce()
})

const history = ['2026-11-30', '2026-12-31', '2027-01-31'].map((date, index) => ({
  account: 4, name: 'Canopy Music', amount: '12.99', date, id: index + 10, review: null,
}))
const review = () => screen.findByRole('button', { name: 'Review Canopy Music' })

it('finds repeats automatically and explains the match without changing any schedule or totals', async () => {
  vi.mocked(fetchChargeHistory).mockResolvedValue(history)
  const user = setup()
  const trigger = await review()
  const region = within(screen.getByRole('region', { name: 'Detected payments' }))
  expect(region.getByText('$12.99')).toBeVisible()
  expect(region.getByText(/Feb 28, 2027/)).toBeVisible()
  const outlook = within(screen.getByRole('region', { name: 'Next 30 days' }))
  expect(outlook.getByText('$52.33', { selector: 'strong' })).toBeVisible()
  await user.click(trigger)
  const form = dialog()
  expect(form.getByLabelText('Name')).toHaveValue('Canopy Music')
  expect(form.getByLabelText('Type')).toHaveValue('subscription')
  expect(form.getByLabelText('Amount')).toHaveValue('12.99')
  expect(form.getByLabelText('Account')).toHaveValue('4')
  expect(form.getByLabelText('Next due')).toHaveValue('2027-02-28')
  expect(form.getByLabelText('Repeats')).toHaveValue('monthly')
  expect(form.getByText('Jan 31, 2027')).toBeVisible()
  expect(form.getAllByText('$12.99')).toHaveLength(3)
  await user.keyboard('{Escape}')
  expect(trigger).toHaveFocus()
  await user.click(button('Add bill'))
  expect(dialog().getByLabelText('Name')).toHaveValue('')
  expect(createBill).not.toHaveBeenCalled()
  expect(setDismissed).not.toHaveBeenCalled()
})

it('links edited suggestions to their charge and preserves the last day across February', async () => {
  vi.mocked(fetchChargeHistory).mockResolvedValue(history)
  const user = setup([])
  await user.click(await review())
  await user.type(dialog().getByLabelText('Name'), ' Plus')
  await user.clear(dialog().getByLabelText('Amount'))
  await user.type(dialog().getByLabelText('Amount'), '14.4')
  await user.click(button('Save subscription'))
  expect(createBill).toHaveBeenCalledTimes(1)
  const [input, source] = vi.mocked(createBill).mock.calls[0]
  expect(history.map(charge => charge.id)).toContain(source)
  expect(input).toMatchObject({ name: 'Canopy Music Plus', amount: '14.40', kind: 'subscription', account: 4 })
  expect(dueDate(input)).toBe('2027-02-28')
  expect(dueDate(input, input.next_index + 1)).toBe('2027-03-31')
  expect(reload).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('keeps the original account and allows a revised schedule even after a save failure', async () => {
  vi.mocked(fetchChargeHistory).mockResolvedValue(history)
  const user = setup([], [checking, { ...checking, id: 5, name: 'Other' }])
  await user.click(await review())
  const form = dialog()
  expect(form.getByLabelText('Account')).toBeDisabled()
  await user.selectOptions(form.getByLabelText('Type'), 'bill')
  await user.selectOptions(form.getByLabelText('Repeats'), 'quarterly')
  fireEvent.change(form.getByLabelText('Next due'), { target: { value: '2027-03-15' } })
  vi.mocked(createBill).mockRejectedValueOnce(new Error('offline'))
  await user.click(button('Save bill'))
  expect(form.getByRole('alert')).toBeVisible()
  expect(form.getByLabelText('Next due')).toHaveValue('2027-03-15')
  await user.click(button('Save bill'))
  expect(createBill).toHaveBeenLastCalledWith(expect.objectContaining({
    kind: 'bill', account: 4, frequency: 'quarterly', start_date: '2027-03-15', next_index: 0,
  }), expect.any(Number))
})

it('dismisses and restores only the detected payment, leaving the existing plan alone', async () => {
  vi.mocked(fetchChargeHistory).mockResolvedValue(history)
  const user = setup()
  await review()
  vi.mocked(setDismissed).mockRejectedValueOnce(new Error('offline'))
  await user.click(button('Dismiss Canopy Music'))
  expect(screen.getByRole('alert')).toBeVisible()
  await user.click(button('Dismiss Canopy Music'))
  expect(screen.queryByRole('button', { name: 'Review Canopy Music' })).not.toBeInTheDocument()
  await user.click(button('Show dismissed (1)'))
  await user.click(button('Restore Canopy Music'))
  expect(await review()).toBeVisible()
  const id = vi.mocked(setDismissed).mock.calls[0][0]
  expect(setDismissed).toHaveBeenNthCalledWith(2, id, true)
  expect(setDismissed).toHaveBeenNthCalledWith(3, id, false)
  expect(createBill).not.toHaveBeenCalled()
  expect(reload).not.toHaveBeenCalled()
})

it('restores the whole group when every matching charge has been dismissed', async () => {
  vi.mocked(fetchChargeHistory).mockResolvedValue(history.map(row => ({ ...row, review: 'dismissed' as const })))
  const user = setup()
  await user.click(await screen.findByRole('button', { name: 'Show dismissed (1)' }))
  const restore = button('Restore Canopy Music')
  await user.click(restore)
  // The document's delegated editor listener may still receive the Restore
  // click after a fast demo response. Its target must never become Review.
  expect(restore).not.toHaveAttribute('data-entry-trigger')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(await review()).toBeVisible()
  expect(setDismissed).toHaveBeenCalledTimes(1)
})

it('requests another review when a payment posts while the draft is open', async () => {
  vi.mocked(fetchChargeHistory).mockResolvedValue(history)
  const user = setup()
  await user.click(await review())
  vi.mocked(fetchChargeHistory).mockResolvedValue([...history, { ...history[0], id: 13, date: '2027-02-28' }])
  await user.click(button('Save subscription'))
  expect(createBill).not.toHaveBeenCalled()
  expect(dialog().getByRole('alert')).toHaveTextContent('changed')
  await user.click(button('Refresh bills'))
  expect(reload).toHaveBeenCalledOnce()
  await user.click(await review())
  expect(dialog().getByLabelText('Next due')).toHaveValue('2027-03-31')
})

it('does not duplicate a bill added in another tab or save when the check fails', async () => {
  vi.mocked(fetchChargeHistory).mockResolvedValue(history)
  const user = setup()
  await user.click(await review())
  vi.mocked(fetchPlanning).mockRejectedValueOnce(new Error('Offline'))
  await user.click(button('Save subscription'))
  expect(dialog().getByRole('alert')).toBeVisible()
  vi.mocked(fetchPlanning).mockResolvedValue({
    accounts: [checking], bills: [{ ...internet, name: 'Canopy Music' }], plan: null, expenses: [],
  })
  await user.click(button('Save subscription'))
  expect(dialog().getByRole('alert')).toHaveTextContent('changed')
  expect(createBill).not.toHaveBeenCalled()
})

it('can retry a failed scan while the schedule stays usable and skips unavailable accounts', async () => {
  const expired = new ApiError('Expired', 401, null, {})
  vi.mocked(fetchChargeHistory).mockRejectedValueOnce(expired).mockResolvedValue([
    ...history.map(row => ({ ...row, id: row.id + 3, account: 5 })),
    ...history.map(row => ({ ...row, id: row.id + 6, account: 6 })),
  ])
  const user = setup([internet], [checking, { ...checking, id: 5, is_archived: true }])
  await user.click(await screen.findByRole('button', { name: 'Retry detection' }))
  expect(handleError).toHaveBeenCalledWith(expired)
  expect(screen.getByText(/No new recurring payments/)).toBeVisible()
  expect(button('Edit Internet')).toBeVisible()
  expect(fetchChargeHistory).toHaveBeenCalledTimes(2)
})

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
