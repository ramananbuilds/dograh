// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

const redirectMock = vi.fn((url: string) => {
  throw new Error(`NEXT_REDIRECT:${url}`);
});

vi.mock('next/navigation', () => ({
  redirect: (url: string) => redirectMock(url),
}));

import ClientIndexPage from '@/app/(client)/client/page';

describe('ClientIndexPage', () => {
  it('redirects the portal root to /client/dashboard', () => {
    expect(() => ClientIndexPage()).toThrow('NEXT_REDIRECT:/client/dashboard');
    expect(redirectMock).toHaveBeenCalledWith('/client/dashboard');
  });
});
