"use client";

import { Loader2, Search } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import {
  getCatalogFacetsApiV1VoiceCatalogFacetsGet,
  getClientCatalogApiV1VoiceCatalogGet,
} from '@/client/sdk.gen';
import { PageLayout } from '@/components/layout/PageLayout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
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

interface CatalogVoice {
  uuid: string;
  name: string;
  description: string | null;
  language: string | null;
  accent: string | null;
  gender: string | null;
  age: string | null;
  use_cases: string[];
  tier: string;
  tier_label: string;
  price_per_minute_usd: number;
  preview_url: string | null;
}

interface Facets {
  languages: string[];
  accents: string[];
  genders: string[];
  tiers: string[];
  use_cases: string[];
}

const ALL = '__all__';

export default function ClientCatalogPage() {
  const { user, loading: authLoading } = useAuth();
  const billingCurrency = useBillingCurrency();
  const price = (value: number) =>
    formatBillingMoney(value, billingCurrency, 4, 4);
  const hasFetched = useRef(false);

  const [voices, setVoices] = useState<CatalogVoice[]>([]);
  const [facets, setFacets] = useState<Facets | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [language, setLanguage] = useState(ALL);
  const [gender, setGender] = useState(ALL);
  const [tier, setTier] = useState(ALL);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [catalog, facetResponse] = await Promise.all([
        getClientCatalogApiV1VoiceCatalogGet(),
        getCatalogFacetsApiV1VoiceCatalogFacetsGet(),
      ]);
      if (catalog.error) {
        toast.error(detailFromError(catalog.error, 'Failed to load the voice catalog'));
      } else if (catalog.data) {
        setVoices(catalog.data as unknown as CatalogVoice[]);
      }
      if (!facetResponse.error && facetResponse.data) {
        setFacets(facetResponse.data as unknown as Facets);
      }
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to load the voice catalog'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading || !user || hasFetched.current) return;
    hasFetched.current = true;
    void load();
  }, [authLoading, user, load]);

  // Filtering is client-side over the already-priced list: the catalog is small
  // (tens of voices, not thousands) and the price is derived server-side, so
  // re-querying per keystroke would buy nothing.
  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return voices.filter((voice) => {
      if (language !== ALL && (voice.language ?? '') !== language) return false;
      if (gender !== ALL && (voice.gender ?? '') !== gender) return false;
      if (tier !== ALL && voice.tier !== tier) return false;
      if (!needle) return true;
      return [voice.name, voice.description, voice.language, voice.accent, voice.gender]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(needle));
    });
  }, [voices, search, language, gender, tier]);

  const cheapest = visible.length > 0 ? visible[0].price_per_minute_usd : 0;
  const priciest = visible.length > 0
    ? visible[visible.length - 1].price_per_minute_usd
    : 0;

  return (
    <PageLayout
      title="Voice catalog"
      description="Every voice, with its per-minute price. Pick by quality tier and language — the price is what you pay per minute of call time."
      actions={
        <Button variant="outline" onClick={() => void load()} disabled={loading}>
          <Loader2 className={loading ? 'animate-spin' : undefined} />
          Refresh
        </Button>
      }
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search voices"
            className="pl-8"
          />
        </div>
        <FilterSelect
          label="Language"
          value={language}
          onChange={setLanguage}
          options={facets?.languages ?? []}
        />
        <FilterSelect
          label="Gender"
          value={gender}
          onChange={setGender}
          options={facets?.genders ?? []}
        />
        <FilterSelect
          label="Quality"
          value={tier}
          onChange={setTier}
          options={facets?.tiers ?? []}
        />
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
          <Loader2 className="animate-spin" />
          Loading voices…
        </div>
      ) : visible.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            {voices.length === 0
              ? 'No voices are available yet.'
              : 'No voices match these filters.'}
          </CardContent>
        </Card>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {visible.length} voice{visible.length === 1 ? '' : 's'} ·{' '}
            {price(cheapest)}–{price(priciest)} per minute
          </p>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {visible.map((voice) => (
              <Card key={voice.uuid}>
                <CardContent className="space-y-3 pt-6">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{voice.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {[voice.language, voice.accent, voice.gender]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </div>
                    </div>
                    <Badge variant="secondary">{voice.tier_label}</Badge>
                  </div>

                  {voice.description && (
                    <p className="line-clamp-2 text-sm text-muted-foreground">
                      {voice.description}
                    </p>
                  )}

                  {voice.use_cases.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {voice.use_cases.map((useCase) => (
                        <Badge key={useCase} variant="outline">
                          {useCase}
                        </Badge>
                      ))}
                    </div>
                  )}

                  <div className="flex items-center justify-between border-t pt-3">
                    <span className="font-medium">
                      {price(voice.price_per_minute_usd)}
                      <span className="text-xs font-normal text-muted-foreground">
                        {' '}
                        / min
                      </span>
                    </span>
                    {voice.preview_url && (
                      <audio
                        controls
                        preload="none"
                        src={voice.preview_url}
                        className="h-8 max-w-40"
                      />
                    )}
                  </div>

                  <Button asChild size="sm" variant="outline" className="w-full">
                    <Link
                      href={`/client/agents/new?voice=${encodeURIComponent(voice.uuid)}&voiceName=${encodeURIComponent(voice.name)}`}
                    >
                      Use voice
                    </Link>
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        </>
      )}
    </PageLayout>
  );
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: string[];
}) {
  return (
    <div className="w-44">
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger>
          <SelectValue placeholder={label} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>{label}: any</SelectItem>
          {options.map((option) => (
            <SelectItem key={option} value={option}>
              {option}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
