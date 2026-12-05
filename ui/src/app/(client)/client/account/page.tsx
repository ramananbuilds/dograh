'use client';

import { Loader2, Plus, Trash2, Users } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { client } from '@/client/client.gen';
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
import { isAdminRole, type OrgRole, useRole } from '@/lib/auth/roles';

interface OrgMemberRow {
  user_id: number;
  email: string | null;
  role: OrgRole;
  created_at: string | null;
}

/**
 * The client's own account & workspace team page.
 *
 * Organization owners/admins can invite teammates (`admin`, `member`,
 * `viewer`), change roles, or remove members inside their own workspace,
 * while platform configuration (providers, models, telephony) remains
 * operator-only.
 */
export default function ClientAccountPage() {
  const { user, loading: authLoading } = useAuth();
  const { role } = useRole();
  const canManageTeam = isAdminRole(role);
  const hasFetched = useRef(false);

  const [members, setMembers] = useState<OrgMemberRow[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [busyUserId, setBusyUserId] = useState<number | null>(null);

  const [inviteEmail, setInviteEmail] = useState('');
  const [invitePassword, setInvitePassword] = useState('');
  const [inviteRole, setInviteRole] = useState<OrgRole>('member');

  const email =
    (user as { email?: string } | undefined)?.email ??
    (user as { primaryEmail?: string } | undefined)?.primaryEmail ??
    '—';

  const name =
    (user as { displayName?: string } | undefined)?.displayName ??
    (user as { name?: string } | undefined)?.name ??
    '—';

  const loadMembers = useCallback(async () => {
    setMembersLoading(true);
    try {
      const response = await client.get({ url: '/api/v1/organizations/members' });
      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to load team members'));
        return;
      }
      setMembers((response.data as OrgMemberRow[]) ?? []);
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to load team members'));
    } finally {
      setMembersLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading || !user || !canManageTeam || hasFetched.current) return;
    hasFetched.current = true;
    void loadMembers();
  }, [authLoading, user, canManageTeam, loadMembers]);

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedEmail = inviteEmail.trim();
    if (!trimmedEmail) {
      toast.error('Enter an email address.');
      return;
    }
    setSubmitting(true);
    try {
      const body: Record<string, unknown> = {
        email: trimmedEmail,
        role: inviteRole,
      };
      if (invitePassword.trim()) {
        body.password = invitePassword;
      }
      const response = await client.post({
        url: '/api/v1/organizations/members',
        body,
      });
      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to add member'));
        return;
      }
      toast.success(`Added ${trimmedEmail} as ${inviteRole}`);
      setInviteEmail('');
      setInvitePassword('');
      await loadMembers();
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to add member'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRoleChange = async (userId: number, nextRole: OrgRole) => {
    setBusyUserId(userId);
    try {
      const response = await client.patch({
        url: `/api/v1/organizations/members/${userId}`,
        body: { role: nextRole },
      });
      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to update role'));
        return;
      }
      toast.success('Role updated');
      await loadMembers();
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to update role'));
    } finally {
      setBusyUserId(null);
    }
  };

  const handleRemove = async (userId: number) => {
    setBusyUserId(userId);
    try {
      const response = await client.delete({
        url: `/api/v1/organizations/members/${userId}`,
      });
      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to remove member'));
        return;
      }
      toast.success('Member removed');
      await loadMembers();
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to remove member'));
    } finally {
      setBusyUserId(null);
    }
  };

  return (
    <PageLayout title="Account settings" description="Your account details and workspace team.">
      <div className="max-w-3xl space-y-6">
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
            {role && (
              <div className="flex items-center justify-between gap-4">
                <span className="text-muted-foreground">Workspace role</span>
                <Badge variant="secondary">{role}</Badge>
              </div>
            )}
          </CardContent>
        </Card>

        {canManageTeam ? (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Users className="size-4" />
                Team members
              </CardTitle>
              <CardDescription>
                Add teammates to this workspace and choose whether they can build agents or only view runs.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <form onSubmit={(e) => void handleAddMember(e)} className="grid gap-3 sm:grid-cols-4 sm:items-end">
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="invite-email" className="text-xs text-muted-foreground">
                    Email
                  </Label>
                  <Input
                    id="invite-email"
                    type="email"
                    placeholder="teammate@company.com"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="invite-password" className="text-xs text-muted-foreground">
                    Initial password (if new)
                  </Label>
                  <Input
                    id="invite-password"
                    type="password"
                    placeholder="Min 8 chars"
                    value={invitePassword}
                    onChange={(e) => setInvitePassword(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">Role</Label>
                  <Select value={inviteRole} onValueChange={(val) => setInviteRole(val as OrgRole)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="viewer">Viewer (read-only)</SelectItem>
                      <SelectItem value="member">Member (builder)</SelectItem>
                      <SelectItem value="admin">Admin</SelectItem>
                      {role === 'owner' && <SelectItem value="owner">Owner</SelectItem>}
                    </SelectContent>
                  </Select>
                </div>
                <div className="sm:col-span-4">
                  <Button type="submit" disabled={submitting}>
                    {submitting ? <Loader2 className="animate-spin" /> : <Plus />}
                    Add member
                  </Button>
                </div>
              </form>

              {membersLoading ? (
                <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
                  <Loader2 className="animate-spin" />
                  Loading team…
                </div>
              ) : members.length === 0 ? (
                <p className="text-sm text-muted-foreground">No members listed yet.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Email</TableHead>
                      <TableHead>Role</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {members.map((member) => {
                      const busy = busyUserId === member.user_id;
                      const isSelf = String(user?.id) === String(member.user_id);
                      return (
                        <TableRow key={member.user_id}>
                          <TableCell className="font-medium">
                            {member.email ?? `User #${member.user_id}`}
                            {isSelf && (
                              <Badge variant="outline" className="ml-2">
                                You
                              </Badge>
                            )}
                          </TableCell>
                          <TableCell>
                            <Select
                              value={member.role}
                              disabled={busy}
                              onValueChange={(val) =>
                                void handleRoleChange(member.user_id, val as OrgRole)
                              }
                            >
                              <SelectTrigger className="w-36">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="viewer">Viewer</SelectItem>
                                <SelectItem value="member">Member</SelectItem>
                                <SelectItem value="admin">Admin</SelectItem>
                                {role === 'owner' && <SelectItem value="owner">Owner</SelectItem>}
                              </SelectContent>
                            </Select>
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              variant="ghost"
                              size="icon"
                              disabled={busy || isSelf}
                              aria-label={`Remove ${member.email ?? member.user_id}`}
                              onClick={() => void handleRemove(member.user_id)}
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
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardHeader>
              <CardTitle>Workspace</CardTitle>
            </CardHeader>
            <CardContent className="text-sm text-muted-foreground">
              Your workspace is managed by your workspace owner and the platform operator. Contact them to change your role, plan, or limits.
            </CardContent>
          </Card>
        )}
      </div>
    </PageLayout>
  );
}
