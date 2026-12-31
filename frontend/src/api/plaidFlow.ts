import {
  cancelPlaidLink,
  resumePlaidLink,
  type PlaidConfiguration,
  type PlaidConnection,
  type PlaidConnectionStatus,
} from './plaid'
import { ApiError } from './types'

const FLOW_KEY = 'mohr:plaid-flow'

export interface BankLink {
  flow: string
  link_token: string
  receivedRedirectUri?: string
}

export interface InitialLink extends BankLink {
  exchange_handle: string
}

export function canReconnect(status: PlaidConnectionStatus): boolean {
  return status === 'updating' || status === 'error' || status === 'revoked'
}

export function linkingEnabled(configuration: PlaidConfiguration): boolean {
  return configuration.environment === 'production'
    ? configuration.item_limit !== null
    : configuration.can_connect
}

// Credentials stay on the server during navigation. Each tab keeps only its
// random identifier, which also requires the original authenticated session.
export function beginFlow(): string {
  const flow = crypto.randomUUID()
  sessionStorage.setItem(FLOW_KEY, flow)
  return flow
}

export function forgetFlow(flow?: string): void {
  try {
    if (flow === undefined || sessionStorage.getItem(FLOW_KEY) === flow) {
      sessionStorage.removeItem(FLOW_KEY)
    }
  } catch {
    // Browser storage can become unavailable while the bank window is open.
  }
}

export function cancelFlow(flow: string): Promise<void> {
  forgetFlow(flow)
  // Failed cancellations expire on the server. Never retry a provider action.
  return cancelPlaidLink(flow).catch(() => undefined)
}

export async function resumeFlow(
  receivedRedirectUri: string,
  configuration: PlaidConfiguration,
  connections: PlaidConnection[],
) {
  const flow = sessionStorage.getItem(FLOW_KEY)
  if (!flow) throw new Error('Missing bank connection attempt')
  try {
    const url = new URL(receivedRedirectUri)
    if (
      url.origin !== window.location.origin ||
      url.pathname !== '/connections' ||
      !/^\?oauth_state_id=[a-zA-Z0-9_-]{1,512}$/.test(url.search) ||
      receivedRedirectUri.includes('#') ||
      !linkingEnabled(configuration)
    ) {
      throw new Error('Invalid bank redirect')
    }

    // A pending initial attempt can reserve the last slot, so can_connect
    // applies only to new attempts. The server validates this continuation.
    const result = await resumePlaidLink(flow)
    if (
      result.environment !== configuration.environment ||
      Date.parse(result.expiration) <= Date.now() ||
      // A webhook can restore active status while the user is at the bank.
      (result.connection_id !== null &&
        !connections.some(
          (bank) => bank.id === result.connection_id && bank.status !== 'disconnected',
        ))
    ) {
      throw new Error('Invalid bank connection attempt')
    }
    return { ...result, flow, receivedRedirectUri }
  } catch (error) {
    // A duplicated tab can inherit sessionStorage. A consumed continuation
    // returns 404 and may still be in use by the first tab.
    if (error instanceof ApiError && (error.status === 401 || error.status === 404)) {
      forgetFlow(flow)
    } else {
      await cancelFlow(flow)
    }
    throw error
  }
}
