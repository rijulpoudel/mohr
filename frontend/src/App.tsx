import { lazy, Suspense, type ComponentType } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AuthProvider } from './auth/AuthProvider'
import { privatePilot } from './auth/privatePilot'
import { AppShell } from './AppShell'
import { demoDocument } from './demo/mode'
import { GuestRoute, HomeRoute, ProtectedRoute } from './routes/guards'
import { LoginScreen } from './screens/LoginScreen'
import { NotFoundScreen } from './screens/NotFoundScreen'
import { LandingScreen } from './screens/LandingScreen'
import { DashboardScreen } from './screens/DashboardScreen'
import { RegisterScreen } from './screens/RegisterScreen'

function PageLoadError() {
  return (
    <div className="screen" role="alert">
      <p>We couldn’t load this page. Check your connection and reload to try again.</p>
      <button type="button" className="btn" onClick={() => window.location.reload()}>
        Reload page
      </button>
    </div>
  )
}

// Keep the shell and session guards mounted while the requested page loads.
// Reloading also picks up new asset URLs after a deployment.
function lazyScreen(load: () => Promise<ComponentType>) {
  const Screen = lazy(async () => {
    try {
      return { default: await load() }
    } catch {
      return { default: PageLoadError }
    }
  })
  return function LazyScreen() {
    return (
      <Suspense fallback={<p className="screen" role="status">Loading…</p>}>
        <Screen />
      </Suspense>
    )
  }
}

const CashFlowScreen = lazyScreen(
  async () => (await import('./screens/CashFlowScreen')).CashFlowScreen,
)
const AccountsScreen = lazyScreen(
  async () => (await import('./screens/AccountsScreen')).AccountsScreen,
)
const ConnectionsScreen = lazyScreen(
  async () => (await import('./screens/ConnectionsScreen')).ConnectionsScreen,
)
const CategoriesScreen = lazyScreen(
  async () => (await import('./screens/CategoriesScreen')).CategoriesScreen,
)
const TransactionsScreen = lazyScreen(
  async () => (await import('./screens/TransactionsScreen')).TransactionsScreen,
)
const BudgetsScreen = lazyScreen(
  async () => (await import('./screens/BudgetsScreen')).BudgetsScreen,
)
const BillsScreen = lazyScreen(
  async () => (await import('./screens/BillsScreen')).BillsScreen,
)
const SafeToSpendScreen = lazyScreen(
  async () => (await import('./screens/SafeToSpendScreen')).SafeToSpendScreen,
)

function App() {
  return (
    <AuthProvider>
      <BrowserRouter basename={demoDocument ? '/demo' : '/'}>
        <Routes>
          <Route element={<AppShell />}>
            <Route
              path="/login"
              element={
                <GuestRoute>
                  <LoginScreen />
                </GuestRoute>
              }
            />
            {!privatePilot && (
              <Route
                path="/register"
                element={
                  <GuestRoute>
                    <RegisterScreen />
                  </GuestRoute>
                }
              />
            )}
            <Route
              path="/"
              element={
                <HomeRoute
                  guest={privatePilot ? <Navigate to="/login" replace /> : <LandingScreen />}
                  authenticated={<DashboardScreen />}
                />
              }
            />
            <Route
              path="/cash-flow"
              element={
                <ProtectedRoute>
                  <CashFlowScreen />
                </ProtectedRoute>
              }
            />
            <Route
              path="/accounts"
              element={
                <ProtectedRoute>
                  <AccountsScreen />
                </ProtectedRoute>
              }
            />
            <Route
              path="/connections"
              element={
                <ProtectedRoute>
                  <ConnectionsScreen />
                </ProtectedRoute>
              }
            />
            <Route
              path="/categories"
              element={
                <ProtectedRoute>
                  <CategoriesScreen />
                </ProtectedRoute>
              }
            />
            <Route
              path="/transactions"
              element={
                <ProtectedRoute>
                  <TransactionsScreen />
                </ProtectedRoute>
              }
            />
            <Route
              path="/budgets"
              element={
                <ProtectedRoute>
                  <BudgetsScreen />
                </ProtectedRoute>
              }
            />
            <Route path="/bills" element={<ProtectedRoute><BillsScreen /></ProtectedRoute>} />
            <Route path="/safe-to-spend" element={<ProtectedRoute><SafeToSpendScreen /></ProtectedRoute>} />
            <Route path="*" element={<NotFoundScreen />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  )
}

export default App
