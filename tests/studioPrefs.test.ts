import { afterEach, expect, it, vi } from 'vitest';
import { configured, preference, remember } from '../src/ui/studioPrefs';

afterEach(() => vi.unstubAllGlobals());
it('recognizes legacy users with a library, models or manual setup', () => {
  const empty = { mode: 'recipe', voices: [] };
  expect(configured(empty, 0)).toBe(false);
  expect(configured(empty, 1)).toBe(true);
  expect(configured({ ...empty, mode: 'manual' }, 0)).toBe(true);
  expect(configured({ ...empty, voices: [{}] }, 0)).toBe(true);
});
it('keeps onboarding decisions separate and never opts users in by default', () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: store.get.bind(store), setItem: store.set.bind(store) });
  expect(preference('auto')).toBe(false);
  remember('home');
  expect(preference('guide')).toBe(false);
  remember('guide');
  remember('auto');
  expect(preference('auto')).toBe(true);
  remember('auto', false);
  expect(preference('auto')).toBe(false);
  expect(preference('home') && preference('guide')).toBe(true);
});
