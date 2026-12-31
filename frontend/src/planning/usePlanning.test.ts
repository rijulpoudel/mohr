import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ApiError } from '../api/types'
import { usePlanning } from './usePlanning'

const { fetchPlanning, clearSession } = vi.hoisted(() => ({
  fetchPlanning: vi.fn(), clearSession: vi.fn(),
}))
vi.mock('../api/planning', () => ({ fetchPlanning }))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ clearSession }) }))

it('ignores a late mutation failure once the planning page is unmounted', async () => {
  fetchPlanning.mockResolvedValue({ accounts: [], bills: [], expenses: [], plan: null })
  const { result, unmount } = renderHook(usePlanning)
  await waitFor(() => expect(result.current.loading).toBe(false))
  const { handleError } = result.current
  const expired = new ApiError('Session ended', 401, null, {})
  act(() => handleError(expired))
  expect(clearSession).toHaveBeenCalledOnce()
  unmount()
  handleError(expired)
  expect(clearSession).toHaveBeenCalledOnce()
})
