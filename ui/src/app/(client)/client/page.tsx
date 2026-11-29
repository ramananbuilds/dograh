import { redirect } from 'next/navigation';

/**
 * `/client` is the dashboard.
 *
 * The voice catalog used to own this route, which meant a client landed on a
 * list of voices rather than their own overview. It now lives at
 * `/client/catalog`, and the portal root forwards to the dashboard.
 */
export default function ClientIndexPage() {
  redirect('/client/dashboard');
}
