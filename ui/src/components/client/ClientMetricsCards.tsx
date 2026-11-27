'use client';

import { Card, CardContent } from '@/components/ui/card';
import { cn } from '@/lib/utils';

export interface ClientMetric {
  label: string;
  value: string;
  hint?: string;
}

/**
 * The client's headline numbers.
 *
 * Deliberately **not** an extension of the shared `MetricsCards`: that component
 * reports platform-side telemetry (provider health, infrastructure) which is not
 * a client's business, and extending it would put client data through an
 * operator-shaped component
 * (CLIENT-PORTAL-IMPLEMENTATION-PLAN.md, Phase 6).
 */
export function ClientMetricsCards({
  metrics,
  className,
}: {
  metrics: readonly ClientMetric[];
  className?: string;
}) {
  if (metrics.length === 0) return null;

  return (
    <div
      className={cn(
        'grid gap-4 sm:grid-cols-2 lg:grid-cols-3',
        className,
      )}
    >
      {metrics.map((metric) => (
        <Card key={metric.label}>
          <CardContent className="pt-6">
            <div className="text-sm text-muted-foreground">{metric.label}</div>
            <div className="mt-1 text-3xl font-bold tracking-tight">
              {metric.value}
            </div>
            {metric.hint && (
              <div className="mt-1 text-xs text-muted-foreground">
                {metric.hint}
              </div>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
