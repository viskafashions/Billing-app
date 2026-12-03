import { useAuth } from '../lib/auth'

export default function Dashboard() {
  const { name, role } = useAuth()
  return (
    <div className="space-y-2">
      <h1 className="text-2xl font-semibold">Welcome{name ? `, ${name}` : ''}</h1>
      <p className="text-gray-600">
        You are logged in as <b>{role}</b>. Login and roles are working.
      </p>
    </div>
  )
}
