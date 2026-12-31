# Google sign-in

Mohr supports optional **Continue with Google** sign-in through Google OpenID
Connect (authorization-code flow, `openid email` scope). It is disabled by
default and changes nothing about password sign-in when it is off.

## Configuration

Configure these variables on the server.

| Variable | Required | Meaning |
| --- | --- | --- |
| `GOOGLE_AUTH_ENABLED` | no (default `False`) | Enables the feature. |
| `GOOGLE_CLIENT_ID` | when enabled | OAuth client ID from the Google Cloud console. |
| `GOOGLE_CLIENT_SECRET` | when enabled | OAuth client secret. Keep it on the server. |
| `GOOGLE_REDIRECT_URI` | when enabled | Must be an absolute URL whose exact path is `/api/auth/google/callback/` and match an authorized redirect URI in Google. |

When `GOOGLE_AUTH_ENABLED` is true, Django fails to start unless the client
ID and secret are non-empty, the redirect URI has no surrounding whitespace,
userinfo, query, or fragment, its exact path is `/api/auth/google/callback/`,
its port (if present) is valid, and the session engine is the default database
engine. In production the redirect URI must use `https` and its host must be
one of `DJANGO_ALLOWED_HOSTS`. Outside production an `http://localhost` or
`http://127.0.0.1` redirect is allowed for a real local dev client.

The operator creates the Google OAuth client and its consent screen in the
Google Cloud console. Mohr ships no provider credentials and cannot complete
a real Google sign-in without that operator setup.

## Flow

1. Both `/login` and `/register` read `GET /api/auth/google/config/`. They show
   **Continue with Google** only when the server confirms it is enabled.
   Both use the same sign-in flow for new and returning users. Password
   forms remain available if Google is disabled or the request fails.
   Switching between these screens preserves an allowed private path,
   including after password registration. Other paths fall back to `/`.
2. `POST /api/auth/google/start/` (CSRF-protected, also for anonymous
   callers) accepts an `intent` of `sign-in` or `link` and an optional `next`
   from Mohr's own private paths. It stores a one-time `state`, `nonce`,
   intended destination, and (for linking) the current actor in the database
   session, then returns the fixed Google authorization URL.
3. Google redirects back to `GET /api/auth/google/callback/` with the
   `state` and a one-time `code` or an error. Canceling consent ends the
   matching attempt. Mohr skips the exchange if an error is present, even
   when a code also arrives. A mismatched state leaves the valid attempt
   available.
4. The callback atomically claims and deletes the stored flow from the locked
   session row **before** any network call, then exchanges the code, fetches
   Google's JWKS, and verifies the RS256 ID token against the fixed Google
   endpoints. The nonce, exact audience (a single string equal to the app's
   client ID), issuer allowlist, integer `iat`/`exp`, subject, and a literal
   `email_verified == true` are all required. When Google includes an `azp`,
   it must be that same client ID.
5. Mohr uses the verified subject to find the account.

   - A known subject signs the existing active user in.
   - An unknown subject with no local email creates a local user with an
     unusable password and stores the subject.
   - An unknown subject whose email already exists sends the browser to
     `/login?google=link-required`. The owner must sign in with their password
     and explicitly link Google.

6. The response is a fixed internal redirect (success destination or
   `/login?google=failed` / `/login?google=link-required`) with
   `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. If a link
   fails and the original session is active, the dashboard shows a retry
   message beside the link button.

## Security properties

- Google identity is resolved by the stable `sub` claim only. No identity is
  ever keyed on an unverified email.
- Email addresses are never merged automatically between a password account
  and a Google account.
- Linking refuses a subject already owned by another user and refuses to
  replace an existing different subject. The primary email and financial
  owner never change. The actor is re-authenticated through Django's session
  hash check after the flow claims the session, so a password change during
  consent invalidates the link even if the old database session survives.
- An intentional link reloads and locks the actor inside a transaction before
  writing `google_sub`, so a stale in-memory actor cannot overwrite a link made
  while consent was in flight.
- The one-use flow lives in the platform database session and is claimed once
  under a row lock. Replays, expired flows, deleted sessions, and changed
  link actors fail closed and never resurrect a logged-out session.
- The browser carries `state` and `nonce` to Google and returns with `state`
  and a code or error. Mohr exchanges the code on the server, discards the
  tokens and stores the verified subject in `google_sub`. A new account
  also uses the verified email.
- Gunicorn omits query strings from its access logs. Configure proxies
  and monitoring tools to omit callback query strings too.

## Acceptance before rollout

Run the backend checks in `backend/` against an isolated PostgreSQL test
database and the frontend checks in `frontend/`. These tests use local doubles
and need no Google credentials.

```sh
python manage.py test users.tests_google tests.test_settings.GoogleSettingsTests
```

```sh
npm run test:run -- GoogleSignInButton LoginScreen RegisterScreen
```

Real consent still needs an operator-configured test client. Use a staging
site with synthetic records and dedicated test users. Run the following
checks on desktop and mobile.

1. Leave Google off. Confirm password registration, sign-in and sign-out
   work. Check that Google is hidden on both forms and the dashboard.
2. Register the exact callback URL on the staging site's origin in the
   Google client. Set the server variables above, enable Google and restart
   the service. Open `/accounts` while signed out. Choose **Continue with
   Google**, cancel consent and confirm you return to sign-in with a retry
   message.
3. Reopen `/accounts` and choose **Create an account**. On registration,
   choose **Continue with Google** with a fresh test identity and confirm
   you land on Accounts. Add a test record, sign out and sign in with the
   same identity. Confirm the record is still there and sign out.
4. Try to sign in with a second Google identity whose email matches an
   existing password account. Expect a prompt to use the password. Sign in
   with that password, choose **Link Google account** and cancel. Confirm the
   original account stays signed in and offers a retry.
5. Retry with the first identity. Confirm linking fails and the second
   account stays selected. Then link the second identity, sign out and use
   Google to return. Confirm the original email and records are unchanged
   and the first account's record is absent.
6. Set `GOOGLE_AUTH_ENABLED=False`, restart and repeat step 1. Google-only
   accounts have no usable password. Before wider rollout, verify how those
   users can regain access if Google is disabled.

Record the revision, device, browser and pass or fail for each step. Keep
emails, callback URLs, cookies, credentials and tokens out of the report.
