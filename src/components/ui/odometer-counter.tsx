"use client"

interface OdometerCounterProps {
  target: number
  duration?: number
  className?: string
  formatter?: (n: number) => string
}

/**
 * Formatted tabular counter rendered directly without frame-by-frame React state churn.
 */
export function OdometerCounter({
  target,
  className = "",
  formatter = (n) => Math.round(n).toLocaleString(),
}: OdometerCounterProps) {
  return <span className={`tabular-nums ${className}`.trim()}>{formatter(target)}</span>
}

