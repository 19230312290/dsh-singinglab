import { useRef, useState, type PointerEvent, type CSSProperties } from 'react';

const key = 'dsh-singinglab.card';
type Point = { x: number; y: number };
const unit = (n: number) => Math.max(0, Math.min(1, n));
function read(): Point | null {
  try {
    const p = JSON.parse(localStorage.getItem(key) || 'null');
    if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) return { x: unit(p.x), y: unit(p.y) };
  } catch { /* 存储不可用时使用场景的默认位置 */ }
  return null;
}

/** 比例相对于可移动距离，CSS 根据实际卡片尺寸扣除边距，缩小窗口后把手仍在屏内。 */
export function useCardPosition() {
  const card = useRef<HTMLElement>(null);
  const [point, setPoint] = useState(read);
  const start = useRef<{ id: number; dx: number; dy: number } | null>(null);
  const style: CSSProperties | undefined = point ? {
    left: `calc(${point.x * 100}% + ${10 - point.x * 20}px)`,
    top: `calc(${point.y * 100}% + ${64 - point.y * 74}px + var(--sl-extra-top, 0px) * ${1 - point.y} - var(--sl-extra-bottom, 0px) * ${point.y})`,
    translate: `${-point.x * 100}% ${-point.y * 100}%`,
    bottom: 'auto', right: 'auto',
  } : undefined;
  const persist = (p: Point | null) => {
    try { if (p) localStorage.setItem(key, JSON.stringify(p)); else localStorage.removeItem(key); } catch { /* 只在本次生效 */ }
  };
  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || !e.isPrimary || !card.current || (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    const box = card.current.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { id: e.pointerId, dx: e.clientX - box.left, dy: e.clientY - box.top };
  };
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const s = start.current;
    const el = card.current;
    if (!s || s.id !== e.pointerId || !el?.parentElement) return;
    const pane = el.parentElement.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const css = getComputedStyle(el);
    const top = 64 + (parseFloat(css.getPropertyValue('--sl-extra-top')) || 0);
    const bottom = 10 + (parseFloat(css.getPropertyValue('--sl-extra-bottom')) || 0);
    setPoint({
      x: unit((e.clientX - pane.left - s.dx - 10) / Math.max(1, pane.width - box.width - 20)),
      y: unit((e.clientY - pane.top - s.dy - top) / Math.max(1, pane.height - box.height - top - bottom)),
    });
  };
  const finish = (e: PointerEvent<HTMLElement>) => {
    if (start.current?.id !== e.pointerId) return;
    start.current = null;
    persist(point);
  };
  const reset = () => { setPoint(null); persist(null); };
  const grip = { onPointerDown, onPointerMove, onPointerUp: finish, onPointerCancel: finish, onLostPointerCapture: finish,
    onDoubleClick: reset, title: '按住拖动播放器，双击恢复位置' };
  return { card, style, grip };
}
