"use client";

import { Loader2, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { client } from '@/client/client.gen';
import { PageLayout, PageSection } from '@/components/layout/PageLayout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAppConfig } from '@/context/AppConfigContext';
import { detailFromError } from '@/lib/apiError';
import { useAuth } from '@/lib/auth';

interface BuilderConfigState {
  effective_source: 'database' | 'env' | 'mps';
  is_active: boolean;
  base_url: string;
  model: string;
  has_api_key: boolean;
  updated_at: string | null;
}

export default function PlatformProviderConnectionsPage() {
  const { user, loading: authLoading } = useAuth();
  const { refresh: refreshAppConfig } = useAppConfig();
  const hasFetched = useRef(false);

  const [loading, setLoading] = useState(true);
  const [savingBuilder, setSavingBuilder] = useState(false);
  const [builderConfig, setBuilderConfig] = useState<BuilderConfigState>({
    effective_source: 'mps',
    is_active: false,
    base_url: '',
    model: '',
    has_api_key: false,
    updated_at: null,
  });
  const [builderDraft, setBuilderDraft] = useState({
    baseUrl: '',
    model: '',
    apiKey: '',
    clearApiKey: false,
    isActive: true,
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const builderResp = await client.get({
        url: '/api/v1/platform/builder-config',
      });
      if (builderResp.error) {
        toast.error(
          detailFromError(
            builderResp.error,
            'Failed to load Agent Builder settings',
          ),
        );
      } else if (builderResp.data) {
        const cfg = builderResp.data as BuilderConfigState;
        setBuilderConfig(cfg);
        setBuilderDraft({
          baseUrl: cfg.base_url ?? '',
          model: cfg.model ?? '',
          apiKey: '',
          clearApiKey: false,
          isActive: cfg.effective_source === 'mps' ? true : cfg.is_active,
        });
      }
    } catch (error) {
      toast.error(
        detailFromError(error, 'Failed to load Agent Builder settings'),
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading || !user || hasFetched.current) return;
    hasFetched.current = true;
    void load();
  }, [authLoading, user, load]);

  const handleSaveBuilder = async () => {
    const baseUrl = builderDraft.baseUrl.trim();
    const model = builderDraft.model.trim();
    if (builderDraft.isActive && (!baseUrl || !model)) {
      toast.error(
        'Base URL and model are required to enable the custom Agent Builder.',
      );
      return;
    }

    setSavingBuilder(true);
    try {
      const response = await client.put({
        url: '/api/v1/platform/builder-config',
        body: {
          base_url: baseUrl,
          model,
          ...(builderDraft.apiKey.trim()
            ? { api_key: builderDraft.apiKey.trim() }
            : {}),
          clear_api_key: builderDraft.clearApiKey,
          is_active: builderDraft.isActive,
        },
      });
      if (response.error) {
        toast.error(
          detailFromError(
            response.error,
            'Failed to save Agent Builder settings',
          ),
        );
        return;
      }
      if (response.data) {
        const cfg = response.data as BuilderConfigState;
        setBuilderConfig(cfg);
        setBuilderDraft({
          baseUrl: cfg.base_url ?? '',
          model: cfg.model ?? '',
          apiKey: '',
          clearApiKey: false,
          isActive: cfg.is_active,
        });
      }
      toast.success('Agent Builder settings saved');
      await refreshAppConfig();
    } catch (error) {
      toast.error(
        detailFromError(error, 'Failed to save Agent Builder settings'),
      );
    } finally {
      setSavingBuilder(false);
    }
  };

  const handleResetBuilder = async () => {
    setSavingBuilder(true);
    try {
      const response = await client.delete({
        url: '/api/v1/platform/builder-config',
      });
      if (response.error) {
        toast.error(
          detailFromError(
            response.error,
            'Failed to reset Agent Builder settings',
          ),
        );
        return;
      }
      toast.success('Agent Builder reverted to default');
      await load();
      await refreshAppConfig();
    } catch (error) {
      toast.error(
        detailFromError(error, 'Failed to reset Agent Builder settings'),
      );
    } finally {
      setSavingBuilder(false);
    }
  };

  return (
    <PageLayout
      title="Agent Builder"
      description="Configure the platform-wide LLM endpoint used by the visual Agent Builder. Manage voice and model providers under Providers."
      actions={
        <div className="flex items-center gap-2">
          <Button variant="outline" asChild>
            <Link href="/provider-connections">Providers</Link>
          </Button>
          <Button variant="outline" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : undefined} />
            Refresh
          </Button>
        </div>
      }
    >
      <PageSection
        title="Agent Builder LLM"
        description="Configure an OpenAI-compatible URL, model, and API key for the Agent Builder. Leave reset to use Dograh MPS (or environment defaults)."
        actions={
          <Badge
            variant={
              builderConfig.effective_source === 'database'
                ? 'secondary'
                : 'outline'
            }
          >
            {builderConfig.effective_source === 'database'
              ? 'Custom endpoint (Platform UI)'
              : builderConfig.effective_source === 'env'
                ? 'Custom endpoint (Env)'
                : 'Dograh MPS (Default)'}
          </Badge>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1.5">
            <Label
              htmlFor="builder-base-url"
              className="text-xs text-muted-foreground"
            >
              Base URL
            </Label>
            <Input
              id="builder-base-url"
              value={builderDraft.baseUrl}
              onChange={(e) =>
                setBuilderDraft({ ...builderDraft, baseUrl: e.target.value })
              }
              placeholder="https://api.openai.com/v1"
            />
          </div>
          <div className="space-y-1.5">
            <Label
              htmlFor="builder-model"
              className="text-xs text-muted-foreground"
            >
              Model
            </Label>
            <Input
              id="builder-model"
              value={builderDraft.model}
              onChange={(e) =>
                setBuilderDraft({ ...builderDraft, model: e.target.value })
              }
              placeholder="gpt-4.1"
            />
          </div>
          <div className="space-y-1.5">
            <Label
              htmlFor="builder-api-key"
              className="text-xs text-muted-foreground"
            >
              API key
            </Label>
            <Input
              id="builder-api-key"
              type="password"
              value={builderDraft.apiKey}
              onChange={(e) =>
                setBuilderDraft({
                  ...builderDraft,
                  apiKey: e.target.value,
                  clearApiKey: false,
                })
              }
              placeholder={
                builderConfig.has_api_key && !builderDraft.clearApiKey
                  ? 'Saved — leave blank to keep'
                  : 'sk-... (optional for local)'
              }
            />
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Button
              onClick={() => void handleSaveBuilder()}
              disabled={savingBuilder}
            >
              {savingBuilder ? <Loader2 className="animate-spin" /> : null}
              Save builder config
            </Button>
            {builderConfig.effective_source === 'database' && (
              <Button
                variant="outline"
                onClick={() => void handleResetBuilder()}
                disabled={savingBuilder}
              >
                Reset
              </Button>
            )}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-6 text-xs text-muted-foreground">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={builderDraft.isActive}
              onChange={(e) =>
                setBuilderDraft({ ...builderDraft, isActive: e.target.checked })
              }
            />
            Enable custom Agent Builder endpoint
          </label>
          {builderConfig.has_api_key && (
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={builderDraft.clearApiKey}
                onChange={(e) =>
                  setBuilderDraft({
                    ...builderDraft,
                    clearApiKey: e.target.checked,
                    apiKey: e.target.checked ? '' : builderDraft.apiKey,
                  })
                }
              />
              Clear saved API key
            </label>
          )}
        </div>
      </PageSection>
    </PageLayout>
  );
}
