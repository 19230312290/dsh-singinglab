import { describe, expect, it } from 'vitest';
import { handoff, needsWall, wallSlot, type ScanState } from '../src/ui/wallHandoff';
import { defaults } from '../src/ui/wallSettings';

const hero = defaults('one');
const scan: ScanState = {
  items: [
    { id: 'one', title: 'First', type: 'video', video: '/first', properties: [] },
    { id: 'two', title: 'Second', type: 'scene', pkg: '/second', properties: [] },
  ],
  warnings: [], revision: 1,
};

describe('wallpaper handoff', () => {
  it('keeps the built-in image out while preferences, discovery or the first frame are pending', () => {
    expect(needsWall(true, defaults())).toBe(true);
    expect(needsWall(false, hero)).toBe(true);
    expect(needsWall(false, hero, { ...scan, items: [], busy: true })).toBe(true);
    expect(needsWall(false, hero, scan, { id: 'one', mode: 'loading' })).toBe(true);
    expect(needsWall(false, hero, scan, { id: 'two', mode: 'default' })).toBe(true);
  });

  it('honors explicit defaults, a missing project and a confirmed failure without forgetting the choice', () => {
    expect(needsWall(false, defaults(), scan)).toBe(false);
    expect(needsWall(false, hero, { ...scan, items: [] })).toBe(false);
    expect(needsWall(false, hero, scan, { id: 'one', mode: 'default' })).toBe(false);
    expect(needsWall(false, hero, scan, { id: 'one', mode: 'preview' })).toBe(true);
    expect(wallSlot(hero, scan)?.settings.project?.video).toBe('/first');
  });

  it('reuses a renderer when only the page or crop changes', () => {
    const first = wallSlot(hero, scan)!;
    const full = wallSlot({ ...hero, zoom: 1.4, x: -8 }, scan)!;
    expect(first.key).toBe(full.key);
    expect(handoff(first, full)).toEqual([full]);
    expect(full.settings.x).toBe(-8);
    expect(first.settings.x).toBe(0);
  });

  it('holds one usable layer during discovery and cancels a pending replacement on reversal', () => {
    const first = wallSlot(hero, scan)!;
    const second = wallSlot(defaults('two'), scan)!;
    expect(handoff(first, undefined)).toEqual([first]);
    expect(handoff(first, second)).toEqual([first, second]);
    expect(handoff(first, wallSlot(hero, scan))).toEqual([first]);
    expect(handoff(second, second)).toEqual([second]);
  });

  it('retries after refresh even when the project ID is unchanged', () => {
    const initial = wallSlot(hero, scan)!;
    const refresh = wallSlot(hero, { ...scan, revision: 2 })!;
    expect(refresh.key).not.toEqual(initial.key);
    expect(handoff(initial, refresh)).toHaveLength(2);
    expect(wallSlot(hero, { ...scan, items: [] })).toBeUndefined();
  });
});
