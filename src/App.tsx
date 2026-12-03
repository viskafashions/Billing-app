import { Navigate, Route, Routes } from 'react-router-dom'
import { useAuth } from './lib/auth'
import Layout from './components/Layout'
import Login from './pages/Login'
import Dashboard from './pages/Dashboard'
import Products from './pages/Products'
import Billing from './pages/Billing'
import Bills from './pages/Bills'
import Settings from './pages/Settings'
import { SettingsProvider } from './lib/settings'
import Placeholder from './pages/Placeholder'

export default function App() {
  const { session, role, loading } = useAuth()

  if (loading) {
    return <div className="p-6 text-gray-500">Loading...</div>
  }

  if (!session) {
    return (
      <Routes>
        <Route path="*" element={<Login />} />
      </Routes>
    )
  }

  if (!role) {
    return <NoAccess />
  }

  const ownerOnly = (el: JSX.Element) => (role === 'owner' ? el : <Navigate to="/" replace />)

  return (
    <SettingsProvider>
    <Routes>
      <Route element={<Layout />}>
        <Route path="/" element={<Dashboard />} />
        <Route path="/products" element={<Products />} />
        <Route path="/billing" element={<Billing />} />
        <Route path="/bills" element={<Bills />} />
        <Route path="/customers" element={<Placeholder title="Customers and dues" step={5} />} />
        <Route path="/purchases" element={<Placeholder title="Purchases" step={5} />} />
        <Route path="/orders" element={<Placeholder title="Online orders" step={6} />} />
        <Route path="/reports" element={ownerOnly(<Placeholder title="Reports" step={7} />)} />
        <Route path="/settings" element={ownerOnly(<Settings />)} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
    </SettingsProvider>
  )
}

function NoAccess() {
  const { signOut } = useAuth()
  return (
    <div className="min-h-screen flex items-center justify-center p-6">
      <div className="max-w-sm text-center space-y-3">
        <h1 className="text-xl font-semibold">No access yet</h1>
        <p className="text-gray-600">
          Your login works but no role is set. Ask the shop owner to give you a role.
        </p>
        <button onClick={signOut} className="rounded bg-gray-900 px-4 py-2 text-white">
          Sign out
        </button>
      </div>
    </div>
  )
}
