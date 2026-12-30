import { expect, it } from 'vitest';
import { heroBounds } from '../src/ui/usePlayerMotion';

function rect(left: number, top: number, width: number, height: number): DOMRectReadOnly {
  return { left, top, width, height, bottom: top + height, right: left + width, x: left, y: top, toJSON: () => ({}) };
}

it('maps the visible banner into local CSS pixels at 125% without losing its scrolled offset', () => {
  const host = rect(250, 80, 1000, 750);
  expect(heroBounds(host, rect(275, 55, 950, 300), 800, 600)).toEqual({ left: 20, top: -20, width: 760, height: 240 });
});

it('uses a fade instead of animating toward an off-screen or unmeasured banner', () => {
  const host = rect(250, 80, 1000, 750);
  for (const b of [rect(275, -220, 950, 300), rect(275, 830, 950, 300), rect(275, 90, 0, 0)])
    expect(heroBounds(host, b, 800, 600)).toBeUndefined();
});
