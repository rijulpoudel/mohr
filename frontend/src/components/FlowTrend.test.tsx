import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchTrend, type TrendMonth } from '../api/trend'
import { ApiError } from '../api/types'
import { deferred } from '../test/testUtils'
import { FlowTrend } from './FlowTrend'

const { clearSession } = vi.hoisted(() => ({ clearSession: vi.fn() }))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ clearSession }) }))
vi.mock('../api/trend', () => ({ fetchTrend: vi.fn() }))

const history: TrendMonth[] = ['11', '12', '01', '02', '03', '04'].map((m, i) => ({
  month: `${i < 2 ? 2025 : 2026}-${m}`,
  income: i === 1 ? '2000.00' : '1000.01',
  expenses: i === 3 ? '-12.34' : '750.50',
  transaction_count: 5,
}))

afterEach(() => vi.resetAllMocks())

describe('income and spending trend', () => {
  it('shows all six months in order and plots net refunds below zero', async () => {
    vi.mocked(fetchTrend).mockResolvedValue(history)
    render(<FlowTrend month="2026-04" />)

    const chart = screen.getByRole('region', { name: 'Income vs spending' })
    const months = await within(chart).findAllByRole('button')
    expect(months.map((month) => month.textContent)).toEqual(['Nov', 'Dec', 'Jan', 'Feb', 'Mar', 'Apr'])
    expect(months[1]).toHaveAccessibleName('December 2025, income $2,000.00, spending $750.50')
    expect(months[3]).toHaveAccessibleName('February 2026, income $1,000.01, spending -$12.34')
    const [income, spending] = months[3].querySelectorAll<HTMLElement>('[data-series]')
    expect(parseFloat(income.style.bottom)).toBeGreaterThan(parseFloat(spending.style.bottom))
    expect(parseFloat(spending.style.height)).toBeGreaterThan(0)
    expect(within(chart).getByText('$0')).toBeInTheDocument()
  })

  it('reveals exact amounts on hover, tap and keyboard navigation', async () => {
    const user = userEvent.setup()
    vi.mocked(fetchTrend).mockResolvedValue(history)
    render(<FlowTrend month="2026-04" />)
    const months = await screen.findAllByRole('button')

    await user.hover(months[1])
    expect(screen.getByText('$2,000.00')).toBeVisible()
    await user.unhover(months[1])
    expect(screen.queryByText('$2,000.00')).not.toBeInTheDocument()
    fireEvent.click(months[3])
    expect(screen.getByText('-$12.34')).toBeVisible()
    await user.tab()
    expect(months[0]).toHaveFocus()
    expect(screen.getByText('November 2025')).toBeVisible()
    await user.keyboard('{ArrowRight}')
    expect(months[1]).toHaveFocus()
    expect(screen.getByText('December 2025')).toBeVisible()
    await user.keyboard('{Escape}')
    expect(screen.queryByText('December 2025')).not.toBeInTheDocument()
  })

  it('preserves very large totals and exact cents', async () => {
    vi.mocked(fetchTrend).mockResolvedValue([{ ...history[0], income: '9007199254740993.01', expenses: '0.01' }])
    render(<FlowTrend month="2025-11" />)
    const bar = await screen.findByRole('button', { name: /income \$9,007,199,254,740,993\.01, spending \$0\.01/ })
    fireEvent.click(bar)
    expect(screen.getByText('$0.01')).toBeVisible()
  })

  it('does not draw an empty history or invent money for an inactive period', async () => {
    vi.mocked(fetchTrend).mockResolvedValue(history.map((row) => ({
      ...row, income: '0.00', expenses: '0.00', transaction_count: 0,
    })))
    render(<FlowTrend month="2026-04" />)
    expect(await screen.findByText(/No settled activity/)).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument()
  })

  it('retries independently and ignores stale responses after a month change', async () => {
    const pending = deferred<TrendMonth[]>()
    vi.mocked(fetchTrend)
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(history)
    const { rerender } = render(<FlowTrend month="2026-03" />)
    const signal = vi.mocked(fetchTrend).mock.calls[0][1]
    rerender(<FlowTrend month="2026-04" />)
    expect(signal?.aborted).toBe(true)
    await userEvent.click(await screen.findByRole('button', { name: 'Retry chart' }))
    await screen.findByRole('button', { name: /April 2026/ })
    await act(async () => pending.resolve([]))
    expect(screen.getByRole('button', { name: /April 2026/ })).toBeInTheDocument()
    expect(fetchTrend).toHaveBeenLastCalledWith('2026-04', expect.any(AbortSignal))
  })

  it('clears the session for a current 401', async () => {
    vi.mocked(fetchTrend).mockRejectedValue(new ApiError('Sign in', 401, null, {}))
    await act(async () => { render(<FlowTrend month="2026-04" />) })
    expect(clearSession).toHaveBeenCalledOnce()
  })
})
