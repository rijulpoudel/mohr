import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchPlanning } from '../api/planning'
import { ApiError } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import type { PlanningData } from './types'

export function usePlanning() {
  const { clearSession } = useAuth()
  const [data, setData] = useState<PlanningData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const mounted = useRef(false)
  const handleError = useCallback((error: unknown) => {
    if (mounted.current && error instanceof ApiError && error.status === 401) clearSession()
  }, [clearSession])
  const reload = useCallback(() => {
    setError(null)
    setLoading(true)
    setAttempt(previous => previous + 1)
  }, [])

  useEffect(() => {
    mounted.current = true
    const controller = new AbortController()
    const { signal } = controller
    void fetchPlanning(signal).then(result => {
      if (signal.aborted) return
      setData(result)
      setLoading(false)
    }).catch((error: unknown) => {
      if (signal.aborted) return
      handleError(error)
      setError('We couldn’t load your plan. Check your connection and try again.')
      setData(null)
      setLoading(false)
    })
    return () => {
      mounted.current = false
      controller.abort()
    }
  }, [attempt, handleError])
  return { data, loading, error, reload, handleError }
}
