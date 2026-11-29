'use client';

import Link from 'next/link';

import { VERTICAL_TEMPLATES } from '@/components/client/verticalTemplates';
import { PageLayout } from '@/components/layout/PageLayout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { RequireRole } from '@/lib/auth/roles';

/**
 * Vertical templates: a first working agent without designing a graph.
 *
 * A template supplies the opening line and the prompt; the client still builds
 * the agent in the visual builder, so nothing here competes with upstream's
 * editor (CLIENT-PORTAL-GAP-ANALYSIS.md §6).
 */
export default function ClientTemplatesPage() {
  return (
    <PageLayout
      title="Templates"
      description="Start from a proven shape, then make it yours."
    >
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {VERTICAL_TEMPLATES.map((template) => (
          <Card key={template.id} className="flex flex-col">
            <CardHeader>
              <CardTitle className="text-base">{template.name}</CardTitle>
              <CardDescription>{template.pitch}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col justify-between gap-4">
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  &ldquo;{template.greeting}&rdquo;
                </p>
                <div className="flex flex-wrap gap-1">
                  {template.suggestedVoice.tier && (
                    <Badge variant="secondary">
                      {template.suggestedVoice.tier}
                    </Badge>
                  )}
                  {template.useCases.slice(0, 2).map((useCase) => (
                    <Badge key={useCase} variant="outline">
                      {useCase}
                    </Badge>
                  ))}
                </div>
              </div>
              <RequireRole allow={['owner', 'admin', 'member']}>
                <Button asChild variant="outline">
                  <Link href={`/client/agents/new?template=${template.id}`}>
                    Use template
                  </Link>
                </Button>
              </RequireRole>
            </CardContent>
          </Card>
        ))}
      </div>
    </PageLayout>
  );
}
