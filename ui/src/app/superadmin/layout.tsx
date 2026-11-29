'use client';

import type { ReactNode } from 'react';

import { PlatformNav } from '@/components/platform/PlatformNav';

export default function SuperadminLayout({ children }: { children: ReactNode }) {
  return <PlatformNav>{children}</PlatformNav>;
}
