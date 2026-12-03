import type { ReactNode } from 'react'

export default function Modal({
  title, onClose, children, wide,
}: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-3 md:p-8"
      onClick={onClose}
    >
      <div
        className={`w-full ${wide ? 'max-w-4xl' : 'max-w-xl'} rounded-xl bg-white p-4 shadow md:p-6`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button onClick={onClose} className="rounded border px-3 py-1 text-sm">Close</button>
        </div>
        {children}
      </div>
    </div>
  )
}
