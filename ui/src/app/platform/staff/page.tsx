'use client';

import { Loader2, Plus, RefreshCw, Shield, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { client } from '@/client/client.gen';
import { PageLayout, PageSection } from '@/components/layout/PageLayout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { detailFromError } from '@/lib/apiError';
import { useAuth } from '@/lib/auth';
import type { StaffRole } from '@/lib/auth/staff';

interface StaffRow {
  user_id: number;
  email: string | null;
  staff_role: StaffRole;
  revoked_at: string | null;
  created_at: string | null;
}

const ROLE_DESCRIPTIONS: Record<StaffRole, string> = {
  superadmin: 'Full platform configuration, provisioning, billing, and impersonation',
  support: 'Cross-org run inspection and non-superadmin user impersonation',
  billing: 'Top-up verification, wallet adjustments, and invoice ERPNext sync',
  analyst: 'Cross-organization read-only reporting',
};

export default function PlatformStaffPage() {
  const { user, loading: authLoading } = useAuth();
  const hasFetched = useRef(false);

  const [rows, setRows] = useState<StaffRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [busyUserId, setBusyUserId] = useState<number | null>(null);

  const [email, setEmail] = useState('');
  const [staffRole, setStaffRole] = useState<StaffRole>('support');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await client.get({ url: '/api/v1/platform/staff' });
      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to load platform staff'));
        return;
      }
      setRows((response.data as StaffRow[]) ?? []);
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to load platform staff'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading || !user || hasFetched.current) return;
    hasFetched.current = true;
    void load();
  }, [authLoading, user, load]);

  const handleGrant = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) {
      toast.error('Enter the user email address.');
      return;
    }
    setSubmitting(true);
    try {
      const response = await client.post({
        url: '/api/v1/platform/staff',
        body: { email: trimmed, staff_role: staffRole },
      });
      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to grant staff role'));
        return;
      }
      toast.success(`Granted ${staffRole} to ${trimmed}`);
      setEmail('');
      await load();
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to grant staff role'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (userId: number) => {
    setBusyUserId(userId);
    try {
      const response = await client.delete({
        url: `/api/v1/platform/staff/${userId}`,
      });
      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to revoke staff role'));
        return;
      }
      toast.success('Staff role revoked');
      await load();
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to revoke staff role'));
    } finally {
      setBusyUserId(null);
    }
  };

  return (
    <PageLayout
      title="Platform staff roles"
      description="Grant or revoke platform-wide staff permissions without touching organization ownership."
      actions={
        <Button variant="outline" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={loading ? 'animate-spin' : undefined} />
          Refresh
        </Button>
      }
    >
      <PageSection
        title="Grant staff role"
        description="The user account must already exist. Staff roles apply across platform surfaces."
      >
        <Card>
          <CardContent className="pt-6">
            <form onSubmit={(e) => void handleGrant(e)} className="grid gap-4 sm:grid-cols-4 sm:items-end">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="staff-email" className="text-xs text-muted-foreground">
                  User email
                </Label>
                <Input
                  id="staff-email"
                  type="email"
                  placeholder="staff@yourcompany.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Staff role</Label>
                <Select value={staffRole} onValueChange={(val) => setStaffRole(val as StaffRole)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="superadmin">Superadmin</SelectItem>
                    <SelectItem value="support">Support</SelectItem>
                    <SelectItem value="billing">Billing</SelectItem>
                    <SelectItem value="analyst">Analyst</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button type="submit" disabled={submitting}>
                {submitting ? <Loader2 className="animate-spin" /> : <Plus />}
                Assign role
              </Button>
            </form>
          </CardContent>
        </Card>
      </PageSection>

      <PageSection
        title="Active staff grants"
        description="Superusers without an explicit row still resolve to superadmin."
      >
        {loading ? (
          <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="animate-spin" />
            Loading…
          </div>
        ) : rows.length === 0 ? (
          <p className="py-6 text-sm text-muted-foreground">No explicit staff grants yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>User</TableHead>
                <TableHead>Staff role</TableHead>
                <TableHead>Permissions</TableHead>
                <TableHead className="text-right">Revoke</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const isSelf = String(user?.id) === String(row.user_id);
                const busy = busyUserId === row.user_id;
                return (
                  <TableRow key={row.user_id}>
                    <TableCell className="font-medium">
                      {row.email ?? `User #${row.user_id}`}
                    </TableCell>
                    <TableCell>
                      <Badge variant="secondary" className="gap-1">
                        <Shield className="size-3" />
                        {row.staff_role}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {ROLE_DESCRIPTIONS[row.staff_role] ?? row.staff_role}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={busy || isSelf}
                        aria-label={`Revoke ${row.email ?? row.user_id}`}
                        onClick={() => void handleRevoke(row.user_id)}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </PageSection>
    </PageLayout>
  );
}
