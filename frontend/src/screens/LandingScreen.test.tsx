import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { LandingScreen } from './LandingScreen'

afterEach(cleanup)

function sample() {
  render(<MemoryRouter><LandingScreen /></MemoryRouter>)
  return within(screen.getByRole('region', { name: 'Monthly spending sample' }))
}

it('lets visitors explore spending and the matching category budgets without a request', async () => {
  const user = userEvent.setup()
  const request = vi.spyOn(window, 'fetch')
  try {
    const panel = sample()
    expect(panel.getByText('Sample data')).toBeInTheDocument()
    expect(panel.getByText('$1,748')).toBeInTheDocument()
    expect(panel.getByText('$452 left')).toBeInTheDocument()
    const food = panel.getByRole('button', { name: /Food/ })
    await user.click(food)
    expect(panel.getByText('Market groceries')).toBeInTheDocument()
    expect(panel.getByText('$364')).toBeInTheDocument()
    expect(panel.getByText('$86 left')).toBeInTheDocument()
    const back = panel.getByRole('button', { name: 'All spending' })
    expect(back).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(panel.getByRole('button', { name: /Food/ })).toHaveFocus()
    expect(request).not.toHaveBeenCalled()
  } finally {
    request.mockRestore()
  }
})

it('updates the sample balance and detail for the selected month', async () => {
  const user = userEvent.setup()
  const panel = sample()
  const month = panel.getByRole('combobox', { name: 'Sample month' })
  await user.selectOptions(month, 'June')
  expect(panel.getByText('$1,628')).toBeInTheDocument()
  expect(panel.getByText('$572 left')).toBeInTheDocument()
  await user.click(panel.getByRole('button', { name: /Food/ }))
  expect(panel.getByText('$311')).toBeInTheDocument()
  await user.selectOptions(month, 'July')
  expect(panel.getByText('$364')).toBeInTheDocument()
  expect(panel.getByText('Market groceries')).toBeInTheDocument()
})

it('explains the mohar on the reverse and returns with the keyboard', async () => {
  sample()
  const user = userEvent.setup()
  const coin = screen.getByRole('button', { name: 'Flip the coin' })
  const reverse = screen.getByText('The mohar').parentElement
  expect(coin).toHaveAttribute('aria-expanded', 'false')
  expect(reverse).toHaveAttribute('aria-hidden', 'true')
  expect(coin).not.toHaveAccessibleDescription()
  await user.click(coin)
  expect(coin).toHaveAttribute('aria-expanded', 'true')
  expect(reverse).toHaveAttribute('aria-hidden', 'false')
  expect(coin).toHaveAccessibleDescription(/takes its name from the mohar/)
  expect(screen.getByText(/takes its name from the mohar/)).toBeVisible()
  expect(coin).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(coin).toHaveAttribute('aria-expanded', 'false')
  expect(reverse).toHaveAttribute('aria-hidden', 'true')
  expect(coin).not.toHaveAccessibleDescription()
  expect(coin).toHaveFocus()
})

it('lets a visitor jump straight from the introduction to the interactive example', () => {
  sample()
  const link = screen.getByRole('link', { name: 'Explore a month' })
  expect(link).toHaveAttribute('href', '#sample')
  expect(document.querySelector('#sample')).toHaveAttribute('tabindex', '-1')
})
