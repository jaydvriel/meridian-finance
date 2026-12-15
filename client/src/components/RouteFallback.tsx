export function RouteFallback() {
  return (
    <div className="stack-lg" aria-busy="true" aria-label="Loading page">
      <div className="stack-xs">
        <div className="skeleton-block" style={{ height: 30, width: 180, borderRadius: 'var(--radius-sm)' }} />
        <div className="skeleton-block" style={{ height: 14, width: 280, maxWidth: '80%', borderRadius: 'var(--radius-sm)' }} />
      </div>
      <div className="kpi-grid">
        {[0, 1, 2, 3].map((idx) => (
          <div key={idx} className="kpi-card">
            <div className="skeleton-block" style={{ height: 12, width: '55%' }} />
            <div className="skeleton-block" style={{ height: 28, width: '70%' }} />
            <div className="skeleton-block" style={{ height: 12, width: '60%' }} />
          </div>
        ))}
      </div>
      <div className="card">
        <div className="card-body">
          <div className="skeleton-block" style={{ height: 240, borderRadius: 'var(--radius-md)' }} />
        </div>
      </div>
    </div>
  );
}
