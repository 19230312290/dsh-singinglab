type Point = { pointerId: number; clientX: number; clientY: number; target: EventTarget; currentTarget: EventTarget; button: number };

// A drag from an input to the mask produces a click on their common ancestor.
// Wait for click so that releasing the mouse cannot hit the page underneath.
export function maskClick() {
  let start: { id: number; x: number; y: number } | undefined;
  let ready = false;
  const reset = () => { start = undefined; ready = false; };
  return {
    onPointerDown(e: Point) {
      reset();
      if (e.target === e.currentTarget && e.button === 0)
        start = { id: e.pointerId, x: e.clientX, y: e.clientY };
    },
    onPointerUp(e: Point) {
      ready = !!start && start.id === e.pointerId && e.target === e.currentTarget &&
        Math.hypot(e.clientX - start.x, e.clientY - start.y) < 6;
      start = undefined;
    },
    onPointerCancel: reset,
    clicked(e: Pick<Point, 'target' | 'currentTarget'>) {
      const ok = ready && e.target === e.currentTarget;
      reset();
      return ok;
    },
  };
}
