'use client';

import { ArrowLeft, Check, Copy, FileText, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';

import {
    getWorkflowApiV1WorkflowFetchWorkflowIdGet,
    getWorkflowRunApiV1WorkflowWorkflowIdRunsRunIdGet,
} from '@/client/sdk.gen';
import { MediaPreviewButton, MediaPreviewDialog } from '@/components/MediaPreviewDialog';
import SpinLoader from '@/components/SpinLoader';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
    ConversationRailFrame,
    RealtimeFeedback,
    WorkflowRunLogs,
} from '@/components/workflow/conversation';
import { conversationItemsFromRealtimeFeedbackEvents } from '@/components/workflow/conversation/adapters/fromRealtimeFeedback';
import { WORKFLOW_RUN_MODES } from '@/constants/workflowRunModes';
import { useOrganizationTimezone } from '@/hooks/useOrganizationTimezone';
import { detailFromError } from '@/lib/apiError';
import { useAuth } from '@/lib/auth';
import { copyTextToClipboard } from '@/lib/clipboard';
import { formatDateTime } from '@/lib/dateTime';

/**
 * A run, as the client who owns the agent sees it.
 *
 * The operator's run page (`/workflow/<id>/run/<runId>`) is a ~1000-line
 * monolith with its own waveform player and split-track mixer, and it lives in
 * an admin-gated prefix. Rather than fork it — that surface is upstream
 * territory and moves constantly (REBRAND-AND-UPSTREAM-STRATEGY.md §10) — this
 * is a read-only view built from the shared conversation and media components.
 *
 * Deliberately absent: the trace link, the raw initial/gathered context dumps
 * and the QA annotations. Those are operator debugging surfaces; a client needs
 * what was said, how it went and what it cost.
 */

interface ClientRun {
    mode: string;
    created_at: string | null;
    is_completed: boolean;
    transcript_url: string | null;
    recording_url: string | null;
    cost_info: {
        call_duration_seconds?: number | null;
    } | null;
    gathered_context: Record<string, string | number | boolean | object> | null;
    logs: WorkflowRunLogs | null;
}

function formatDuration(seconds?: number | null) {
    if (seconds == null || Number.isNaN(seconds)) return 'N/A';
    const mins = Math.floor(seconds / 60);
    const secs = Math.round(seconds % 60);
    if (mins === 0) return `${secs}s`;
    return `${mins}m ${secs}s`;
}

function runMetrics(run: ClientRun | null) {
    const events = run?.logs?.realtime_feedback_events ?? [];
    return {
        userTurns: events.filter(
            (event) => event.type === 'rtf-user-transcription' && event.payload.final,
        ).length,
        botTurns: events.filter((event) => event.type === 'rtf-bot-text').length,
        toolCalls: conversationItemsFromRealtimeFeedbackEvents(
            events,
            run?.gathered_context?.tool_results,
        ).filter((item) => item.kind === 'tool-call' && item.status !== 'running').length,
    };
}

function MetricCard({ label, value }: { label: string; value: string }) {
    return (
        <div className="rounded-xl border border-border bg-muted/40 px-4 py-3">
            <p className="text-xs font-medium uppercase tracking-[0.14em] text-muted-foreground">
                {label}
            </p>
            <p className="mt-2 text-lg font-semibold text-foreground">{value}</p>
        </div>
    );
}

function ContextCard({ title, value }: { title: string; value: unknown }) {
    const [copied, setCopied] = useState(false);
    const hasValue = value != null && Object.keys(value as object).length > 0;

    const handleCopy = async () => {
        try {
            await copyTextToClipboard(JSON.stringify(value, null, 2));
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            toast.error('Failed to copy context');
        }
    };

    return (
        <Card className="border-border">
            <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle className="text-lg">{title}</CardTitle>
                {hasValue && (
                    <Button variant="ghost" size="sm" onClick={handleCopy} className="gap-2">
                        {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                        {copied ? 'Copied' : 'Copy'}
                    </Button>
                )}
            </CardHeader>
            <CardContent>
                {hasValue ? (
                    <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 text-sm">
                        {JSON.stringify(value, null, 2)}
                    </pre>
                ) : (
                    <p className="text-sm text-muted-foreground">No data available</p>
                )}
            </CardContent>
        </Card>
    );
}

export default function ClientRunPage() {
    const params = useParams<{ id: string; runId: string }>();
    const workflowId = Number(params.id);
    const runId = Number(params.runId);

    const { user, redirectToLogin, loading: authLoading } = useAuth();
    const organizationTimezone = useOrganizationTimezone();
    const { openPreview, dialog } = MediaPreviewDialog();

    const [run, setRun] = useState<ClientRun | null>(null);
    const [agentName, setAgentName] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!authLoading && !user) redirectToLogin();
    }, [authLoading, user, redirectToLogin]);

    const load = useCallback(async () => {
        if (authLoading || !user) return;
        if (!Number.isSafeInteger(workflowId) || !Number.isSafeInteger(runId)) {
            setError('Invalid run link.');
            setLoading(false);
            return;
        }

        setLoading(true);
        setError(null);
        try {
            const [runResponse, agentResponse] = await Promise.all([
                getWorkflowRunApiV1WorkflowWorkflowIdRunsRunIdGet({
                    path: { workflow_id: workflowId, run_id: runId },
                }),
                getWorkflowApiV1WorkflowFetchWorkflowIdGet({
                    path: { workflow_id: workflowId },
                }),
            ]);

            if (runResponse.error) {
                setError(detailFromError(runResponse.error, 'Failed to fetch run'));
                return;
            }
            if (!runResponse.data) {
                setError('Run not found');
                return;
            }

            setAgentName(agentResponse.data?.name ?? null);
            setRun({
                mode: runResponse.data.mode ?? '',
                created_at: runResponse.data.created_at ?? null,
                is_completed: runResponse.data.is_completed ?? false,
                transcript_url: runResponse.data.transcript_url ?? null,
                recording_url: runResponse.data.recording_url ?? null,
                cost_info: (runResponse.data.cost_info as ClientRun['cost_info']) ?? null,
                gathered_context:
                    (runResponse.data.gathered_context as ClientRun['gathered_context']) ?? null,
                logs: (runResponse.data.logs as WorkflowRunLogs | null) ?? null,
            });
        } catch {
            setError('Failed to fetch run');
        } finally {
            setLoading(false);
        }
    }, [authLoading, user, workflowId, runId]);

    useEffect(() => {
        void load();
    }, [load]);

    const agentHref = `/client/agents/${workflowId}`;
    const metrics = runMetrics(run);
    const isTextChatRun = run?.mode === WORKFLOW_RUN_MODES.TEXTCHAT;

    if (authLoading || loading) return <SpinLoader />;

    if (error || !run) {
        return (
            <div className="mx-auto flex min-h-[60vh] w-full max-w-2xl flex-col items-center justify-center gap-4 p-6 text-center">
                <p className="text-lg text-destructive">{error || 'Run not found'}</p>
                <Button asChild variant="outline" className="gap-2">
                    <Link href={agentHref}>
                        <ArrowLeft className="h-4 w-4" />
                        Back to agent
                    </Link>
                </Button>
            </div>
        );
    }

    return (
        <div className="mx-auto w-full max-w-4xl space-y-6 p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                    <Button asChild variant="ghost" size="sm" className="-ml-2 gap-2 text-muted-foreground">
                        <Link href={agentHref}>
                            <ArrowLeft className="h-4 w-4" />
                            {agentName ?? 'Agent'}
                        </Link>
                    </Button>
                    <h1 className="text-2xl font-bold">Run #{runId}</h1>
                    <p className="text-sm text-muted-foreground">
                        {run.created_at
                            ? formatDateTime(run.created_at, organizationTimezone)
                            : 'Unknown time'}
                        {' · '}
                        {isTextChatRun ? 'Text chat' : 'Voice call'}
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    <span
                        className={`rounded-full px-3 py-1 text-xs font-semibold ${
                            run.is_completed
                                ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                        }`}
                    >
                        {run.is_completed ? 'Completed' : 'In progress'}
                    </span>
                    <MediaPreviewButton
                        recordingUrl={run.recording_url}
                        transcriptUrl={run.transcript_url}
                        runId={runId}
                        onOpenPreview={openPreview}
                    />
                </div>
            </div>

            <Card className="border-border">
                <CardHeader className="pb-3">
                    <CardTitle className="text-lg">Run metrics</CardTitle>
                </CardHeader>
                <CardContent className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    <MetricCard label="Duration" value={formatDuration(run.cost_info?.call_duration_seconds)} />
                    <MetricCard label="User turns" value={String(metrics.userTurns)} />
                    <MetricCard label="Agent turns" value={String(metrics.botTurns)} />
                    <MetricCard label="Tool calls" value={String(metrics.toolCalls)} />
                </CardContent>
            </Card>

            {!run.transcript_url && !run.recording_url && (
                <Card className="border-border">
                    <CardContent className="flex items-center gap-3 py-8 text-sm text-muted-foreground">
                        <FileText className="h-4 w-4 shrink-0" />
                        This run has no transcript or recording yet.
                        {!run.is_completed && (
                            <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                        )}
                    </CardContent>
                </Card>
            )}

            <ContextCard title="Collected details" value={run.gathered_context} />

            <ConversationRailFrame className="h-[32rem]">
                <RealtimeFeedback
                    mode="historical"
                    logs={run.logs}
                    toolResults={run.gathered_context?.tool_results}
                />
            </ConversationRailFrame>

            {dialog}
        </div>
    );
}
