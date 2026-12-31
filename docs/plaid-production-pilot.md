# Private Plaid Production pilot

**Keep Production off until Rijul approves the private URL and consents to
connect his own bank.** [Issue 117](https://github.com/rijulpoudel/mohr/issues/117)
allows one owner and one initial bank connection. Mohr requests read access to
Transactions only, with up to 90 days of history. A bank connection is a Plaid
Item and can contain several accounts. Select only the intended account where
the bank offers a choice. This pilot cannot move money.

The [Sandbox contract](plaid.md) remains the historical v0.2 reference.
Passing tests and preflight establish local behavior only. Live acceptance
requires a separate, supervised run.

## 1. Isolate the deployment

- Provision a private service with a dedicated PostgreSQL database, backups,
  Django secret, token key ring, host and Production credentials. Keep the
  preview and Sandbox separate. Never copy or relabel Sandbox rows or reuse
  their credentials. Migration `0004_environment` leaves old rows in Sandbox.
  Migration `0005_link_continuation` adds temporary OAuth records.
  Migration `0006_exchange_recovery` adds a durable Production reservation.
- Keep `PLAID_ENABLED=False` and `PLAID_PRODUCTION_ENABLED=False` during
  provisioning. The default environment is `sandbox`. Use the normal deployment
  migration step and create one active owner in the private database. Obtain
  the owner's numeric database ID from that deployment.
- Restrict the browser app, admin, registration and API to the owner at the
  access gateway. The pilot ID restricts Plaid actions inside Mohr. It does
  not disable general signup. Preserve the owner's authenticated browser
  session through the bank redirect. Keep database-backed sessions.
- Use a single web process for the bounded webhook inbox. Terminate HTTPS
  at a trusted proxy that sets the forwarded scheme itself and passes the
  original host. Ensure the backend cannot be reached around the proxy.
- Disable query strings, bodies, cookies, tokens, flow headers, connection
  identifiers and bank details in proxy logs, error reports, analytics and
  session recordings. The supplied Gunicorn format records only the path.
  Verify upstream logging separately.

## 2. Check the two URLs

Replace `pilot.example.com` with the approved hostname everywhere. Check
Production access, Transactions permissions, current Trial usage and any
institution requirements in Plaid's [Launch Center](https://plaid.com/docs/launch-checklist/).

| Purpose | Example and verification |
| --- | --- |
| Browser return | Register `https://pilot.example.com/connections` in the Plaid Dashboard. Use this exact URL for initial Link and update mode. No trailing slash, extra query or fragment. Reloading this path must serve the built React app. |
| Plaid webhook | Allow an external POST to `https://pilot.example.com/api/plaid/webhooks/transactions/` through the private gateway without a login challenge. Preserve the raw body and `Plaid-Verification` header for [signature verification](https://plaid.com/docs/api/webhooks/webhook-verification/). Keep all other private routes protected. |

Mohr derives the webhook from the configured redirect origin and the existing
receiver path. A browser cannot supply either URL. An update uses the existing
Item and the same return URL.

## 3. Configure and run preflight before serving traffic

Keep the service out of rotation while staging the pilot settings. Use the
deployment secret manager. Never paste values into a ticket, test, commit,
chat, screenshot or support log.

| Server setting | Required value |
| --- | --- |
| `DJANGO_PRODUCTION`, `DJANGO_DEBUG` | `True` and `False` respectively |
| `DJANGO_ALLOWED_HOSTS` | Exact approved host such as `pilot.example.com` |
| `DJANGO_CSRF_TRUSTED_ORIGINS` | Only explicitly trusted HTTPS origins if needed |
| `DATABASE_URL`, `DJANGO_SECRET_KEY` | Private database and a stable per-deployment secret |
| `PLAID_ENV` | `production` |
| `PLAID_PILOT_USER_ID` | Positive ID of the one active owner |
| `PLAID_PILOT_ITEM_LIMIT` | Keep the default `1` for this pilot |
| `PLAID_REDIRECT_URI` | Exact HTTPS browser return above |
| `PLAID_CLIENT_ID`, `PLAID_SECRET` | Production credentials held only by the backend |
| `PLAID_TOKEN_KEYS` | Separate Fernet keys as comma-separated `key_id:key` pairs, primary first. Retain older keys until all pending removals and encrypted data have been handled. |
| `PLAID_ENABLED`, `PLAID_PRODUCTION_ENABLED` | Both `True` only for an approved private Production configuration |

From `backend/` with the deployed Python environment, run these read-only
checks after the normal migration step.

```sh
python manage.py check --deploy
python manage.py migrate --check
python manage.py plaid_preflight
```

Review deployment warnings. Stop on any failed check. The preflight command
reports booleans and aggregate counts without contacting Plaid. For the first
connection, confirm the pilot user is active, foreign connections and handles
are zero, Production connections are zero and `item_capacity_available` is
true. An existing connection can be repaired at capacity, so capacity alone
does not determine the exit code. The command cannot validate credentials,
the Dashboard allowlist, actual Trial usage or public reachability.

## 4. Supervise the first connection

1. Verify the private hostname and the owner's session. Under Connections,
   check that the environment is Production and the real-data consent is
   clear. Stop on a Sandbox label, an unavailable configuration or unexpected
   data. The authenticated `GET /api/plaid/configuration/` reports only
   `environment`, `can_connect` and `item_limit`.
2. Let the owner start Link, review permissions and complete the bank's
   consent flow. Never enter credentials on behalf of the owner. Keep the
   original tab and return to `/connections`.
3. Confirm one connection and the expected accounts. Use manual sync.
   A `202` means history is still processing. A `200` means the history
   window reached the opening-balance anchor. Verified webhooks can mark
   a sync due. They do not import transactions themselves. Check the imported
   balances privately and verify a later sync does not duplicate records.
4. If the bank requests reauthorization, use the existing connection's repair
   action. [Update mode](https://plaid.com/docs/link/update-mode/) reuses the
   Item. Mohr verifies its health before marking a sync due. A repair needs
   no second public-token exchange.
5. Record the date, reviewed commit, pass or fail for each step, and which
   steps remain unobserved. Keep identifiers, balances, callback URLs with
   state and screenshots out of the record. Do not create another connection
   just to exercise an unobserved flow.

## 5. Recover or stop

**Interrupted return.** The tab keeps only a random UUID in session storage.
The authenticated, CSRF-protected Link requests bind `X-Mohr-Plaid-Flow` to
the session, owner, environment and redirect. The backend stores only a
digest and an encrypted Link token, scoped to an initial lease or an existing
connection. `POST /api/plaid/link-resume/` returns the original token once for
[OAuth reinitialization](https://plaid.com/docs/link/oauth/) and rotates the
initial exchange handle. The effective lifetime ends after 30 minutes or at
the provider's earlier expiry. `POST /api/plaid/link-cancel/` can release the
matching lease even after resume. A second initial attempt can return `409`
while a lease is open. Avoid repeated starts. Check Dashboard usage after an
abandoned attempt before trying again.

**Failed or uncertain exchange.** Run `python manage.py plaid_preflight`
before attempting another connection. Mohr reserves the pilot slot as it
consumes the exchange handle. It saves the returned Item ID and access token
together under encryption before requesting Item details. An uncertain
provider response, failed lookup or failed local save leaves a reservation.
This blocks new connections and exchanges, even after Link expires. Routine
cleanup preserves the reservation. No recovery action removes a bank Item.

If `unresolved_production_exchanges` is nonzero, keep browser traffic paused
and let in-flight requests finish. Confirm the environment, original owner,
database and key ring. Review the outcome privately with the owner.

1. If the owner wants to finish the connection, run
   `python manage.py recover_plaid_exchange --resume`. This can contact
   Production to read Item details. It retries the local save without a new
   Link or token exchange. A valid repair updates the existing connection
   and preserves ledger history. A foreign or disconnected Item stays blocked.
2. If the request timed out before a token was stored, or the retry fails,
   keep the reservation. Work with the owner and Plaid to verify the remote
   outcome. Confirm that there is no orphaned Item or unresolved access grant.
   Protect any existing working connection. Never revoke it to clear an error.
3. Only after independent confirmation of external resolution, an operator
   may run `python manage.py recover_plaid_exchange --confirm-reconciled`.
   This irreversibly discards the local reservation and any encrypted recovery
   data. It makes no provider call and leaves existing connections untouched.
4. Repeat preflight. Resume traffic only when the checks pass and the saved
   connection count agrees with the owner and Dashboard.

**Routine maintenance.** Run `python manage.py cleanup_plaid_state` regularly
as part of deployment maintenance. It clears expired continuations, spent
handles and old processed webhooks in bounded batches. Inspect counts only.
This command makes no provider call.

**Disconnect.** The owner can disconnect locally while the pilot is enabled.
Mohr archives linked accounts, keeps ledger history and moves the encrypted
token to a removal queue. Confirm remote removal separately. Only for a
previously authorized disconnect, `python manage.py process_plaid_removals`
retries due pending requests and **can contact Production**. Investigate
failed removals with the correct key ring and provider dashboard. Never
delete a pending removal record to silence a failure. Disconnected Items
still count against Mohr's cap. [Plaid's removal documentation](https://plaid.com/docs/api/items/#itemremove)
also explains why removing a Trial Item does not restore Trial capacity.

**Emergency stop.** Block pilot traffic, pause removal retries, set both
Plaid enable flags to `False` and restart. Preserve the database, key ring
and pending removals. Disabling the integration does not revoke an existing
bank grant. Reconcile access with the owner and provider before restoring
service. Never point Sandbox or a pre-pilot build at this database.
