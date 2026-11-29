'use client';

import type { ReactNode } from 'react';

import { ClientNav } from '@/components/client/ClientNav';
import { EditorBasePathContext } from '@/context/EditorBasePathContext';
import { LeadFormsProvider } from '@/context/LeadFormsContext';

/**
 * The client shell.
 *
 * A route group, so the URLs are `/client/...` while the files live together —
 * new files that upstream cannot conflict with
 * (REBRAND-AND-UPSTREAM-STRATEGY.md §4). The operator's sidebar is suppressed
 * for these paths by a one-line addition in `AppLayout.tsx`; everything else
 * about the client experience is in this group.
 *
 * `LeadFormsProvider` is repeated here because the operator's `AppLayout` is
 * not in this tree, and the canvas editor calls `useLeadForms()`. Omitting it
 * renders the editor unusable with "must be used within a LeadFormsProvider".
 */
export default function ClientLayout({ children }: { children: ReactNode }) {
  return (
    <EditorBasePathContext.Provider value="/client/agents">
      <LeadFormsProvider>
        <ClientNav>{children}</ClientNav>
      </LeadFormsProvider>
    </EditorBasePathContext.Provider>
  );
}
