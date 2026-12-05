import { useState } from 'react'
import { NavLink, Outlet } from 'react-router-dom'
import { useAuth } from '../lib/auth'

const links = [
  { to: '/', label: 'Dashboard', ownerOnly: false },
  { to: '/billing', label: 'Billing', ownerOnly: false },
  { to: '/bills', label: 'Bills', ownerOnly: false },
  { to: '/products', label: 'Products', ownerOnly: false },
  { to: '/customers', label: 'Customers', ownerOnly: false },
  { to: '/purchases', label: 'Purchases', ownerOnly: true },
  { to: '/orders', label: 'Online orders', ownerOnly: false },
  { to: '/services', label: 'Services', ownerOnly: true },
  { to: '/shopify', label: 'Shopify', ownerOnly: true },
  { to: '/reports', label: 'Reports', ownerOnly: true },
  { to: '/settings', label: 'Settings', ownerOnly: true },
]

export default function Layout() {
  const { role, name, session, signOut } = useAuth()
  const [open, setOpen] = useState(false)

  return (
    <div className="min-h-screen md:flex">
      {/* Mobile top bar */}
      <div className="flex items-center justify-between bg-gray-900 px-4 py-3 text-white md:hidden">
        <span className="font-semibold">Shop Billing</span>
        <button onClick={() => setOpen(!open)} className="rounded border border-white/40 px-3 py-1">
          Menu
        </button>
      </div>

      {/* Sidebar */}
      <aside
        className={`${open ? 'block' : 'hidden'} bg-gray-900 text-gray-100 md:block md:w-56 md:min-h-screen md:shrink-0`}
      >
        <div className="hidden px-4 py-4 text-lg font-semibold md:block">Shop Billing</div>
        <nav className="flex flex-col px-2 pb-2">
          {links
            .filter((l) => !l.ownerOnly || role === 'owner')
            .map((l) => (
              <NavLink
                key={l.to}
                to={l.to}
                end={l.to === '/'}
                onClick={() => setOpen(false)}
                className={({ isActive }) =>
                  `rounded px-3 py-2 ${isActive ? 'bg-white/15' : 'hover:bg-white/10'}`
                }
              >
                {l.label}
              </NavLink>
            ))}
        </nav>
        <div className="border-t border-white/10 px-4 py-3 text-sm">
          <div className="truncate">{name || session?.user.email}</div>
          <div className="mb-2 text-gray-400 capitalize">{role}</div>
          <button onClick={signOut} className="rounded border border-white/40 px-3 py-1">
            Sign out
          </button>
        </div>
      </aside>

      <main className="flex-1 p-4 md:p-6">
        <Outlet />
      </main>
    </div>
  )
}
