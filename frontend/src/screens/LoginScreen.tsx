import { useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { ApiError, userMessage, type FieldErrors } from '../api/types'
import { AuthFrame, PasswordInput } from '../components/AuthFrame'
import { useAuth } from '../auth/AuthContext'
import { privatePilot } from '../auth/privatePilot'
import { GoogleSignInButton } from '../components/GoogleSignInButton'
import { privateDestination } from '../routes/guards'

interface LoginScreenState {
  from?: { pathname?: string }
  notice?: string
}

const FIELD_ERROR_SUMMARY = 'Please check the highlighted fields.'

export function LoginScreen() {
  const { login } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const state = (location.state ?? {}) as LoginScreenState
  const next = privateDestination(state)
  const googleParam = privatePilot ? null : searchParams.get('google')
  const googleNotice =
    googleParam === 'link-required'
      ? 'An account with this email already exists. Sign in with your password, then link Google from your dashboard.'
      : googleParam === 'failed'
        ? 'Google sign-in could not be completed. Please try again.'
        : null
  const [email, setEmail] = useState(privatePilot ? 'owner@mohr.invalid' : '')
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors | null>(null)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    setErrorMessage(null)
    setFieldErrors(null)
    setPending(true)
    try {
      await login(email, password)
      navigate(next, { replace: true })
    } catch (caught) {
      if (caught instanceof ApiError) {
        setErrorMessage(userMessage(caught))
        setFieldErrors(caught.fieldErrors)
      } else {
        setErrorMessage('Something went wrong. Please try again.')
      }
    } finally {
      setPending(false)
    }
  }

  const summary =
    errorMessage ??
    (fieldErrors !== null && Object.keys(fieldErrors).length > 0
      ? FIELD_ERROR_SUMMARY
      : null)

  return (
    <AuthFrame>
      <h2>{privatePilot ? 'Owner sign-in' : 'Sign in'}</h2>
      {!privatePilot && state.notice !== undefined && (
        <p className="notice" role="status">
          {state.notice}
        </p>
      )}
      {googleNotice !== null && (
        <p
          className="notice"
          role={googleParam === 'failed' ? 'alert' : 'status'}
        >
          {googleNotice}
        </p>
      )}
      {summary !== null && (
        <div className="error-summary" role="alert">
          {summary}
        </div>
      )}
      <form className="form" onSubmit={handleSubmit} noValidate>
        <div className="form-field">
          <label htmlFor="login-email">Email</label>
          <input
            id="login-email"
            className="input"
            type="email"
            name="email"
            autoComplete={privatePilot ? 'username' : 'email'}
            readOnly={privatePilot}
            required
            value={email}
            onChange={privatePilot ? undefined : (event) => setEmail(event.target.value)}
            aria-invalid={fieldErrors?.email !== undefined}
            aria-describedby={
              fieldErrors?.email !== undefined ? 'login-email-error' : undefined
            }
          />
          {fieldErrors?.email !== undefined && (
            <ul id="login-email-error" className="field-errors">
              {fieldErrors.email.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="form-field">
          <label htmlFor="login-password">{privatePilot ? 'Mohr password' : 'Password'}</label>
          <PasswordInput
            id="login-password"
            className="input"
            name="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-invalid={fieldErrors?.password !== undefined}
            aria-describedby={
              fieldErrors?.password !== undefined
                ? 'login-password-error'
                : undefined
            }
          />
          {fieldErrors?.password !== undefined && (
            <ul id="login-password-error" className="field-errors">
              {fieldErrors.password.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <button type="submit" className="btn" disabled={pending}>
          {pending ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      {!privatePilot && (
        <>
          <GoogleSignInButton intent="sign-in" next={next} />
          <p className="screen-alt">
            New to Mohr?{' '}
            <Link to="/register" state={{ from: { pathname: next } }}>
              Create an account
            </Link>
          </p>
        </>
      )}
    </AuthFrame>
  )
}
