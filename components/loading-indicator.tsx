import { useEffect, useState } from 'react';

export function LoadingIndicator({
  pending,
  label,
  scopeKey = '',
  className = '',
}: {
  pending: boolean;
  label: string;
  scopeKey?: string | number;
  className?: string;
}) {
  if (!pending) return null;
  return (
    <DelayedLoadingIndicator
      key={scopeKey}
      label={label}
      scopeKey={scopeKey}
      className={className}
    />
  );
}

function DelayedLoadingIndicator({
  label,
  scopeKey,
  className,
}: {
  label: string;
  scopeKey: string | number;
  className: string;
}) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 200);
    return () => clearTimeout(timer);
  }, []);
  // Completion hides in this render, without a minimum duration or exit delay.
  if (!visible) return null;
  return (
    <output
      className={`loading-indicator ${className}`}
      aria-live="polite"
      aria-atomic="true"
      data-loading-scope={scopeKey}
    >
      <span className="loading-ring" aria-hidden="true" />
      <span className="loading-label">{label}</span>
    </output>
  );
}
