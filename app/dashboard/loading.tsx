export default function DashboardLoading() {
  return (
    <div className="mx-auto max-w-6xl space-y-5" aria-busy="true" aria-live="polite">
      <div className="h-8 w-1/3 skeleton" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-24 skeleton" />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <div className="h-64 skeleton" />
        <div className="h-64 skeleton" />
      </div>
      <span className="sr-only">Loading dashboard…</span>
    </div>
  );
}
