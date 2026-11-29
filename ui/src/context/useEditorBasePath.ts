'use client';

import { useContext } from 'react';

import { EditorBasePathContext } from './EditorBasePathContext';

/**
 * Route prefix the agent editor and its lists should keep the browser on.
 *
 * These surfaces were written for the operator's `/workflow/<id>` and hardcoded
 * that path in several places, so mounting them under another route (the client
 * portal uses `/client/agents/<id>`) bounced the user back into the operator
 * shell.
 *
 * A context rather than prop drilling: the call sites are spread across the
 * header, the executions list, the tester and the agent table, and threading a
 * prop through all of them would touch far more of an upstream-owned subtree
 * than reading a value does.
 *
 * The default keeps the operator's behaviour byte-identical.
 */
export function useEditorBasePath(): string {
  return useContext(EditorBasePathContext);
}
