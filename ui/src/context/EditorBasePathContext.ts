'use client';

import { createContext } from 'react';

/**
 * The context object itself, in a module with no other exports.
 *
 * It has to be importable from a Server Component (the client route group's
 * layout provides it) as well as from client components (the editor and the
 * agent table consume it). A `'use client'` module's *value* cannot cross that
 * boundary — importing the provider from one renders `undefined` and React
 * fails with "Element type is invalid". Keeping the object alone here, and the
 * hook in its own module, lets both sides import what they need.
 */
export const EditorBasePathContext = createContext<string>('/workflow');
