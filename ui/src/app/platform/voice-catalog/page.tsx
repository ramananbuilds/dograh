"use client";

import { Download, Loader2, Plus, RefreshCw, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { client } from '@/client/client.gen';
import {
  createEntryApiV1VoiceCatalogAdminEntriesPost,
  deleteEntryApiV1VoiceCatalogAdminEntriesEntryUuidDelete,
  getTiersApiV1VoiceCatalogAdminTiersGet,
  listEntriesApiV1VoiceCatalogAdminEntriesGet,
  listPricingApiV1VoiceCatalogAdminPricingGet,
  listProviderConnectionsApiV1PlatformProviderConnectionsGet,
  updateEntryApiV1VoiceCatalogAdminEntriesEntryUuidPatch,
  upsertPricingApiV1VoiceCatalogAdminPricingPut,
} from '@/client/sdk.gen';
import { PageLayout, PageSection } from '@/components/layout/PageLayout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useBillingCurrency } from '@/context/AppConfigContext';
import { detailFromError } from '@/lib/apiError';
import { useAuth } from '@/lib/auth';
import { formatBillingMoney } from '@/lib/billingDisplay';

interface CatalogEntry {
  uuid: string;
  provider: string;
  voice_id: string;
  name: string;
  tier: string;
  tier_label: string;
  description: string | null;
  language: string | null;
  accent: string | null;
  gender: string | null;
  use_cases: string[];
  price_per_minute_usd: number;
  base_rate_per_minute_usd: number;
  margin_per_minute_usd: number;
  is_active: boolean;
  revision: number;
}

interface PricingRow {
  provider: string;
  base_rate_per_minute_usd: number;
  notes: string | null;
  is_active: boolean;
}

interface Tier {
  value: string;
  label: string;
  multiplier: number;
  description: string;
}

const TIER_FALLBACK: Tier[] = [
  { value: 'economy', label: 'Economy', multiplier: 1, description: '' },
  { value: 'standard', label: 'Standard', multiplier: 1.5, description: '' },
  { value: 'premium', label: 'Premium', multiplier: 2.5, description: '' },
];

export default function VoiceCatalogAdminPage() {
  const { user, loading: authLoading } = useAuth();
  const billingCurrency = useBillingCurrency();
  const money = (value: number) =>
    formatBillingMoney(value, billingCurrency, 4, 4);
  const hasFetched = useRef(false);

  const [entries, setEntries] = useState<CatalogEntry[]>([]);
  const [pricing, setPricing] = useState<PricingRow[]>([]);
  const [tiers, setTiers] = useState<Tier[]>(TIER_FALLBACK);
  const [platformProviders, setPlatformProviders] = useState<
    Array<{ provider: string; label: string }>
  >([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importProvider, setImportProvider] = useState('elevenlabs');
  const [importTier, setImportTier] = useState('standard');

  // New-entry form. Kept in state rather than a nested component so the tier
  // list and the pricing list stay in one place.
  const [draft, setDraft] = useState({
    provider: '',
    voice_id: '',
    name: '',
    tier: 'standard',
    language: '',
    accent: '',
    gender: '',
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [entryRes, pricingRes, tierRes, connRes] = await Promise.all([
        listEntriesApiV1VoiceCatalogAdminEntriesGet(),
        listPricingApiV1VoiceCatalogAdminPricingGet(),
        getTiersApiV1VoiceCatalogAdminTiersGet(),
        listProviderConnectionsApiV1PlatformProviderConnectionsGet({
          query: { include_inactive: false },
        }),
      ]);
      if (entryRes.error) {
        toast.error(detailFromError(entryRes.error, 'Failed to load the catalog'));
      } else if (entryRes.data) {
        setEntries(entryRes.data as unknown as CatalogEntry[]);
      }
      if (pricingRes.error) {
        toast.error(detailFromError(pricingRes.error, 'Failed to load pricing'));
      } else if (pricingRes.data) {
        setPricing(pricingRes.data as unknown as PricingRow[]);
      }
      if (!tierRes.error && tierRes.data) {
        // The tiers are a code-level product decision; the fallback above only
        // covers the window before this resolves.
        setTiers(tierRes.data as unknown as Tier[]);
      }
      if (!connRes.error && Array.isArray(connRes.data)) {
        const seen = new Set<string>();
        const providers: Array<{ provider: string; label: string }> = [];
        for (const item of connRes.data) {
          const slug = String(item.provider ?? '').trim();
          if (!slug || seen.has(slug)) continue;
          seen.add(slug);
          const name = String(item.name ?? '').trim();
          providers.push({
            provider: slug,
            label: name ? `${slug} — ${name}` : slug,
          });
        }
        setPlatformProviders(providers);
        if (providers.length > 0) {
          setImportProvider((prev) =>
            prev && (seen.has(prev) || prev !== 'elevenlabs') ? prev : providers[0].provider,
          );
          setDraft((prev) => (prev.provider ? prev : { ...prev, provider: providers[0].provider }));
        }
      }
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to load the catalog'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading || !user || hasFetched.current) return;
    hasFetched.current = true;
    void load();
  }, [authLoading, user, load]);

  const handleAdd = async () => {
    if (!draft.provider || !draft.voice_id || !draft.name) {
      toast.error('Provider, voice id and name are required.');
      return;
    }
    setSaving(true);
    try {
      const response = await createEntryApiV1VoiceCatalogAdminEntriesPost({
        body: {
          provider: draft.provider,
          voice_id: draft.voice_id,
          name: draft.name,
          tier: draft.tier,
          language: draft.language || null,
          accent: draft.accent || null,
          gender: draft.gender || null,
        },
      });
      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to add the voice'));
        return;
      }
      toast.success(`${draft.name} added to the catalog`);
      setDraft({
        provider: draft.provider,
        voice_id: '',
        name: '',
        tier: draft.tier,
        language: '',
        accent: '',
        gender: '',
      });
      await load();
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to add the voice'));
    } finally {
      setSaving(false);
    }
  };

  const handleTierChange = async (entry: CatalogEntry, tier: string) => {
    try {
      const response = await updateEntryApiV1VoiceCatalogAdminEntriesEntryUuidPatch({
        path: { entry_uuid: entry.uuid },
        body: { tier, revision: entry.revision },
      });
      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to change the tier'));
        return;
      }
      toast.success(`${entry.name} moved to ${tier}`);
      await load();
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to change the tier'));
    }
  };

  const handleToggleActive = async (entry: CatalogEntry) => {
    try {
      const response = await updateEntryApiV1VoiceCatalogAdminEntriesEntryUuidPatch({
        path: { entry_uuid: entry.uuid },
        body: { is_active: !entry.is_active, revision: entry.revision },
      });
      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to update the voice'));
        return;
      }
      await load();
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to update the voice'));
    }
  };

  const handleDelete = async (entry: CatalogEntry) => {
    try {
      const response = await deleteEntryApiV1VoiceCatalogAdminEntriesEntryUuidDelete({
        path: { entry_uuid: entry.uuid },
      });
      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to delete the voice'));
        return;
      }
      toast.success(`${entry.name} removed`);
      await load();
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to delete the voice'));
    }
  };

  const handleRateSave = async (provider: string, rate: string) => {
    const parsed = Number(rate);
    if (!Number.isFinite(parsed) || parsed < 0) {
      toast.error('Enter a non-negative rate.');
      return;
    }
    setSaving(true);
    try {
      const response = await upsertPricingApiV1VoiceCatalogAdminPricingPut({
        body: {
          provider,
          base_rate_per_minute_usd: parsed,
          is_active: true,
        },
      });
      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to save the rate'));
        return;
      }
      toast.success(`Base rate saved for ${provider}`);
      await load();
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to save the rate'));
    } finally {
      setSaving(false);
    }
  };

  const handleImportFromProvider = async () => {
    const provider = importProvider.trim();
    if (!provider) {
      toast.error('Enter a platform provider name to import from.');
      return;
    }
    setImporting(true);
    try {
      const response = await client.post({
        url: '/api/v1/voice-catalog/admin/import',
        body: { provider, tier: importTier },
      });
      if (response.error) {
        toast.error(
          detailFromError(response.error, `Failed to import voices from ${provider}`),
        );
        return;
      }
      const data = response.data as
        | { created_count?: number; skipped_count?: number }
        | undefined;
      toast.success(
        `Imported ${data?.created_count ?? 0} voices (${data?.skipped_count ?? 0} already present)`,
      );
      await load();
    } catch (error) {
      toast.error(
        detailFromError(error, `Failed to import voices from ${provider}`),
      );
    } finally {
      setImporting(false);
    }
  };

  return (
    <PageLayout
      title="Voice catalog"
      description="Set what the platform pays per minute, then place each voice in a quality tier. The client price is the base rate multiplied by the tier — clients never see the base rate."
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
        title="Provider base rates"
        description="What the platform pays per minute of audio. Operator only — never shown to a client."
      >
        {pricing.length === 0 ? (
          <PricingForm
            onSave={handleRateSave}
            saving={saving}
            providers={platformProviders}
          />
        ) : (
          <div className="space-y-3">
            {pricing.map((row) => (
              <PricingForm
                key={row.provider}
                initialProvider={row.provider}
                initialRate={String(row.base_rate_per_minute_usd)}
                onSave={handleRateSave}
                saving={saving}
                providers={platformProviders}
              />
            ))}
            <PricingForm
              onSave={handleRateSave}
              saving={saving}
              providers={platformProviders}
            />
          </div>
        )}
      </PageSection>

      <PageSection
        title="Import from platform connection"
        description="Pull voices directly from an active platform provider connection into the catalog. Existing entries are skipped."
      >
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-60">
            <Field label="Platform provider">
              <ProviderFieldInput
                value={importProvider}
                onChange={setImportProvider}
                providers={platformProviders}
                placeholder="elevenlabs"
              />
            </Field>
          </div>
          <div className="w-48">
            <Field label="Default tier">
              <Select value={importTier} onValueChange={setImportTier}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {tiers.map((tier) => (
                    <SelectItem key={tier.value} value={tier.value}>
                      {tier.label} ×{tier.multiplier}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
          <Button
            onClick={() => void handleImportFromProvider()}
            disabled={importing || !importProvider.trim()}
          >
            {importing ? <Loader2 className="animate-spin" /> : <Download />}
            Import voices
          </Button>
        </div>
      </PageSection>

      <PageSection
        title="Add a voice"
        description="The voice id is the provider's own identifier. It is never returned to a client."
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Provider">
            <ProviderFieldInput
              value={draft.provider}
              onChange={(provider) => setDraft({ ...draft, provider })}
              providers={platformProviders}
              placeholder="elevenlabs"
            />
          </Field>
          <Field label="Voice id">
            <Input
              value={draft.voice_id}
              onChange={(e) => setDraft({ ...draft, voice_id: e.target.value })}
              placeholder="21m00Tcm4TlvDq8ikWAM"
            />
          </Field>
          <Field label="Display name">
            <Input
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              placeholder="Aria"
            />
          </Field>
          <Field label="Quality tier">
            <Select
              value={draft.tier}
              onValueChange={(value) => setDraft({ ...draft, tier: value })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {tiers.map((tier) => (
                  <SelectItem key={tier.value} value={tier.value}>
                    {tier.label} ×{tier.multiplier}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Language">
            <Input
              value={draft.language}
              onChange={(e) => setDraft({ ...draft, language: e.target.value })}
              placeholder="en"
            />
          </Field>
          <Field label="Accent">
            <Input
              value={draft.accent}
              onChange={(e) => setDraft({ ...draft, accent: e.target.value })}
              placeholder="american"
            />
          </Field>
          <Field label="Gender">
            <Input
              value={draft.gender}
              onChange={(e) => setDraft({ ...draft, gender: e.target.value })}
              placeholder="female"
            />
          </Field>
          <div className="flex items-end">
            <Button onClick={() => void handleAdd()} disabled={saving}>
              {saving ? <Loader2 className="animate-spin" /> : <Plus />}
              Add voice
            </Button>
          </div>
        </div>
      </PageSection>

      <PageSection
        title="Catalog"
        description={
          entries.length === 0
            ? 'No voices yet. Add one above.'
            : `${entries.length} voice${entries.length === 1 ? '' : 's'}.`
        }
      >
        {loading ? (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <Loader2 className="animate-spin" />
            Loading the catalog…
          </div>
        ) : entries.length === 0 ? (
          <p className="py-6 text-sm text-muted-foreground">
            Nothing in the catalog. Clients will see an empty voice list until you
            add entries.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">Voice</th>
                  <th className="py-2 pr-4 font-medium">Provider</th>
                  <th className="py-2 pr-4 font-medium">Tier</th>
                  <th className="py-2 pr-4 font-medium">Base / min</th>
                  <th className="py-2 pr-4 font-medium">Client / min</th>
                  <th className="py-2 pr-4 font-medium">Margin</th>
                  <th className="py-2 pr-4 font-medium">Status</th>
                  <th className="py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <tr key={entry.uuid} className="border-b last:border-0">
                    <td className="py-2 pr-4">
                      <div className="font-medium">{entry.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {[entry.language, entry.accent, entry.gender]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </div>
                    </td>
                    <td className="py-2 pr-4 text-muted-foreground">
                      {entry.provider}
                    </td>
                    <td className="py-2 pr-4">
                      <Select
                        value={entry.tier}
                        onValueChange={(value) =>
                          void handleTierChange(entry, value)
                        }
                      >
                        <SelectTrigger className="w-32">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {tiers.map((tier) => (
                            <SelectItem key={tier.value} value={tier.value}>
                              {tier.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </td>
                    <td className="py-2 pr-4 text-muted-foreground">
                      {money(entry.base_rate_per_minute_usd)}
                    </td>
                    <td className="py-2 pr-4 font-medium">
                      {money(entry.price_per_minute_usd)}
                    </td>
                    <td className="py-2 pr-4 text-emerald-700 dark:text-emerald-400">
                      {money(entry.margin_per_minute_usd)}
                    </td>
                    <td className="py-2 pr-4">
                      <Badge variant={entry.is_active ? 'secondary' : 'outline'}>
                        {entry.is_active ? 'active' : 'hidden'}
                      </Badge>
                    </td>
                    <td className="py-2">
                      <div className="flex justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleToggleActive(entry)}
                        >
                          {entry.is_active ? 'Hide' : 'Show'}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleDelete(entry)}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PageSection>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">How the price is computed</CardTitle>
          <CardDescription>
            Client price per minute = provider base rate × tier multiplier. The
            margin is the difference and is never returned to a client.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {tiers.map((tier) => (
            <Badge key={tier.value} variant="secondary">
              {tier.label} ×{tier.multiplier}
            </Badge>
          ))}
        </CardContent>
      </Card>
    </PageLayout>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

const CUSTOM_PROVIDER = '__custom__';

function ProviderFieldInput({
  value,
  onChange,
  providers,
  placeholder,
  disabled = false,
}: {
  value: string;
  onChange: (value: string) => void;
  providers: Array<{ provider: string; label: string }>;
  placeholder?: string;
  disabled?: boolean;
}) {
  const known = new Set(providers.map((p) => p.provider));
  const [customMode, setCustomMode] = useState(
    () => Boolean(value && providers.length > 0 && !known.has(value)),
  );

  if (disabled || providers.length === 0) {
    return (
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
      />
    );
  }

  const selectValue = !customMode && known.has(value) ? value : CUSTOM_PROVIDER;

  return (
    <div className="space-y-1.5">
      <Select
        value={selectValue}
        onValueChange={(next) => {
          if (next === CUSTOM_PROVIDER) {
            setCustomMode(true);
            if (known.has(value)) onChange('');
          } else {
            setCustomMode(false);
            onChange(next);
          }
        }}
      >
        <SelectTrigger>
          <SelectValue placeholder={placeholder ?? 'Select provider'} />
        </SelectTrigger>
        <SelectContent>
          {providers.map((p) => (
            <SelectItem key={p.provider} value={p.provider}>
              {p.label}
            </SelectItem>
          ))}
          <SelectItem value={CUSTOM_PROVIDER}>Custom provider…</SelectItem>
        </SelectContent>
      </Select>
      {selectValue === CUSTOM_PROVIDER && (
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder ?? 'provider slug'}
        />
      )}
    </div>
  );
}

function PricingForm({
  initialProvider = '',
  initialRate = '',
  onSave,
  saving,
  providers = [],
}: {
  initialProvider?: string;
  initialRate?: string;
  onSave: (provider: string, rate: string) => Promise<void>;
  saving: boolean;
  providers?: Array<{ provider: string; label: string }>;
}) {
  const billingCurrency = useBillingCurrency();
  const [provider, setProvider] = useState(initialProvider);
  const [rate, setRate] = useState(initialRate);

  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="w-56">
        <Field label="Provider">
          <ProviderFieldInput
            value={provider}
            onChange={setProvider}
            providers={providers}
            placeholder="elevenlabs"
            disabled={!!initialProvider}
          />
        </Field>
      </div>
      <div className="w-40">
        <Field label={`Base rate / min (${billingCurrency})`}>
          <Input
            value={rate}
            onChange={(e) => setRate(e.target.value)}
            placeholder={billingCurrency === 'INR' ? '1.5000' : '0.1500'}
            inputMode="decimal"
          />
        </Field>
      </div>
      <Button
        onClick={() => void onSave(provider, rate)}
        disabled={saving || !provider}
        variant={initialProvider ? 'outline' : 'default'}
      >
        {saving ? <Loader2 className="animate-spin" /> : null}
        Save
      </Button>
    </div>
  );
}
