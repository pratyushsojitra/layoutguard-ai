import type { ReactNode } from 'react';

interface OrbitalSpinnerProps {
  size?: 'sm' | 'md' | 'lg' | undefined;
}

export function OrbitalSpinner({ size = 'sm' }: OrbitalSpinnerProps) {
  const px = size === 'sm' ? 15 : size === 'md' ? 22 : 34;
  return (
    <span
      className={`lg-spinner lg-spinner-${size}`}
      style={{ width: px, height: px }}
      aria-hidden="true"
    >
      <span className="lg-spinner-outer" />
      <span className="lg-spinner-inner" />
    </span>
  );
}

interface ButtonLoaderProps {
  loading: boolean;
  loadingLabel: string;
  children: ReactNode;
}

export function ButtonLoader({ loading, loadingLabel, children }: ButtonLoaderProps) {
  if (!loading) return <>{children}</>;
  return (
    <span className="lg-btn-loading">
      <OrbitalSpinner size="sm" />
      <span>{loadingLabel}</span>
    </span>
  );
}

interface ScanRadarLoaderProps {
  title: string;
  subtitle: string;
  badgeText?: string | undefined;
}

export function ScanRadarLoader({ title, subtitle, badgeText = 'LIVE' }: ScanRadarLoaderProps) {
  return (
    <div className="lg-scan-loader" role="status" aria-live="polite">
      <div className="lg-scan-beam" aria-hidden="true" />
      <div className="lg-scan-loader-inner">
        <OrbitalSpinner size="md" />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="row" style={{ gap: 8, marginBottom: 2 }}>
            <strong style={{ fontSize: 13.5 }}>{title}</strong>
            <span className="badge indigo">{badgeText}</span>
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{subtitle}</div>
        </div>
      </div>
    </div>
  );
}

export function DashboardSkeleton() {
  return (
    <div className="lg-skeleton-wrap" aria-label="Loading workspace dashboard">
      <div className="grid-4" style={{ marginBottom: 20 }}>
        {[0, 1, 2, 3].map((idx) => (
          <div key={idx} className="card">
            <div className="lg-skel lg-skel-line" style={{ width: '55%', height: 12, marginBottom: 12 }} />
            <div className="lg-skel lg-skel-line" style={{ width: '38%', height: 28 }} />
          </div>
        ))}
      </div>
      <div className="card">
        <div className="lg-skel lg-skel-line" style={{ width: '30%', height: 16, marginBottom: 16 }} />
        <div style={{ display: 'grid', gap: 10 }}>
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="lg-skel lg-skel-line" style={{ width: '100%', height: 36 }} />
          ))}
        </div>
      </div>
    </div>
  );
}

export function TopProgressBar({ active }: { active: boolean }) {
  if (!active) return null;
  return (
    <div className="lg-top-progress" role="progressbar" aria-label="Loading">
      <div className="lg-top-progress-bar" />
    </div>
  );
}
