# Private Plaid Production pilot

**Keep Production off until Rijul approves the private URL and consents to
connect his own bank.** [Issue 117](https://github.com/rijulpoudel/mohr/issues/117)
established a single owner with one initial bank. [Issue 177](https://github.com/rijulpoudel/mohr/issues/177)
adds an explicit limit for additional banks for that owner. Mohr requests read access to
Transactions only, with up to 90 days of history. A bank connection is a Plaid
Item and can contain several accounts. Select only the intended account where
the bank offers a choice. This pilot cannot move money.

The [Sandbox contract](plaid.md) remains the historical v0.2 reference.
Passing tests and preflight establish local behavior only. Live acceptance
requires a separate, supervised run.

## 1. Isolate the deployment

### Render Free and Neon Free

1. Create a new empty Neon Free project. Confirm the project's restore window
   and backup plan before connecting a bank. Copy its TLS connection string
   directly into the private service's `DATABASE_URL` prompt. Never reuse the
   public database, its credentials, or a branch containing existing data.
2. In Render, create a **new** Blueprint from main with path
   [render.pilot.yaml](../render.pilot.yaml). Check that it lists one Free
   web service, no disks or databases, no previews and no paid resources.
   Keep the existing public Blueprint on [render.yaml](../render.yaml).
3. The private Blueprint sets `MOHR_PRIVATE_PILOT=True`. Render generates
   independent Django, password and token secrets. After migrations,
   `bootstrap_pilot` creates one non-staff owner in an empty user database.
   It refuses unrelated users even if the ID or email matches. The private
   site blocks admin, signup, social login and the demo. Only the sign-in
   shell, static assets, health, authentication bootstrap and verified
   webhook receiver need to be reachable before login.
4. Verify a signed-out visit redirects to `/login`, registration and demo
   return 404 and the bank API returns 401. The owner signs in with the
   fixed alias `owner@mohr.invalid` and the generated `MOHR_PILOT_PASSWORD`
   in the private Render environment. Rotate that value and redeploy to
   revoke existing sessions. Leave the token seed stable.
5. Confirm the hostname with the owner. Register the return URL in Plaid,
   then follow sections 2 and 3. No Plaid key or enable flag ships in the
   Blueprint. Use only a confirmed [Trial](https://plaid.com/docs/quickstart/)
   with Production Transactions access for a free real-bank pilot.

### Deployment controls

- Provision a private service with a dedicated PostgreSQL database, backups,
  Django secret, token key ring, host and Production credentials. Keep the
  preview and Sandbox separate. Never copy or relabel Sandbox rows or reuse
  their credentials. Migration `0004_environment` leaves old rows in Sandbox.
  Migration `0005_link_continuation` adds temporary OAuth records.
  Migration `0006_exchange_recovery` adds a durable Production reservation.
  Migration `0007_auto_sync` adds four nullable scheduling and concurrency fields.
- Keep `PLAID_ENABLED=False` and `PLAID_PRODUCTION_ENABLED=False` during
  provisioning. The private Blueprint selects `production` with both flags off.
- The pilot ID alone only restricts Plaid actions. Enforce owner access
  with the private middleware. Preserve the owner's authenticated browser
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
| `PLAID_PILOT_ITEM_LIMIT` | Maximum local connections from 1 to 10. Defaults to 1. Set on the private service only. |
| `PLAID_REDIRECT_URI` | Defaults to the exact HTTPS return above on the private single-host deployment |
| `PLAID_CLIENT_ID`, `PLAID_SECRET` | Production credentials held only by the backend |
| `MOHR_PILOT_TOKEN_SEED` | Keep Render's independent 256-bit generated secret. The private service encodes the SHA-256 digest of its UTF-8 text as a URL-safe Fernet key named `pilot-v1`. Explicit `PLAID_TOKEN_KEYS` takes precedence. Include the original key when rotating until no data or pending removal needs it. |
| `PLAID_ENABLED`, `PLAID_PRODUCTION_ENABLED` | Both `True` only for an approved private Production configuration |
| `PLAID_AUTO_SYNC_ENABLED` | Set to `True` with the two enable flags to start automatic sync. Defaults to `False`. |

On Render Free, save the two Production credentials and the three enable
flags on the private service together. The Gunicorn master runs
`plaid_preflight --allow-pending-exchange` after owner provisioning and before
listening when Plaid is enabled. This allows access to existing data while
a valid unresolved exchange blocks new links. Other failures prevent startup.
Keep the operator check below strict. There is no need for a paid
worker or a web-accessible administration endpoint.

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
   data. The authenticated `GET /api/plaid/configuration/` reports
   `environment`, `can_connect`, `item_limit` and an optional `auto_sync_enabled`.
2. Let the owner start Link, review permissions and complete the bank's
   consent flow. Never enter credentials on behalf of the owner. Keep the
   original tab and return to `/connections`.
3. Confirm one connection and the expected accounts. Check automatic
   import and the manual sync fallback.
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

### Additional banks

Deploy the migrations and server first. Verify the revision is live, then
raise `PLAID_PILOT_ITEM_LIMIT` in the private service environment. The
[Blueprint](../render.pilot.yaml) leaves that value under operator control.
Before rolling back to a single-bank version, check the number of connected
banks and the setting. An old release can refuse to start above one.

Check actual Trial usage in the Plaid Dashboard before each new bank.
Mohr shows the local cap. An institution may already contain several
accounts. Use repair for a returning bank, even at capacity. For a different
bank, confirm the institution in Link. Mohr checks for an existing match
before exchange and verifies the institution with Plaid afterward.
If the response is interrupted, refresh Connections and check for a saved
bank first. For a saved bank with an import failure, use **Sync now**.
Follow the recovery steps below if there is an unresolved exchange.

### Older Origin transactions

Finish importing bank history first. The authenticated owner can submit
normalized rows to `POST /api/transactions/origin/preview/` and confirm the
same rows with the returned token at `POST /api/transactions/origin/import/`.
Each batch allows up to 3,000 rows and 2 MiB. A review expires after 15
minutes or when the accepted set changes. The preview saves no transactions.

The import skips the last 90 days and any older period already covered by
bank history, across all accounts. It also skips repeated Origin rows and
possible manual or bank matches on date, direction and amount. This may
omit distinct transactions. Check the review totals before confirming.
Accepted history goes into archived accounts and leaves current balances
unchanged. Keep exports and review tokens out of support reports.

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

**Emergency stop.** Block pilot traffic, pause removal retries, set
`PLAID_AUTO_SYNC_ENABLED` and both Plaid enable flags to `False` and restart.
Leave owner protection on. Preserve the database, key ring
and pending removals. Disabling the integration does not revoke an existing
bank grant. Reconcile access with the owner and provider before restoring
service. Never point Sandbox or a pre-pilot build at this database.

## Automatic sync

The Gunicorn master starts one scheduler when enabled. It checks at startup
and waits five minutes between completed batches. [Render Free](https://render.com/docs/free)
sleeps after 15 idle minutes and shares free hours across the workspace.
No timer runs during sleep. A visit or webhook can wake the service.
The bank sets its own refresh schedule.

- Each batch handles new Items, incomplete imports, verified alerts and
  retryable failures. A six-hour fallback catches missed notifications.
  Repeated transaction alerts can carry identical bodies. The inbox uses
  the verified body digest and signed issue time to identify a delivery.
  Replaying a delivery cannot reapply a charge.
- Batches use the same cursor and opening-balance rules as manual sync.
  An overlapping manual request returns 202. A late provider response
  cannot replace a newer run or import after a disconnect. A crash leaves
  a claim that expires after 15 minutes. Failed attempts back off from
  five minutes to six hours. Revoked and disconnected Items are skipped.
- A GET only shows stored state. No browser timer calls Plaid. The worker
  uses Transactions Sync without requesting a paid on-demand refresh.
  Leave the service asleep when idle. No keep-alive traffic is required.
- With an authorized operator shell, `python manage.py sync_plaid_due --dry-run`
  reports a bounded eligible count without contacting Plaid. Removing
  `--dry-run` can contact Production. The default batch is five, with
  `--batch-size` between 1 and 25. To pause only scheduled work, set
  `PLAID_AUTO_SYNC_ENABLED=False` and restart.
