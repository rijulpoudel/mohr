import { useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { ApiError, userMessage, type FieldErrors } from '../api/types'
import { AuthFrame, PasswordInput } from '../components/AuthFrame'
import { useAuth } from '../auth/AuthContext'
import { GoogleSignInButton } from '../components/GoogleSignInButton'
import { privateDestination } from '../routes/guards'

const FIELD_ERROR_SUMMARY = 'Please check the highlighted fields.'

export function RegisterScreen() {
  const { register } = useAuth()
  const navigate = useNavigate()
  const { state } = useLocation()
  const from = { pathname: privateDestination(state) }
  const [email, setEmail] = useState('')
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
      await register(email, password)
      navigate('/login', {
        state: { from, notice: 'Account created. Sign in to continue.' },
      })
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
    <AuthFrame create>
      <h2>Create account</h2>
      {summary !== null && (
        <div className="error-summary" role="alert">
          {summary}
        </div>
      )}
      <form className="form" onSubmit={handleSubmit} noValidate>
        <div className="form-field">
          <label htmlFor="register-email">Email</label>
          <input
            id="register-email"
            className="input"
            type="email"
            name="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            aria-invalid={fieldErrors?.email !== undefined}
            aria-describedby={
              fieldErrors?.email !== undefined ? 'register-email-error' : undefined
            }
          />
          {fieldErrors?.email !== undefined && (
            <ul id="register-email-error" className="field-errors">
              {fieldErrors.email.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="form-field">
          <label htmlFor="register-password">Password</label>
          <PasswordInput
            id="register-password"
            className="input"
            name="password"
            autoComplete="new-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-invalid={fieldErrors?.password !== undefined}
            aria-describedby={
              fieldErrors?.password !== undefined
                ? 'register-password-error'
                : 'register-password-hint'
            }
          />
          {fieldErrors?.password === undefined && (
            <p className="field-hint" id="register-password-hint">
              Use at least 8 characters. Avoid common passwords.
            </p>
          )}
          {fieldErrors?.password !== undefined && (
            <ul id="register-password-error" className="field-errors">
              {fieldErrors.password.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
        <button type="submit" className="btn" disabled={pending}>
          {pending ? 'Creating account…' : 'Create account'}
        </button>
      </form>
      <GoogleSignInButton intent="sign-in" next={from.pathname} />
      <p className="screen-alt">
        Already have an account?{' '}
        <Link to="/login" state={{ from }}>Sign in</Link>
      </p>
    </AuthFrame>
  )
}
