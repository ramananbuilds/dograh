import type { ReactNode } from 'react';

import { ClientNav } from '@/components/client/ClientNav';

/**
 * The client shell.
 *
 * A route group, so the URLs are `/client/...` while the files live together —
 * new files that upstream cannot conflict with
 * (REBRAND-AND-UPSTREAM-STRATEGY.md §4). The operator's sidebar is suppressed
 * for these paths by a one-line addition in `AppLayout.tsx`; everything else
 * about the client experience is in this group.
 */
export default function ClientLayout({ children }: { children: ReactNode }) {
  return <ClientNav>{children}</ClientNav>;
}
