import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import { PlanningSummary } from './PlanningSummary'
import type { Bill, Payment } from './types'

const { usePlanning } = vi.hoisted(() => ({ usePlanning: vi.fn() }))
vi.mock('./usePlanning', () => ({ usePlanning }))
vi.mock('../format/reporting', () => ({ reportingDate: () => '2028-01-31' }))

it('shows the earliest remaining bill after a posted payment and after undo', () => {
  const phone: Bill = {
    id: 1, name: 'Phone', amount: '56.00', account: 1, kind: 'bill', start_date: '2028-01-31',
    next_index: 0, frequency: 'monthly', paused: false,
  }
  const rent = { ...phone, id: 2, name: 'Rent', start_date: '2028-02-01', amount: '875.00' }
  const payment: Payment = {
    bill: 1, transaction: 4, index: 0, date: '2028-01-31', due_date: '2028-01-31',
    amount: phone.amount, name: phone.name, ignored: false,
  }
  const data = { bills: [phone, rent], plan: null, payments: [payment] }
  usePlanning.mockReturnValue({ data })
  const { rerender, unmount } = render(<MemoryRouter><PlanningSummary /></MemoryRouter>)
  const next = screen.getByRole('link', { name: 'View upcoming bills' })
  expect(next).toHaveTextContent('Rent')
  expect(next).toHaveTextContent('Due Feb 1, 2028')
  usePlanning.mockReturnValue({ data: { ...data, payments: [{ ...payment, ignored: true }] } })
  rerender(<MemoryRouter><PlanningSummary /></MemoryRouter>)
  expect(next).toHaveTextContent('Phone')
  expect(next).toHaveTextContent('Due today')
  unmount()
})
