import { useCallback, useEffect, useRef, useState } from 'react'
import type { PlaidLinkError } from 'react-plaid-link'
import { Link } from 'react-router-dom'
import {
  createPlaidLinkToken,
  exchangePlaidPublicToken,
  syncPlaidConnection,
  type PlaidConfiguration,
} from '../api/plaid'
import { ApiError, userMessage } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { PlaidLinkDialog } from './PlaidLinkDialog'
import { beginFlow, cancelFlow, forgetFlow, type InitialLink } from '../api/plaidFlow'
import styles from './ConnectBankButton.module.css'

const GENERIC_ERROR_MESSAGE = 'Something went wrong. Please try again.'
const INVALID_LINK_TOKEN_MESSAGE =
  'Your bank connection link expired. Please try again.'
const LINK_EXIT_ERROR_MESSAGE =
  'The bank connection could not be completed. Please try again.'
const LINK_LOAD_ERROR_MESSAGE =
  'We could not start the bank connection. Please try again.'
const CONNECT_LABEL = 'Connect a bank'
const PREPARING_LABEL = 'Preparing your bank connection…'
const PREPARING_MESSAGE = 'Preparing a secure connection to your bank…'
const IMPORTING_MESSAGE = 'Importing your bank data. This may take a few minutes.'
const STILL_IMPORTING_MESSAGE =
  'Still importing. Your bank connection will appear once the first import finishes.'

type ConnectFlowStatus =
  | 'idle'
  | 'preparing'
  | 'linking'
  | 'exchanging'
  | 'syncing'
  | 'done'
  | 'processing'
  | 'error'

interface SyncSummary {
  added: number
  modified: number
  removed: number
}

const IN_FLIGHT_STATUSES: ReadonlySet<ConnectFlowStatus> = new Set([
  'preparing',
  'linking',
  'exchanging',
  'syncing',
])

function syncSummaryMessage(summary: SyncSummary): string {
  const parts: string[] = []
  if (summary.added > 0) {
    parts.push(`${summary.added} added`)
  }
  if (summary.modified > 0) {
    parts.push(`${summary.modified} updated`)
  }
  if (summary.removed > 0) {
    parts.push(`${summary.removed} removed`)
  }
  if (parts.length === 0) return 'No changes were found.'
  return `${parts.join(', ')}.`
}

export function ConnectBankButton({
  configuration,
  reconnecting,
  link,
  onLinkChange,
  onBusyChange,
  onConnectionAdded,
}: {
  configuration: PlaidConfiguration
  reconnecting: boolean
  link: InitialLink | null
  onLinkChange: (link: InitialLink | null) => void
  onBusyChange: (busy: boolean) => void
  onConnectionAdded: () => void
}) {
  const { clearSession } = useAuth()
  const production = configuration.environment === 'production'
  const [consent, setConsent] = useState(false)
  const [flowStatus, setFlowStatus] = useState<ConnectFlowStatus>(
    link ? 'linking' : 'idle',
  )
  const [summary, setSummary] = useState<SyncSummary | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const flowStatusRef = useRef<ConnectFlowStatus>(flowStatus)
  const flow = useRef<string | null>(link?.flow ?? null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const updateFlowStatus = useCallback((next: ConnectFlowStatus) => {
    flowStatusRef.current = next
    setFlowStatus(next)
    onBusyChange(IN_FLIGHT_STATUSES.has(next))
  }, [onBusyChange])

  const clearTokenState = useCallback((cancel = false) => {
    const current = flow.current
    flow.current = null
    onLinkChange(null)
    if (current === null) return
    if (cancel) {
      void cancelFlow(current).then(() => {
        if (production && mountedRef.current) onConnectionAdded()
      })
    } else {
      forgetFlow(current)
    }
  }, [onConnectionAdded, onLinkChange, production])

  const handleSessionExpired = useCallback(() => {
    clearTokenState()
    updateFlowStatus('idle')
    clearSession()
  }, [clearSession, clearTokenState, updateFlowStatus])

  const failFlow = useCallback(
    (caught: unknown) => {
      clearTokenState(true)
      updateFlowStatus('error')
      setErrorMessage(
        caught instanceof ApiError ? userMessage(caught) : GENERIC_ERROR_MESSAGE,
      )
    },
    [clearTokenState, updateFlowStatus],
  )

  const prepareLinkToken = useCallback(async () => {
    try {
      const id = beginFlow()
      flow.current = id
      const tokenInfo = await createPlaidLinkToken(id)
      if (!mountedRef.current || flowStatusRef.current !== 'preparing') return
      onLinkChange({ ...tokenInfo, flow: id })
      updateFlowStatus('linking')
    } catch (caught) {
      if (!mountedRef.current) return
      if (caught instanceof ApiError && caught.status === 401) {
        handleSessionExpired()
        return
      }
      failFlow(caught)
    }
  }, [failFlow, handleSessionExpired, onLinkChange, updateFlowStatus])

  const runFirstSync = useCallback(
    async (connectionId: number) => {
      try {
        const result = await syncPlaidConnection(connectionId)
        if (!mountedRef.current || flowStatusRef.current !== 'syncing') return
        if (result.status === 'processing') {
          updateFlowStatus('processing')
        } else {
          setSummary({
            added: result.added,
            modified: result.modified,
            removed: result.removed,
          })
          updateFlowStatus('done')
        }
        clearTokenState()
        onConnectionAdded()
      } catch (caught) {
        if (!mountedRef.current) return
        if (caught instanceof ApiError && caught.status === 401) {
          handleSessionExpired()
          return
        }
        failFlow(caught)
        if (production) onConnectionAdded()
      }
    },
    [
      production,
      clearTokenState,
      failFlow,
      handleSessionExpired,
      onConnectionAdded,
      updateFlowStatus,
    ],
  )

  const runExchange = useCallback(
    async (publicToken: string) => {
      if (!link) {
        failFlow(new Error('Missing exchange handle'))
        return
      }
      forgetFlow(link.flow)
      updateFlowStatus('exchanging')
      try {
        const result = await exchangePlaidPublicToken(
          publicToken,
          link.exchange_handle,
        )
        if (!mountedRef.current || flowStatusRef.current !== 'exchanging') return
        clearTokenState()
        updateFlowStatus('syncing')
        void runFirstSync(result.connection.id)
      } catch (caught) {
        if (!mountedRef.current) return
        if (caught instanceof ApiError && caught.status === 401) {
          handleSessionExpired()
          return
        }
        failFlow(caught)
      }
    },
    [clearTokenState, failFlow, handleSessionExpired, link, runFirstSync, updateFlowStatus],
  )

  const handleSuccess = useCallback(
    (publicToken: string | null) => {
      if (flowStatusRef.current !== 'linking') return
      if (publicToken === null) {
        failFlow(new Error('No bank connection was returned.'))
        return
      }
      void runExchange(publicToken)
    },
    [failFlow, runExchange],
  )

  const handleExit = useCallback(
    (error: PlaidLinkError | null) => {
      if (flowStatusRef.current !== 'linking') return
      clearTokenState(true)
      if (error === null) {
        updateFlowStatus('idle')
        return
      }
      updateFlowStatus('error')
      setErrorMessage(
        error.error_code === 'INVALID_LINK_TOKEN'
          ? INVALID_LINK_TOKEN_MESSAGE
          : LINK_EXIT_ERROR_MESSAGE,
      )
    },
    [clearTokenState, updateFlowStatus],
  )

  const canStart = configuration.can_connect && !reconnecting &&
    (!production || consent)

  const startConnect = useCallback(() => {
    if (!canStart || IN_FLIGHT_STATUSES.has(flowStatusRef.current)) return
    setErrorMessage(null)
    setSummary(null)
    setConsent(false)
    updateFlowStatus('preparing')
    void prepareLinkToken()
  }, [canStart, prepareLinkToken, updateFlowStatus])

  const handleLoadError = useCallback(() => {
    if (flowStatusRef.current !== 'linking') return
    clearTokenState(true)
    updateFlowStatus('error')
    setErrorMessage(LINK_LOAD_ERROR_MESSAGE)
  }, [clearTokenState, updateFlowStatus])

  const inFlight = IN_FLIGHT_STATUSES.has(flowStatus)

  return (
    <div className="connect-bank">
      {link && flowStatus === 'linking' && (
        <PlaidLinkDialog
          link={link}
          onSuccess={handleSuccess}
          onExit={handleExit}
          onLoadError={handleLoadError}
        />
      )}
      <div className={styles.panel}>
        <svg
          className={styles.bank}
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m2 8 10-5 10 5v1H2zM5 12v5m5-5v5m4-5v5m5-5v5M2 20h20" />
        </svg>
        <div className={styles.details}>
          {production && configuration.item_limit !== null ? (
            <>
              <strong>Private trial · Real bank data</strong>
              <p>
                Plaid shares your account details, balances and transactions with
                Mohr. Mohr can’t move money. Disconnecting stops future updates
                and keeps your imported history.
              </p>
            </>
          ) : configuration.can_connect && (
            <>
              <strong>Plaid Sandbox</strong>
              <p>Use test accounts only. Never enter real bank credentials.</p>
            </>
          )}
          {!configuration.can_connect && !inFlight && (
            <p>
              {configuration.item_limit === null
                ? 'Bank linking is off. You can still track balances and record transactions manually.'
                : 'New connections are unavailable for this account right now.'}
            </p>
          )}
          {production && configuration.can_connect && !inFlight && (
            <label className={styles.consent}>
              <input
                type="checkbox"
                checked={consent}
                onChange={(event) => setConsent(event.target.checked)}
              />
              I agree to share my bank data with Mohr for read-only access.
            </label>
          )}
        </div>
        {!configuration.can_connect && !inFlight && (
          <Link className="btn btn-secondary" to="/accounts#account-create-heading">
            Add an account manually
          </Link>
        )}
        {configuration.can_connect && (
          <button
            type="button"
            className="btn"
            onClick={startConnect}
            disabled={inFlight || !canStart}
          >
            {flowStatus === 'preparing' ? PREPARING_LABEL : CONNECT_LABEL}
          </button>
        )}
      </div>
      {flowStatus === 'preparing' && (
        <p role="status" className="notice">
          {PREPARING_MESSAGE}
        </p>
      )}
      {flowStatus === 'linking' && (
        <p role="status" className="notice">
          Finish connecting in the bank window.
        </p>
      )}
      {flowStatus === 'exchanging' && (
        <p role="status" className="notice">
          Saving your bank connection…
        </p>
      )}
      {flowStatus === 'syncing' && (
        <p role="status" className="notice">
          {IMPORTING_MESSAGE}
        </p>
      )}
      {flowStatus === 'processing' && (
        <p role="status" className="notice">
          {configuration.auto_sync_enabled
            ? 'Bank connected. Follow the sync status below.'
            : STILL_IMPORTING_MESSAGE}
        </p>
      )}
      {flowStatus === 'done' && summary !== null && (
        <p role="status" className="notice">
          Bank connected. {syncSummaryMessage(summary)}
        </p>
      )}
      {flowStatus === 'error' && errorMessage !== null && (
        <div className="error-summary" role="alert">
          <p>{errorMessage}</p>
          {configuration.can_connect && (
            <button
              type="button"
              className="btn"
              disabled={!canStart}
              onClick={startConnect}
            >
              Retry
            </button>
          )}
        </div>
      )}
    </div>
  )
}
