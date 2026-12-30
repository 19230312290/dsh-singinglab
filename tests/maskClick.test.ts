import { expect, it } from 'vitest';
import { maskClick } from '../src/ui/maskClick';

const mask = new EventTarget();
const input = new EventTarget();
const point = { target: mask, currentTarget: mask, button: 0, pointerId: 1, clientX: 1, clientY: 1 };

it('ignores a click on the common ancestor when selecting text', () => {
  const guard = maskClick();
  guard.onPointerDown({ ...point, target: input });
  guard.onPointerUp(point);
  expect(guard.clicked(point)).toBe(false);
});

it('only accepts one primary click starting and ending on the mask', () => {
  const guard = maskClick();
  for (const delta of [{ target: input }, { pointerId: 2 }, { clientY: 70 }]) {
    guard.onPointerDown(point);
    guard.onPointerUp({ ...point, ...delta });
    expect(guard.clicked(point)).toBe(false);
  }
  guard.onPointerDown({ ...point, button: 2 });
  guard.onPointerUp(point);
  expect(guard.clicked(point)).toBe(false);
  guard.onPointerDown(point);
  guard.onPointerCancel();
  guard.onPointerUp(point);
  expect(guard.clicked(point)).toBe(false);
  guard.onPointerDown(point);
  guard.onPointerUp(point);
  expect(guard.clicked(point)).toBe(true);
  expect(guard.clicked(point)).toBe(false);
});
