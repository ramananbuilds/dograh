'use client';

import type { ReactNode } from 'react';

import { PlatformNav } from '@/components/platform/PlatformNav';

export default function PlatformLayout({ children }: { children: ReactNode }) {
  return <PlatformNav>{children}</PlatformNav>;
}
