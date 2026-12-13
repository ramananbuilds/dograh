"use client";

import { ArrowRight, List, Loader2 } from 'lucide-react';
import Link from "next/link";
import { useEffect, useState } from "react";

import { client } from "@/client/client.gen";
import { PageLayout } from "@/components/layout/PageLayout";
import { PLATFORM_NAV_ITEMS } from "@/components/platform/OperatorAdminLinks";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAppConfig } from "@/context/AppConfigContext";
import { useAuth } from '@/lib/auth';
import { impersonateAsSuperadmin } from "@/lib/utils";

type ImpersonationTarget = "provider" | "email";

const DEPLOYMENTS = [
    { value: "default", label: "Default deployment", appUrl: undefined },
    { value: "eu", label: "Europe (EU) — eu.dograh.com", appUrl: "https://eu.dograh.com" },
    { value: "in", label: "India (IN) — in.dograh.com", appUrl: "https://in.dograh.com" },
];

export default function SuperadminPage() {
    const [providerUserId, setProviderUserId] = useState("");
    const [email, setEmail] = useState("");
    const [deployment, setDeployment] = useState("default");
    const [knownAccounts, setKnownAccounts] = useState<
        Array<{ organization_id: number; owner_email: string; status: string }>
    >([]);
    const [error, setError] = useState<{ target: ImpersonationTarget; message: string } | null>(null);
    const [loadingTarget, setLoadingTarget] = useState<ImpersonationTarget | null>(null);
    const { config } = useAppConfig();
    const { user, getAccessToken } = useAuth();
    const isLocalAuth = config?.authProvider === "local";
    const pendingCount = knownAccounts.filter((a) => a.status === "pending").length;
    const quickLinks = PLATFORM_NAV_ITEMS.filter((item) => item.url !== "/superadmin");

    useEffect(() => {
        if (!user) return;
        let cancelled = false;
        void (async () => {
            try {
                const res = await client.get({
                    url: "/api/v1/platform/provisioning/organizations",
                });
                const data = res.data as
                    | {
                          organizations?: Array<{
                              organization_id: number;
                              owner_email?: string | null;
                              status?: string;
                          }>;
                      }
                    | undefined;
                if (cancelled || !data?.organizations) return;
                const seen = new Set<string>();
                const accounts: Array<{
                    organization_id: number;
                    owner_email: string;
                    status: string;
                }> = [];
                for (const org of data.organizations) {
                    if (!org.owner_email || seen.has(org.owner_email)) continue;
                    seen.add(org.owner_email);
                    accounts.push({
                        organization_id: org.organization_id,
                        owner_email: org.owner_email,
                        status: org.status ?? "pending",
                    });
                }
                setKnownAccounts(accounts);
            } catch {
                // Non-critical convenience picker
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [user]);

    const handleImpersonate = async (target: ImpersonationTarget, value: string) => {
        const trimmedValue = value.trim();
        setError(null);

        if (!trimmedValue) {
            setError({
                target,
                message: target === "provider" ? "Enter a provider user ID." : "Enter an email address.",
            });
            return;
        }

        setLoadingTarget(target);

        try {
            if (!user) {
                setError({
                    target,
                    message: "User not authenticated. Please log in and try again.",
                });
                return;
            }

            const accessToken = await getAccessToken();
            if (!accessToken) {
                throw new Error('Missing admin access token');
            }

            await impersonateAsSuperadmin({
                accessToken: accessToken,
                ...(target === "provider"
                    ? { providerUserId: trimmedValue }
                    : { email: trimmedValue }),
                redirectPath: '/workflow',
                appUrl: DEPLOYMENTS.find(({ value }) => value === deployment)?.appUrl,
                openInNewTab: true,
            });
        } catch (err) {
            setError({
                target,
                message: err instanceof Error ? err.message : "Failed to impersonate user. Please try again.",
            });
            console.error("Impersonation error:", err);
        } finally {
            setLoadingTarget(null);
        }
    };

    const handleProviderImpersonate = async (e: React.FormEvent) => {
        e.preventDefault();
        await handleImpersonate("provider", providerUserId);
    };

    const handleEmailImpersonate = async (e: React.FormEvent) => {
        e.preventDefault();
        await handleImpersonate("email", email);
    };

    return (
        <PageLayout
            title={isLocalAuth ? "Platform Admin" : "Superadmin Dashboard"}
            description={
                isLocalAuth
                    ? "Quick access to provisioning, billing, voice catalog, and client impersonation."
                    : "Manage users and view system-wide data"
            }
        >
            {!isLocalAuth && (
                <div className="space-y-2">
                    <Label htmlFor="deployment">Deployment</Label>
                    <Select value={deployment} onValueChange={setDeployment} disabled={loadingTarget !== null}>
                        <SelectTrigger id="deployment" className="w-full md:w-80" aria-describedby="deployment-description">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {DEPLOYMENTS.map(({ value, label }) => (
                                <SelectItem key={value} value={value}>{label}</SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <p id="deployment-description" className="text-sm text-muted-foreground">
                        Choose where to open the user&apos;s session. Applies to both impersonation methods below.
                    </p>
                </div>
            )}
            <div className="grid gap-6 md:grid-cols-2">
                {!isLocalAuth ? (
                    <Card>
                        <CardHeader>
                            <CardTitle>Provider User ID</CardTitle>
                            <CardDescription>
                                Impersonate with the Stack provider user ID
                            </CardDescription>
                        </CardHeader>
                        <CardContent>
                            <form onSubmit={handleProviderImpersonate} className="space-y-4">
                                <div className="space-y-2">
                                    <Label htmlFor="providerUserId">Provider User ID</Label>
                                    <Input
                                        id="providerUserId"
                                        value={providerUserId}
                                        onChange={(e) => setProviderUserId(e.target.value)}
                                        placeholder="Provider user ID"
                                        required
                                    />
                                </div>

                                {error?.target === "provider" && (
                                    <div className="bg-red-50 border border-red-200 text-red-600 px-4 py-3 rounded-lg text-sm">
                                        {error.message}
                                    </div>
                                )}

                                <Button
                                    type="submit"
                                    disabled={loadingTarget !== null}
                                    className="w-full"
                                >
                                    {loadingTarget === "provider" ? (
                                        <>
                                            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                            Processing...
                                        </>
                                    ) : (
                                        'Impersonate by Provider ID'
                                    )}
                                </Button>
                            </form>
                        </CardContent>
                    </Card>
                ) : (
                    <Card>
                        <CardHeader>
                            <CardTitle>Operations</CardTitle>
                            <CardDescription>
                                {knownAccounts.length > 0
                                    ? `${knownAccounts.length} workspace(s) tracked${pendingCount > 0 ? ` · ${pendingCount} awaiting provisioning` : ''}.`
                                    : "Jump straight to workspace management and billing."}
                            </CardDescription>
                        </CardHeader>
                        <CardContent className="grid gap-2 sm:grid-cols-2">
                            {quickLinks.map((item) => (
                                <Button
                                    key={item.url}
                                    variant="outline"
                                    className="justify-start"
                                    asChild
                                >
                                    <Link href={item.url}>
                                        <item.icon className="mr-2 h-4 w-4" />
                                        {item.title}
                                    </Link>
                                </Button>
                            ))}
                        </CardContent>
                    </Card>
                )}

                <Card>
                    <CardHeader>
                        <CardTitle>{isLocalAuth ? "Support Impersonation" : "Email"}</CardTitle>
                        <CardDescription>
                            {isLocalAuth
                                ? "Open a client workspace in a new tab to troubleshoot issues"
                                : "Impersonate with a primary email address"}
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        <form onSubmit={handleEmailImpersonate} className="space-y-4">
                            {knownAccounts.length > 0 && (
                                <div className="space-y-2">
                                    <Label htmlFor="known-account">Quick select account</Label>
                                    <Select
                                        value={
                                            knownAccounts.some((a) => a.owner_email === email)
                                                ? email
                                                : undefined
                                        }
                                        onValueChange={(value) => setEmail(value)}
                                        disabled={loadingTarget !== null}
                                    >
                                        <SelectTrigger id="known-account">
                                            <SelectValue placeholder="Choose a workspace owner…" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {knownAccounts.map((acc) => (
                                                <SelectItem
                                                    key={acc.organization_id}
                                                    value={acc.owner_email}
                                                >
                                                    {acc.owner_email} (Org #{acc.organization_id} · {acc.status})
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>
                            )}
                            <div className="space-y-2">
                                <Label htmlFor="email">Email Address</Label>
                                <Input
                                    id="email"
                                    type="email"
                                    value={email}
                                    onChange={(e) => setEmail(e.target.value)}
                                    placeholder="user@example.com"
                                    required
                                />
                            </div>

                            {error?.target === "email" && (
                                <div className="bg-red-50 border border-red-200 text-red-600 px-4 py-3 rounded-lg text-sm">
                                    {error.message}
                                </div>
                            )}

                            <Button
                                type="submit"
                                disabled={loadingTarget !== null}
                                className="w-full"
                            >
                                {loadingTarget === "email" ? (
                                    <>
                                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                        Processing...
                                    </>
                                ) : (
                                    'Impersonate by Email'
                                )}
                            </Button>
                        </form>
                    </CardContent>
                </Card>

                {!isLocalAuth && (
                    <Card className="md:col-span-2">
                        <CardHeader>
                            <CardTitle>Workflow Runs</CardTitle>
                            <CardDescription>
                                View and manage all workflow runs across organizations
                            </CardDescription>
                        </CardHeader>
                        <CardContent>
                            <Link href="/superadmin/runs">
                                <Button className="w-full md:w-auto">
                                    <List className="mr-2 h-4 w-4" />
                                    View All Runs
                                    <ArrowRight className="ml-2 h-4 w-4" />
                                </Button>
                            </Link>
                        </CardContent>
                    </Card>
                )}
            </div>
        </PageLayout>
    );
}
