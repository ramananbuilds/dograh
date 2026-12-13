// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getWorkflow: vi.fn(),
  getVersions: vi.fn(),
  renderWorkflow: vi.fn(),
  searchParams: new URLSearchParams(),
}));

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: '42' }),
  useSearchParams: () => mocks.searchParams,
}));

const mockUser = { id: '1', email: 'client@example.com' };

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    user: mockUser,
    loading: false,
    redirectToLogin: vi.fn(),
  }),
}));

vi.mock('@/client/sdk.gen', () => ({
  getWorkflowApiV1WorkflowFetchWorkflowIdGet: mocks.getWorkflow,
  getWorkflowVersionsApiV1WorkflowWorkflowIdVersionsGet: mocks.getVersions,
}));

vi.mock('@/app/workflow/[workflowId]/RenderWorkflow', () => ({
  default: (props: { initialSelectedVersion?: unknown; basePath?: string }) => {
    mocks.renderWorkflow(props);
    return (
      <div
        data-testid="render-workflow"
        data-version={props.initialSelectedVersion ? 'historical' : 'draft'}
        data-base-path={props.basePath}
      />
    );
  },
}));

import ClientAgentPage from './page';

describe('ClientAgentPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.searchParams = new URLSearchParams();
    mocks.getWorkflow.mockResolvedValue({
      data: {
        id: 42,
        name: 'Client Agent',
        workflow_uuid: 'wf-42',
        workflow_definition: { nodes: [], edges: [] },
        template_context_variables: {},
        workflow_configurations: null,
        total_runs: 0,
        version_number: 1,
        version_status: 'draft',
        created_via: 'builder',
      },
    });
    mocks.getVersions.mockResolvedValue({
      data: [
        {
          id: 99,
          version_number: 1,
          status: 'published',
          workflow_json: { nodes: [], edges: [] },
          workflow_configurations: null,
          template_context_variables: {},
        },
      ],
    });
  });

  it('opens in draft mode by default without loading published versions', async () => {
    render(<ClientAgentPage />);

    const el = await screen.findByTestId('render-workflow');
    expect(el.getAttribute('data-version')).toBe('draft');
    expect(el.getAttribute('data-base-path')).toBe('/client/agents');
    expect(mocks.getVersions).not.toHaveBeenCalled();
  });

  it('loads the requested historical version when ?version= is supplied', async () => {
    mocks.searchParams = new URLSearchParams('version=1');
    render(<ClientAgentPage />);

    const el = await screen.findByTestId('render-workflow');
    await waitFor(() => expect(mocks.getVersions).toHaveBeenCalledOnce());
    expect(el.getAttribute('data-version')).toBe('historical');
    expect(mocks.getVersions).toHaveBeenCalledWith({
      path: { workflow_id: 42 },
      query: { version_number: 1, limit: 1 },
    });
  });
});
