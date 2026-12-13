'use client';

import WorkflowSettingsPage from '@/app/workflow/[workflowId]/settings/page';

/**
 * Client-portal route for agent settings (/client/agents/[id]/settings).
 * Reuses the operator settings view, which adapts via EditorBasePathContext.
 */
export default WorkflowSettingsPage;
