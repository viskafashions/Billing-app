export default function Placeholder({ title, step }: { title: string; step: number }) {
  return (
    <div className="space-y-2">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="text-gray-600">Coming in Step {step}.</p>
    </div>
  )
}
