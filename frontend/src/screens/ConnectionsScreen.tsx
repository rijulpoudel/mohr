import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PlaidLinkError } from 'react-plaid-link'
import { Link } from 'react-router-dom'
import { type AccountType } from '../api/accounts'
import {
  completePlaidUpdate,
  createPlaidUpdateLinkToken,
  disconnectPlaidConnection,
  fetchPlaidConnections,
  fetchPlaidConfiguration,
  syncPlaidConnection,
  type PlaidConfiguration,
  type PlaidConnection,
  type PlaidConnectionStatus,
} from '../api/plaid'
import { ApiError, userMessage } from '../api/types'
import { demoDocument } from '../demo/mode'
import { useAuth } from '../auth/AuthContext'
import {
  CONNECTION_STALE_AFTER_MS as CONNECTION_STALE_AFTER_MS_VALUE,
  formatSyncTime,
  isConnectionStale,
} from '../format/bankSync'
import { ConnectBankButton } from './ConnectBankButton'
import { PlaidLinkDialog } from './PlaidLinkDialog'
import {
  beginFlow,
  cancelFlow,
  canReconnect,
  forgetFlow,
  linkingEnabled,
  resumeFlow,
  type BankLink,
  type InitialLink,
} from '../api/plaidFlow'
import styles from './ConnectionsScreen.module.css'

const GENERIC_ERROR_MESSAGE = 'Something went wrong. Please try again.'
const STILL_IMPORTING_MESSAGE =
  'Still importing. Transaction history is still being fetched.'
const INVALID_LINK_TOKEN_MESSAGE =
  'Your bank connection link expired. Please try again.'
const LINK_EXIT_ERROR_MESSAGE =
  'The bank connection could not be completed. Please try again.'
const LINK_LOAD_ERROR_MESSAGE =
  'We could not start the bank connection. Please try again.'
const VERIFYING_REPAIRED_MESSAGE = 'Verifying the repaired connection…'
const MAX_PENDING_CHECKS = 10

export const CONNECTION_STALE_AFTER_MS = CONNECTION_STALE_AFTER_MS_VALUE

const CONNECTION_STATUS_LABELS: Record<PlaidConnectionStatus, string> = {
  active: 'Connected',
  updating: 'Reconnect required',
  error: 'Attention needed',
  revoked: 'Access revoked',
  disconnected: 'Disconnected',
}

const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  checking: 'Checking',
  savings: 'Savings',
  cash: 'Cash',
  credit_card: 'Credit card',
}

const INITIAL_IMPORT_MESSAGE =
  'Balances are temporarily excluded while transaction history finishes and the opening balance is anchored.'

type ConnectionsState =
  | { status: 'loading' }
  | {
      status: 'ready'
      connections: PlaidConnection[]
      configuration: PlaidConfiguration
      loadedAttempt: number
      refreshFailed?: boolean
    }
  | { status: 'error'; message: string }

type SyncNotice =
  | { status: 'in-flight'; connectionId: number }
  | { status: 'saved'; connectionId: number }
  | {
      status: 'done'
      connectionId: number
      added: number
      modified: number
      removed: number
    }
  | { status: 'processing'; connectionId: number; lastSyncedAt: string | null }
  | { status: 'error'; connectionId: number; message: string }

// One mutation at a time across sync, reconnect, and disconnect together. The
// ref is the synchronous guard; the state drives the disabled attributes.
type Mutation =
  | { kind: 'sync'; connectionId: number }
  | { kind: 'reconnect'; connectionId: number }
  | { kind: 'disconnect'; connectionId: number }

type ReconnectStatus = 'idle' | 'preparing' | 'linking' | 'completing' | 'error'

type ReconnectNotice =
  | { status: 'preparing'; connectionId: number }
  | { status: 'linking'; connectionId: number }
  | { status: 'completing'; connectionId: number }
  | { status: 'error'; connectionId: number; message: string }

type DisconnectNotice =
  | { status: 'in-flight'; connectionId: number }
  | { status: 'error'; connectionId: number; message: string }

interface SyncSummary {
  added: number
  modified: number
  removed: number
}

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

// A 202 can mean another sync holds the connection. Its next successful
// timestamp supersedes the notice even if the account was already current.
function syncInProgress(connection: PlaidConnection, notice: SyncNotice | null) {
  return notice?.status === 'processing' && notice.connectionId === connection.id &&
    notice.lastSyncedAt === connection.last_synced_at
}

function connectionSyncStatus(
  connection: PlaidConnection,
  now: number,
  autoSyncEnabled: boolean,
  syncNotice: SyncNotice | null,
): string | null {
  if (connection.status === 'disconnected') {
    return 'Not syncing while disconnected.'
  }
  if (connection.status !== 'active') {
    if (autoSyncEnabled && connection.status === 'error') return 'Mohr will retry automatically.'
    return autoSyncEnabled ? 'Reconnect to resume automatic sync.' : null
  }
  if (connection.linked_accounts.some((account) => account.sync_pending)) {
    return 'Initial import in progress'
  }
  if (autoSyncEnabled && syncInProgress(connection, syncNotice)) return 'Sync in progress'
  if (connection.sync_pending) {
    return autoSyncEnabled ? 'Queued for automatic sync' : 'Bank updates are waiting to sync.'
  }
  if (connection.last_synced_at === null) {
    return autoSyncEnabled ? 'Waiting for the first sync' : null
  }
  if (!isConnectionStale(connection.last_synced_at, now)) return 'Up to date'
  return autoSyncEnabled ? 'Delayed. Try Sync now.' : 'Data may be stale'
}

function ConnectionCard({
  connection,
  privateTrial,
  autoSyncEnabled,
  now,
  syncNotice,
  reconnectNotice,
  disconnectNotice,
  confirmingDisconnect,
  mutationInFlight,
  confirmationOpen,
  onSync,
  onReconnect,
  onOpenDisconnect,
  onCancelDisconnect,
  onConfirmDisconnect,
  onRetryDisconnect,
}: {
  connection: PlaidConnection
  privateTrial: boolean
  autoSyncEnabled: boolean
  now: number
  syncNotice: SyncNotice | null
  reconnectNotice: ReconnectNotice | null
  disconnectNotice: DisconnectNotice | null
  confirmingDisconnect: boolean
  mutationInFlight: Mutation | null
  confirmationOpen: boolean
  onSync: (connectionId: number, lastSyncedAt: string | null) => void
  onReconnect: ((connectionId: number) => void) | null
  onOpenDisconnect: (connectionId: number) => void
  onCancelDisconnect: (connectionId: number) => void
  onConfirmDisconnect: (connectionId: number) => void
  onRetryDisconnect: (connectionId: number) => void
}) {
  const syncStatus = connectionSyncStatus(connection, now, autoSyncEnabled, syncNotice)
  const accountPending = connection.linked_accounts.some(
    (account) => account.sync_pending,
  )
  const noticeForConnection =
    syncNotice !== null && syncNotice.connectionId === connection.id
      ? syncNotice
      : null
  const reconnectNoticeForConnection =
    reconnectNotice !== null && reconnectNotice.connectionId === connection.id
      ? reconnectNotice
      : null
  const disconnectNoticeForConnection =
    disconnectNotice !== null && disconnectNotice.connectionId === connection.id
      ? disconnectNotice
      : null
  // A pending mutation or an open confirmation locks every mutation control.
  const locked = mutationInFlight !== null || confirmationOpen
  const cancelRef = useRef<HTMLButtonElement>(null)
  const disconnectButtonRef = useRef<HTMLButtonElement>(null)
  // Only a Cancel click should hand focus back to the Disconnect control. A
  // successful disconnect removes that control, so returning focus to it there
  // would only strand focus on the body once the refreshed row arrives.
  const restoreAfterCancelRef = useRef(false)

  useEffect(() => {
    if (confirmingDisconnect) {
      cancelRef.current?.focus()
      return
    }
    if (restoreAfterCancelRef.current) {
      restoreAfterCancelRef.current = false
      disconnectButtonRef.current?.focus()
    }
  }, [confirmingDisconnect])

  return (
    <li className={`sheet ${styles.card}`}>
      <div className={styles.heading}>
        <svg className={styles.bank} aria-hidden="true" viewBox="0 0 24 24">
          <path d="m2 8 10-5 10 5v1H2zM5 12v5m5-5v5m4-5v5m5-5v5M2 20h20" />
        </svg>
        <h3
          id={`connection-heading-${connection.id}`}
          tabIndex={-1}
        >
          {connection.institution_name}
        </h3>
        <span className={styles.status} data-state={connection.status}>
          {CONNECTION_STATUS_LABELS[connection.status]}
        </span>
      </div>
      <dl className={styles.details}>
        <div>
          <dt>Last sync</dt>
          <dd>
            {connection.last_synced_at === null ? (
              'Not synced yet'
            ) : (
              <time dateTime={connection.last_synced_at}>
                {formatSyncTime(connection.last_synced_at)}
              </time>
            )}
          </dd>
        </div>
        {syncStatus !== null && (
          <div>
            <dt>Sync status</dt>
            <dd aria-live={autoSyncEnabled ? 'polite' : undefined}>{syncStatus}</dd>
          </div>
        )}
      </dl>
      {noticeForConnection?.status === 'saved' && connection.last_synced_at === null &&
        connection.status !== 'disconnected' && (
          <p role="alert" className={styles.note}>
            {connection.status === 'active'
              ? `Bank saved. Use Sync now for ${connection.institution_name} to finish importing.`
              : 'Bank saved. Check the connection status before resuming the import.'}
          </p>
        )}
      {connection.status === 'active' && accountPending && (
        <p className={styles.note}>{INITIAL_IMPORT_MESSAGE}</p>
      )}
      {connection.linked_accounts.length > 0 && (
        <ul
          className={styles.accounts}
          aria-label={`Accounts linked to ${connection.institution_name}`}
        >
          {connection.linked_accounts.map((account) => (
            <li key={account.id} className={styles.account}>
              <svg className={styles.symbol} aria-hidden="true" viewBox="0 0 24 24">
                <rect x="2" y="5" width="20" height="14" rx="3" />
                <path d="M2 10h20m-16 5h3" />
              </svg>
              <div className={styles.accountIdentity}>
                <strong>{account.name}</strong>
                <span>{ACCOUNT_TYPE_LABELS[account.account_type]}</span>
                {account.mask !== '' && <span>Ending in {account.mask}</span>}
              </div>
              {account.sync_pending && (
                <span className={styles.pending}>
                  Balance pending
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className={styles.actions}>
        {connection.status === 'active' && (
          <div className={styles.operation}>
            <button
              type="button"
              className="btn btn-secondary"
              aria-label={`Sync now for ${connection.institution_name}`}
              disabled={locked}
              onClick={() => onSync(connection.id, connection.last_synced_at)}
            >
              <svg className={styles.symbol} aria-hidden="true" viewBox="0 0 24 24">
                <path d="M3 10a9 9 0 0 1 15-4l3 3m0-6v6h-6M21 14a9 9 0 0 1-15 4l-3-3m0 6v-6h6" />
              </svg>
              Sync now
            </button>
            {noticeForConnection?.status === 'in-flight' && (
              <p role="status" className={styles.note}>
                Syncing {connection.institution_name}…
              </p>
            )}
            {noticeForConnection?.status === 'done' && (
              <p role="status" className={styles.note}>
                {syncSummaryMessage({
                  added: noticeForConnection.added,
                  modified: noticeForConnection.modified,
                  removed: noticeForConnection.removed,
                })}
              </p>
            )}
            {!autoSyncEnabled && noticeForConnection?.status === 'processing' && (
              <p role="status" className={styles.note}>
                {STILL_IMPORTING_MESSAGE}
              </p>
            )}
            {noticeForConnection?.status === 'error' && (
              <div className="error-summary" role="alert">
                <p>{noticeForConnection.message}</p>
                <button
                  type="button"
                  className="btn"
                  aria-label={`Retry sync for ${connection.institution_name}`}
                  disabled={locked}
                  onClick={() => onSync(connection.id, connection.last_synced_at)}
                >
                  Retry
                </button>
              </div>
            )}
          </div>
        )}
        {onReconnect && (canReconnect(connection.status) || reconnectNoticeForConnection) && (
          <div className={styles.operation}>
            <button
              type="button"
              className="btn btn-secondary"
              aria-label={`Reconnect ${connection.institution_name}`}
              disabled={locked}
              onClick={() => onReconnect(connection.id)}
            >
              Reconnect
            </button>
            {reconnectNoticeForConnection?.status === 'preparing' && (
              <p role="status" className={styles.note}>
                Preparing {connection.institution_name} for reconnection…
              </p>
            )}
            {reconnectNoticeForConnection?.status === 'linking' && (
              <p role="status" className={styles.note}>
                Complete the reconnection for {connection.institution_name} in the
                bank window…
              </p>
            )}
            {reconnectNoticeForConnection?.status === 'completing' && (
              <p role="status" className={styles.note}>
                {VERIFYING_REPAIRED_MESSAGE}
              </p>
            )}
            {reconnectNoticeForConnection?.status === 'error' && (
              <div className="error-summary" role="alert">
                <p>{reconnectNoticeForConnection.message}</p>
                <button
                  type="button"
                  className="btn"
                  aria-label={`Retry reconnect for ${connection.institution_name}`}
                  disabled={locked}
                  onClick={() => onReconnect(connection.id)}
                >
                  Retry
                </button>
              </div>
            )}
          </div>
        )}
        {connection.status !== 'disconnected' &&
          (confirmingDisconnect ? (
            <div
              role="group"
              aria-label={`Disconnect ${connection.institution_name} confirmation`}
              className={styles.confirm}
            >
              <p>
                Disconnect {connection.institution_name}? Linked Mohr accounts will
                be archived. Imported history is kept. This connection will stop
                syncing.
                {privateTrial && ' Disconnecting won’t restore a Trial slot.'}
              </p>
              {disconnectNoticeForConnection?.status === 'in-flight' && (
                <p role="status" className={styles.note}>
                  Disconnecting {connection.institution_name}…
                </p>
              )}
              {disconnectNoticeForConnection?.status === 'error' && (
                <div className="error-summary" role="alert">
                  <p>{disconnectNoticeForConnection.message}</p>
                  <button
                    type="button"
                    className="btn"
                    aria-label={`Retry disconnect for ${connection.institution_name}`}
                    disabled={mutationInFlight !== null}
                    onClick={() => onRetryDisconnect(connection.id)}
                  >
                    Retry
                  </button>
                </div>
              )}
              <div className={styles.confirmActions}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  ref={cancelRef}
                  disabled={mutationInFlight !== null}
                  onClick={() => {
                    restoreAfterCancelRef.current = true
                    onCancelDisconnect(connection.id)
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className={`btn btn-danger ${styles.danger}`}
                  disabled={mutationInFlight !== null}
                  onClick={() => onConfirmDisconnect(connection.id)}
                >
                  Disconnect
                </button>
              </div>
            </div>
          ) : (
            <div className={styles.operation}>
              <button
                type="button"
                className={`btn btn-secondary ${styles.disconnect}`}
                aria-label={`Disconnect ${connection.institution_name}`}
                ref={disconnectButtonRef}
                disabled={locked}
                onClick={() => onOpenDisconnect(connection.id)}
              >
                Disconnect
              </button>
            </div>
          ))}
      </div>
    </li>
  )
}

export function ConnectionsScreen() {
  const { clearSession } = useAuth()
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<ConnectionsState>({ status: 'loading' })
  const [now, setNow] = useState(() => Date.now())
  // One synchronization notice at a time, owned by the connection it describes.
  // A pending notice is replaced when that sync settles, and a settled result
  // stays readable until another sync replaces it or the user retries the list.
  // The sync's own refetch deliberately does not clear it: that refetch lands
  // within moments of the result, so clearing there would make the counts the
  // user just asked for effectively invisible.
  const [syncNotice, setSyncNotice] = useState<SyncNotice | null>(null)
  const [reconnectNotice, setReconnectNotice] = useState<ReconnectNotice | null>(
    null,
  )
  const [disconnectNotice, setDisconnectNotice] =
    useState<DisconnectNotice | null>(null)
  const [confirmingId, setConfirmingId] = useState<number | null>(null)
  const [mutationInFlight, setMutationInFlight] = useState<Mutation | null>(null)
  const [initialLink, setInitialLink] = useState<InitialLink | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [reconnectLink, setReconnectLink] = useState<BankLink | null>(null)
  const redirect = useRef<string | null>(null)
  const mutationInFlightRef = useRef<Mutation | null>(null)
  const reconnectStatusRef = useRef<ReconnectStatus>('idle')
  const reconnectFlow = useRef<string | null>(null)
  const mountedRef = useRef(true)
  const disconnectFocusRef = useRef<number | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const settleReconnect = useCallback((cancel = true) => {
    mutationInFlightRef.current = null
    setMutationInFlight(null)
    setReconnectLink(null)
    const current = reconnectFlow.current
    reconnectFlow.current = null
    if (current === null) return
    if (cancel) void cancelFlow(current)
    else forgetFlow(current)
  }, [])

  const finishReconnect = useCallback(() => {
    settleReconnect(false)
    reconnectStatusRef.current = 'idle'
    setReconnectNotice(null)
    setAttempt((current) => current + 1)
  }, [settleReconnect])

  const handleReconnectSuccess = useCallback(() => {
    if (reconnectStatusRef.current !== 'linking') return
    const mutation = mutationInFlightRef.current
    if (mutation === null || mutation.kind !== 'reconnect') return
    // Update mode never exchanges a public token: the permanent access token
    // stays stored server-side, so the browser's onSuccess payload carries no
    // credential that should be stored, logged, or sent anywhere. The repair
    // finishes with the authenticated completion handshake.
    if (reconnectFlow.current) forgetFlow(reconnectFlow.current)
    reconnectStatusRef.current = 'completing'
    setReconnectNotice({ status: 'completing', connectionId: mutation.connectionId })
    void completePlaidUpdate(mutation.connectionId)
      .then(() => {
        if (!mountedRef.current) return
        if (mutationInFlightRef.current !== mutation) return
        if (reconnectStatusRef.current !== 'completing') return
        finishReconnect()
      })
      .catch((caught: unknown) => {
        if (!mountedRef.current) return
        if (mutationInFlightRef.current !== mutation) return
        if (caught instanceof ApiError && caught.status === 401) {
          settleReconnect(false)
          reconnectStatusRef.current = 'idle'
          setReconnectNotice(null)
          clearSession()
          return
        }
        settleReconnect()
        reconnectStatusRef.current = 'error'
        setReconnectNotice({
          status: 'error',
          connectionId: mutation.connectionId,
          message:
            caught instanceof ApiError
              ? userMessage(caught)
              : GENERIC_ERROR_MESSAGE,
        })
      })
  }, [clearSession, finishReconnect, settleReconnect])

  const handleReconnectExit = useCallback(
    (error: PlaidLinkError | null) => {
      if (reconnectStatusRef.current !== 'linking') return
      const mutation = mutationInFlightRef.current
      if (mutation === null || mutation.kind !== 'reconnect') return
      settleReconnect()
      if (error === null) {
        reconnectStatusRef.current = 'idle'
        setReconnectNotice(null)
        setAttempt((current) => current + 1)
        return
      }
      reconnectStatusRef.current = 'error'
      setReconnectNotice({
        status: 'error',
        connectionId: mutation.connectionId,
        message:
          error.error_code === 'INVALID_LINK_TOKEN'
            ? INVALID_LINK_TOKEN_MESSAGE
            : LINK_EXIT_ERROR_MESSAGE,
      })
    },
    [settleReconnect],
  )

  const startReconnect = useCallback(
    async (connectionId: number) => {
      if (connecting || mutationInFlightRef.current !== null) return
      const mutation: Mutation = { kind: 'reconnect', connectionId }
      mutationInFlightRef.current = mutation
      setMutationInFlight(mutation)
      reconnectStatusRef.current = 'preparing'
      setReconnectNotice({ status: 'preparing', connectionId })
      try {
        const flow = beginFlow()
        reconnectFlow.current = flow
        const tokenInfo = await createPlaidUpdateLinkToken(connectionId, flow)
        if (!mountedRef.current || mutationInFlightRef.current !== mutation) return
        reconnectStatusRef.current = 'linking'
        setReconnectNotice({ status: 'linking', connectionId })
        setReconnectLink({ flow, link_token: tokenInfo.link_token })
      } catch (caught) {
        if (!mountedRef.current || mutationInFlightRef.current !== mutation) return
        if (caught instanceof ApiError && caught.status === 401) {
          settleReconnect(false)
          reconnectStatusRef.current = 'idle'
          setReconnectNotice(null)
          clearSession()
          return
        }
        settleReconnect()
        reconnectStatusRef.current = 'error'
        setReconnectNotice({
          status: 'error',
          connectionId,
          message:
            caught instanceof ApiError
              ? userMessage(caught)
              : GENERIC_ERROR_MESSAGE,
        })
      }
    },
    [clearSession, connecting, settleReconnect],
  )

  const handleReconnectLoadError = useCallback(() => {
    if (reconnectStatusRef.current !== 'linking') return
    const mutation = mutationInFlightRef.current
    if (mutation === null || mutation.kind !== 'reconnect') return
    settleReconnect()
    reconnectStatusRef.current = 'error'
    setReconnectNotice({
      status: 'error',
      connectionId: mutation.connectionId,
      message: LINK_LOAD_ERROR_MESSAGE,
    })
  }, [settleReconnect])

  const openDisconnect = useCallback((connectionId: number) => {
    setConfirmingId(connectionId)
  }, [])

  const cancelDisconnect = useCallback(() => {
    setConfirmingId(null)
    setDisconnectNotice(null)
  }, [])

  const confirmDisconnect = useCallback(
    (connectionId: number) => {
      if (mutationInFlightRef.current !== null) return
      // Record the intent at entry so any later user action, including a
      // keyboard-generated click on the Connect button, can clear it before the
      // deferred refetch renders. It is never re-armed on success.
      disconnectFocusRef.current = connectionId
      const mutation: Mutation = { kind: 'disconnect', connectionId }
      mutationInFlightRef.current = mutation
      setMutationInFlight(mutation)
      setDisconnectNotice({ status: 'in-flight', connectionId })
      void disconnectPlaidConnection(connectionId)
        .then(() => {
          if (!mountedRef.current) return
          if (mutationInFlightRef.current !== mutation) return
          mutationInFlightRef.current = null
          setMutationInFlight(null)
          setDisconnectNotice(null)
          setConfirmingId(null)
          setAttempt((current) => current + 1)
        })
        .catch((caught: unknown) => {
          if (!mountedRef.current) return
          if (mutationInFlightRef.current !== mutation) return
          disconnectFocusRef.current = null
          mutationInFlightRef.current = null
          setMutationInFlight(null)
          if (caught instanceof ApiError && caught.status === 401) {
            setDisconnectNotice(null)
            setConfirmingId(null)
            clearSession()
            return
          }
          setDisconnectNotice({
            status: 'error',
            connectionId,
            message:
              caught instanceof ApiError
                ? userMessage(caught)
                : GENERIC_ERROR_MESSAGE,
          })
        })
    },
    [clearSession],
  )

  useEffect(() => {
    const interval = window.setInterval(() => {
      setNow(Date.now())
    }, 60_000)
    return () => {
      window.clearInterval(interval)
    }
  }, [])

  useLayoutEffect(() => {
    if (demoDocument) return
    if (new URLSearchParams(window.location.search).has('oauth_state_id')) {
      redirect.current = window.location.href
      window.history.replaceState(window.history.state, '', '/connections')
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    let resuming = false
    void Promise.all([fetchPlaidConnections(), fetchPlaidConfiguration()])
      .then(async ([connections, configuration]) => {
        if (cancelled) return
        if (redirect.current !== null) {
          const uri = redirect.current
          redirect.current = null
          resuming = true
          const link = await resumeFlow(uri, configuration, connections)
          if (cancelled) return
          if (link.connection_id === null) {
            setInitialLink(link)
            setConnecting(true)
          } else {
            const connectionId = link.connection_id
            const mutation: Mutation = { kind: 'reconnect', connectionId }
            mutationInFlightRef.current = mutation
            setMutationInFlight(mutation)
            reconnectStatusRef.current = 'linking'
            reconnectFlow.current = link.flow
            setReconnectLink(link)
            setReconnectNotice({ status: 'linking', connectionId })
          }
        }
        setState({ status: 'ready', connections, configuration, loadedAttempt: attempt })
        setNow(Date.now())
      })
      .catch((error: unknown) => {
        if (cancelled) return
        if (error instanceof ApiError && error.status === 401) {
          clearSession()
          return
        }
        setState({
          status: 'error',
          message: resuming
            ? 'We couldn’t resume this bank connection. Return to Connections and start again.'
            : error instanceof ApiError ? userMessage(error) : GENERIC_ERROR_MESSAGE,
        })
      })
    return () => {
      cancelled = true
    }
  }, [attempt, clearSession])

  const autoSyncEnabled = !demoDocument && state.status === 'ready' &&
    state.configuration.auto_sync_enabled === true
  const watched = autoSyncEnabled && state.loadedAttempt === attempt &&
    !connecting && confirmingId === null && mutationInFlight === null
    ? state.connections.filter(({ status }) => status === 'active' || status === 'error')
    : []
  const canRefresh = watched.length > 0
  const pending = watched.some((connection) =>
    connection.status === 'error' ||
    connection.sync_pending ||
    connection.last_synced_at === null ||
    connection.linked_accounts.some((account) => account.sync_pending) ||
    syncInProgress(connection, syncNotice),
  )

  useEffect(() => {
    if (!canRefresh) return

    // Read Mohr's saved status only. A foreground action cancels any older read
    // and its own list reload finishes before background checks resume.
    const controller = new AbortController()
    let refreshing = false
    let checks = 0
    const refresh = async () => {
      if (document.hidden || refreshing || checks >= MAX_PENDING_CHECKS) return
      checks += 1
      refreshing = true
      try {
        const connections = await fetchPlaidConnections(controller.signal)
        if (controller.signal.aborted) return
        setState((current) => current.status === 'ready' && current.loadedAttempt === attempt
          ? { ...current, connections, refreshFailed: false }
          : current)
        setNow(Date.now())
      } catch (error) {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.status === 401) {
          clearSession()
          return
        }
        setState((current) => current.status === 'ready' && current.loadedAttempt === attempt
          ? { ...current, refreshFailed: true }
          : current)
      } finally {
        refreshing = false
      }
    }
    // A forgotten tab must not keep an idle instance awake indefinitely.
    const onReturn = () => {
      checks = 0
      void refresh()
    }
    const interval = pending ? window.setInterval(refresh, 60_000) : undefined
    window.addEventListener('focus', onReturn)
    document.addEventListener('visibilitychange', onReturn)
    return () => {
      controller.abort()
      window.clearInterval(interval)
      window.removeEventListener('focus', onReturn)
      document.removeEventListener('visibilitychange', onReturn)
    }
  }, [attempt, canRefresh, clearSession, pending])

  // A successful disconnect removes the row's controls, so focus is moved to
  // the bank's heading only after the refetched list has rendered, keyed by the
  // immutable connection id. The intent is consumed once and cleared on a list
  // error so a later unrelated refetch or Retry cannot steal focus.
  useEffect(() => {
    const connectionId = disconnectFocusRef.current
    if (connectionId === null) return
    if (state.status === 'error') {
      disconnectFocusRef.current = null
      return
    }
    if (state.status !== 'ready') return
    // Wait for the refreshed record to actually read as disconnected. An
    // unrelated refetch can land while the disconnect POST is still pending,
    // and consuming there would focus a row whose controls still exist.
    if (
      !state.connections.some(
        (connection) =>
          connection.id === connectionId && connection.status === 'disconnected',
      )
    ) {
      return
    }
    disconnectFocusRef.current = null
    // Only restore when the initiating control's removal dropped focus to the
    // body; a still-focused control means the user moved on, so leave it alone.
    if (document.activeElement !== document.body) return
    document.getElementById(`connection-heading-${connectionId}`)?.focus()
  }, [state])

  const startSync = useCallback(
    (connectionId: number, lastSyncedAt: string | null) => {
      if (mutationInFlightRef.current !== null) return
      const mutation: Mutation = { kind: 'sync', connectionId }
      mutationInFlightRef.current = mutation
      setMutationInFlight(mutation)
      setSyncNotice({ status: 'in-flight', connectionId })
      void syncPlaidConnection(connectionId)
        .then((result) => {
          if (!mountedRef.current) return
          if (mutationInFlightRef.current !== mutation) return
          mutationInFlightRef.current = null
          setMutationInFlight(null)
          if (result.status === 'processing') {
            setSyncNotice({ status: 'processing', connectionId, lastSyncedAt })
          } else {
            setSyncNotice({
              status: 'done',
              connectionId,
              added: result.added,
              modified: result.modified,
              removed: result.removed,
            })
          }
          setAttempt((current) => current + 1)
        })
        .catch((caught: unknown) => {
          if (!mountedRef.current) return
          if (mutationInFlightRef.current !== mutation) return
          mutationInFlightRef.current = null
          setMutationInFlight(null)
          if (caught instanceof ApiError && caught.status === 401) {
            setSyncNotice(null)
            clearSession()
            return
          }
          setSyncNotice({
            status: 'error',
            connectionId,
            message:
              caught instanceof ApiError
                ? userMessage(caught)
                : GENERIC_ERROR_MESSAGE,
          })
        })
    },
    [clearSession],
  )

  const handleRetry = () => {
    setSyncNotice(null)
    setState({ status: 'loading' })
    setAttempt((current) => current + 1)
  }

  const handleConnectionAdded = useCallback((failedSyncId?: number) => {
    if (failedSyncId !== undefined) {
      setSyncNotice({ status: 'saved', connectionId: failedSyncId })
    }
    setAttempt((current) => current + 1)
  }, [])

  if (state.status === 'loading') {
    return (
      <div className="screen">
        <header className="page-heading">
          <div>
            <h2>Connections</h2>
          </div>
        </header>
        <p role="status" className="notice">Loading your connections…</p>
      </div>
    )
  }

  if (state.status === 'error') {
    return (
      <div className="screen">
        <header className="page-heading">
          <div>
            <h2>Connections</h2>
          </div>
        </header>
        <div className="error-summary" role="alert">
          <p>{state.message}</p>
          <button type="button" className="btn" onClick={handleRetry}>
            Retry
          </button>
        </div>
      </div>
    )
  }

  return (
    <div
      className={`screen ${styles.page}`}
      // Capture runs before the child's own click handler, so a user click that
      // starts any mutation (including a keyboard-generated Connect click)
      // discards a pending disconnect focus intent before a handler can re-arm
      // it. A user click is the strongest signal that focus should stay put.
      onClickCapture={() => {
        disconnectFocusRef.current = null
      }}
    >
      <header className="page-heading">
        <div>
          <h2>Connections</h2>
          {autoSyncEnabled ? (
            <p className={`page-subtitle ${styles.schedule}`}>
              <strong>Automatic sync is on.</strong> Mohr checks for bank alerts every 5 minutes
              and missed updates every 6 hours while running. Checks resume after sleep.
              Banks can take longer to post transactions. Mohr retries temporary errors.
            </p>
          ) : state.connections.length > 0 && (
            <p className="page-subtitle">Review linked accounts and see when each bank last synced.</p>
          )}
          {state.refreshFailed && (
            <p role="status" className="page-subtitle">
              Couldn’t refresh bank status. Reopen this page to check again.
            </p>
          )}
        </div>
      </header>
      {!demoDocument && (
        <ConnectBankButton
          configuration={state.configuration}
          connections={state.connections}
          linkBlocked={state.configuration.environment === 'production'
            ? mutationInFlight !== null || confirmingId !== null || state.loadedAttempt !== attempt
            : mutationInFlight?.kind === 'reconnect'}
          link={initialLink}
          onLinkChange={setInitialLink}
          onBusyChange={setConnecting}
          onConnectionAdded={handleConnectionAdded}
          onRefresh={handleRetry}
        />
      )}
      {reconnectLink && reconnectNotice?.status === 'linking' && (
        <PlaidLinkDialog
          link={reconnectLink}
          onSuccess={handleReconnectSuccess}
          onExit={handleReconnectExit}
          onLoadError={handleReconnectLoadError}
        />
      )}
      {state.connections.length === 0 ? (
        <section className={`sheet ${styles.empty}`} aria-labelledby="connections-empty-title">
          <svg className={styles.illustration} aria-hidden="true" viewBox="0 0 152 68">
            <g transform="rotate(-9 33 34)">
              <rect x="7" y="9" width="51" height="46" rx="10" />
              <path d="m20 28 12.5-6L45 28v2H20zM24 34v7m5-7v7m7-7v7m5-7v7M20 45h25" />
            </g>
            <path d="M65 34h22" strokeDasharray="1 5" />
            <g transform="rotate(9 119 34)">
              <rect x="96" y="6" width="45" height="55" rx="9" />
              <path d="M107 21h22m-22 9h16m-16 9h20m-20 9h11" />
            </g>
          </svg>
          <h3 id="connections-empty-title">No bank connections yet</h3>
          <p>
            {demoDocument
              ? 'Bank linking is off in the demo. Try adding a sample account instead.'
              : state.configuration.can_connect
                ? 'Link a bank to import transactions or track them yourself.'
                : 'Linked banks and their latest updates will appear here.'}
          </p>
          {(demoDocument || state.configuration.can_connect) && (
            <Link className={styles.manual} to="/accounts#account-create-heading">
              Add an account manually
              <svg className={styles.symbol} aria-hidden="true" viewBox="0 0 24 24">
                <path d="M4 12h16m-6-6 6 6-6 6" />
              </svg>
            </Link>
          )}
        </section>
      ) : (
        <ul className={styles.list} aria-label="Bank connections">
          {state.connections.map((connection) => (
            <ConnectionCard
              key={connection.id}
              connection={connection}
              privateTrial={state.configuration.environment === 'production'}
              autoSyncEnabled={autoSyncEnabled}
              now={now}
              syncNotice={syncNotice}
              reconnectNotice={reconnectNotice}
              disconnectNotice={disconnectNotice}
              confirmingDisconnect={confirmingId === connection.id}
              mutationInFlight={mutationInFlight}
              confirmationOpen={confirmingId !== null || connecting}
              onSync={startSync}
              onReconnect={linkingEnabled(state.configuration) ? startReconnect : null}
              onOpenDisconnect={openDisconnect}
              onCancelDisconnect={cancelDisconnect}
              onConfirmDisconnect={confirmDisconnect}
              onRetryDisconnect={confirmDisconnect}
            />
          ))}
        </ul>
      )}
    </div>
  )
}
