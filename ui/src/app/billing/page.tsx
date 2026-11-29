/**
 * `/billing` is the client's local-wallet view (Phase 4).
 *
 * The previous contents of this file — the MPS credit page, which is the
 * platform's *upstream* COGS and must never be client-facing — moved verbatim to
 * `./mps/page.tsx`, now at `/billing/mps`. Keeping the old page in a new file
 * and leaving a one-line re-export here means an upstream change to
 * `billing/page.tsx` conflicts on two lines instead of four hundred
 * (REBRAND-AND-UPSTREAM-STRATEGY.md §1).
 */

export { default } from './LocalBillingPage';
