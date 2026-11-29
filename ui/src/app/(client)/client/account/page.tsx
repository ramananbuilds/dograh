'use client';

import { PageLayout } from '@/components/layout/PageLayout';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/lib/auth';

/**
 * The client's own account settings.
 *
 * Deliberately narrow: a client manages their own identity, not the platform.
 * Provider, model, telephony and billing configuration are the operator's, and
 * live in the operator shell.
 */
export default function ClientAccountPage() {
  const { user } = useAuth();

  const email =
    (user as { email?: string } | undefined)?.email ??
    (user as { primaryEmail?: string } | undefined)?.primaryEmail ??
    '—';

  const name =
    (user as { displayName?: string } | undefined)?.displayName ??
    (user as { name?: string } | undefined)?.name ??
    '—';

  return (
    <PageLayout title="Account settings" description="Your own account details.">
      <div className="max-w-xl space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>Profile</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex items-center justify-between gap-4">
              <span className="text-muted-foreground">Name</span>
              <span className="font-medium">{name}</span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-muted-foreground">Email</span>
              <span className="font-medium">{email}</span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Workspace</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            Your workspace is managed by the platform operator. Contact them to
            change your plan, add members, or adjust your limits.
          </CardContent>
        </Card>
      </div>
    </PageLayout>
  );
}
