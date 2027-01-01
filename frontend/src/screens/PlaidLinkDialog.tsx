import { useEffect, useRef } from 'react'
import { usePlaidLink, type PlaidInstitution, type PlaidLinkError } from 'react-plaid-link'
import type { BankLink } from '../api/plaidFlow'

// Even a null token loads Plaid's script. Mount only after an authorized
// start or a validated return, and ignore callbacks from a dismissed dialog.
export function PlaidLinkDialog({
  link,
  onSuccess,
  onExit,
  onLoadError,
}: {
  link: BankLink
  onSuccess: (publicToken: string | null, institution: PlaidInstitution | null) => void
  onExit: (error: PlaidLinkError | null) => void
  onLoadError: () => void
}) {
  const active = useRef(true)
  const opened = useRef(false)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])

  const { ready, error, open } = usePlaidLink({
    token: link.link_token,
    receivedRedirectUri: link.receivedRedirectUri,
    onSuccess: (token, metadata) => {
      if (active.current) onSuccess(token, metadata?.institution ?? null)
    },
    onExit: (reason) => {
      if (active.current) onExit(reason)
    },
  })

  useEffect(() => {
    if (!ready && !error) return
    let cancelled = false
    queueMicrotask(() => {
      if (cancelled || opened.current) return
      opened.current = true
      if (error) {
        onLoadError()
        return
      }
      try {
        open()
      } catch {
        onLoadError()
      }
    })
    return () => {
      cancelled = true
    }
  }, [error, onLoadError, open, ready])

  return null
}
