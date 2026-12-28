import React, { useEffect, useRef, useState } from 'react';
import { FPS, HER_HIGH, HER_LOW, type Note, type Range } from '../pitch';
import type { Phrase } from './phrases';
import { dragRange, fitRange, hitOverview, overviewClock, overviewWheel, rangeOf, zoomRange, type Grip, type OverviewRange } from './overviewMath';

interface Props {
  notes: Note[]; dur: number; view: { t0: number }; span: number; head: number;
  sel: Range | null; keyShift: number; phrases: Phrase[]; envelope?: number[];
  minSpan?: number;
  onView: (startSec: number, spanSec: number) => void;
  onSeek: (sec: number) => void;
  onGestureChange?: (dragging: boolean) => void;
}

const H = 52;
const css = `
.sl-pitch-nav {position:relative; flex:0 0 ${H}px; min-width:0; user-select:none; touch-action:none; border-radius:8px;
  overflow:hidden; background:#0e1626; box-shadow:inset 0 0 0 1px #92b5eb20; font:11px/1.45 system-ui,sans-serif; font-variant-numeric:tabular-nums;}
.sl-pitch-nav:focus-visible {outline:2px solid #9dcaff;outline-offset:1px}
.sl-pitch-nav canvas {width:100%;height:100%;display:block;pointer-events:none}
.sl-pitch-nav > i {position:absolute;pointer-events:none;box-sizing:border-box;}
.sl-pitch-nav .sl-pn-view {inset-block:1px; border:1.5px solid #92c7ff; border-radius:5px;
  background:#509aff16; box-shadow:0 0 0 200vw #050d1d47; min-width:2px}
.sl-pitch-nav .sl-pn-grip {position:absolute;inset-block:0;width:8px;background:#6da4e4;display:grid;place-items:center}
.sl-pitch-nav .sl-pn-grip:first-child {left:-1px;border-radius:4px 1px 1px 4px}
.sl-pitch-nav .sl-pn-grip:last-child {right:-1px;border-radius:1px 4px 4px 1px}
.sl-pitch-nav .sl-pn-grip::after {content:'';width:2px;height:14px;background:#122b51;border-radius:1px}
.sl-pitch-nav .sl-pn-grip.active {background:#cdeaff}
.sl-pitch-nav .tiny .sl-pn-grip {width:4px;transform:translateX(-70%)}
.sl-pitch-nav .tiny .sl-pn-grip:last-child {transform:translateX(70%)}
.sl-pitch-nav .sl-pn-selection {inset-block:15px 3px;min-width:2px;border-radius:2px;background:#ffc98231;border-bottom:3px solid #ffcb83}
.sl-pitch-nav .sl-pn-head {inset-block:0;background:#d5f3ff;width:1.5px;box-shadow:0 0 5px #65caff7a}
.sl-pitch-nav .sl-pn-head::after {content:'';position:absolute;top:0;left:-4px;border:5px solid transparent;border-top:6px solid #d5f3ff}
.sl-pitch-nav .sl-pn-label {position:absolute;top:3px;left:50%;transform:translateX(-50%);max-width:88%;white-space:nowrap;
  color:#e5f4ff;padding:1px 7px;overflow:hidden;text-overflow:ellipsis;background:#0b162aef;border-radius:4px;pointer-events:none}
`;

type Drag = { id: number; grip: Grip; x: number; initial: OverviewRange; moved: boolean };
const cursor = (grip: Grip, down: boolean) =>
  grip === 'track' ? 'pointer' : grip === 'body' ? (down ? 'grabbing' : 'grab') : 'ew-resize';

/** 波形、音符、句首与时间刻度只在数据或尺寸变化时重绘。播放头和视窗独立移动。 */
export function PitchOverview({ notes, dur, view, span, head, sel, keyShift, onView, onSeek, phrases, envelope, minSpan, onGestureChange }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState<{ grip: Grip; time: number } | null>(null);
  const [held, setHeld] = useState(false);
  const drag = useRef<Drag | null>(null);
  // 底部单击会取消选区。给双击留出时间，避免第一次抬手就丢失要放大的选段。
  const seekTimer = useRef<ReturnType<typeof setTimeout> | undefined>();
  const cancelSeek = () => { clearTimeout(seekTimer.current); seekTimer.current = undefined; };
  useEffect(() => cancelSeek, [sel]);
  const duration = Math.max(.01, dur);
  const limits = { duration, minSpan: Math.max(.01, minSpan ?? (width - 46) / 800) };
  const current = rangeOf(view.t0, span, limits);
  const change = (r: OverviewRange) => onView(r.start, r.span);
  const part = (seconds: number) => Math.max(0, Math.min(1, seconds / duration));
  const percent = (seconds: number) => part(seconds) * 100 + '%';
  const bounds = (x: number) => {
    const r = root.current!.getBoundingClientRect();
    const local = x - r.left;
    const w = Math.max(1, r.width);
    return { time: Math.max(0, Math.min(duration, local / w * duration)), w,
      grip: hitOverview(local, part(current.start) * w, part(current.start + current.span) * w) };
  };

  useEffect(() => {
    const el = root.current!;
    const resize = () => setWidth(Math.max(1, el.clientWidth));
    const observer = new ResizeObserver(resize);
    resize(); observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const c = canvas.current!;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(width * dpr); c.height = Math.round(H * dpr);
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    const X = (seconds: number) => seconds * width / duration;
    const interval = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 3600].find(d => X(d) >= 77) ?? Math.ceil(77 / X(1));
    ctx.font = '10px system-ui, sans-serif';
    for (let t = 0; t < duration; t += interval) {
      const x = Math.round(X(t));
      ctx.fillStyle = '#93b4df20'; ctx.fillRect(x, 2, 1, H - 4);
      ctx.fillStyle = '#aec3dc';
      if (x + 43 < width) ctx.fillText(overviewClock(t, false), x + (t ? 4 : 11), 12);
    }
    const env = envelope?.length ? envelope : null;
    if (env) {
      // 按像素取峰，局部尖峰不因整曲缩略而消失。
      ctx.fillStyle = '#7098c745';
      for (let i = 0; i < width; i++) {
        const a = Math.floor(i * env.length / width), b = Math.ceil((i + 1) * env.length / width);
        let peak = 0;
        for (let k = a; k < b; k++) peak = Math.max(peak, Math.min(1, env[k] || 0));
        ctx.fillRect(i, 32 - 16 * peak, 1, 32 * peak);
      }
    }
    let lo = Infinity, hi = -Infinity;
    for (const n of notes) { lo = Math.min(lo, n.midi); hi = Math.max(hi, n.midi); }
    for (const n of notes) {
      const m = Math.round(n.midi) + keyShift;
      const y = 45 - 27 * (n.midi - lo + 1) / (hi - lo + 2);
      ctx.fillStyle = m < HER_LOW || m > HER_HIGH ? '#e8949f' : '#8ebcf3';
      ctx.fillRect(X(n.a / FPS), y - 1, Math.max(1, X((n.b - n.a) / FPS)), 2);
    }
    ctx.fillStyle = '#bcd9ff7d';
    for (const p of phrases) ctx.fillRect(Math.round(X(p.a / FPS)), H - 6, 1, 5);
  }, [notes, keyShift, duration, phrases, envelope, width]);

  const wheel = useRef<(e: WheelEvent) => void>(() => {});
  wheel.current = e => {
    e.preventDefault(); e.stopPropagation();
    if (drag.current) return;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? width : 1;
    const { time } = bounds(e.clientX);
    change(overviewWheel(current, time, e.deltaX * unit, e.deltaY * unit, e.shiftKey, e.ctrlKey || e.metaKey, limits));
  };
  useEffect(() => {
    const el = root.current!, handler = (e: WheelEvent) => wheel.current(e);
    el.addEventListener('wheel', handler, { passive: false });
    return () => el.removeEventListener('wheel', handler);
  }, []);

  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || drag.current || !e.isPrimary) return;
    cancelSeek(); e.preventDefault(); e.currentTarget.focus({ preventScroll: true });
    const { time, grip } = bounds(e.clientX);
    const initial = grip === 'track' ? rangeOf(time - current.span / 2, current.span, limits) : current;
    drag.current = { id: e.pointerId, grip, x: e.clientX, initial, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
    if (grip === 'track') change(initial);
    onGestureChange?.(true); setHeld(true); setHover({ time, grip });
  };
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d && d.id !== e.pointerId) return;
    const { time, w, grip } = bounds(e.clientX);
    setHover({ time, grip: d?.grip ?? grip });
    if (!d || (!d.moved && Math.abs(e.clientX - d.x) < 2)) return;
    d.moved = true;
    change(dragRange(d.initial, d.grip, (e.clientX - d.x) * duration / w, limits));
  };
  const finish = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (e.type === 'pointerup' && !d.moved && (d.grip === 'body' || d.grip === 'track')) {
      const time = bounds(e.clientX).time;
      if (sel) seekTimer.current = setTimeout(() => onSeek(time), 300);
      else onSeek(time);
    }
    if (e.type === 'pointercancel') change(d.initial);
    setHeld(false); setHover(null); onGestureChange?.(false);
  };
  const fit = () => {
    cancelSeek();
    const focus = sel && fitRange(sel.a / FPS, sel.b / FPS, limits);
    const fitted = focus && Math.abs(focus.start - current.start) < .01 && Math.abs(focus.span - current.span) < .01;
    change(focus && !fitted ? focus : { start: 0, span: duration });
  };
  const keyboard = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const step = current.span * (e.shiftKey ? .5 : .1);
    const center = current.start + current.span / 2;
    switch (e.key) {
      case 'ArrowLeft': case 'ArrowRight': change(dragRange(current, 'body', e.key === 'ArrowLeft' ? -step : step, limits)); break;
      case 'PageDown': case 'PageUp': change(dragRange(current, 'body', (e.key === 'PageUp' ? -1 : 1) * current.span, limits)); break;
      case 'Home': case 'End': change(rangeOf(e.key === 'Home' ? 0 : duration, current.span, limits)); break;
      case '=': case '+': case '-': case '_': change(zoomRange(current, center, ['-', '_'].includes(e.key) ? 1.5 : 1 / 1.5, limits)); break;
      case 'Enter': fit(); break;
      default: return;
    }
    e.preventDefault(); e.stopPropagation();
  };
  const label = overviewClock(current.start) + ' – ' + overviewClock(current.start + current.span);
  const cue = hover && !held ? phrases.find(p => p.a <= hover.time * FPS && hover.time * FPS < p.b) : undefined;
  return <div ref={root} data-pitch-overview="" className="sl-pitch-nav" role="slider" tabIndex={0}
    aria-label="全曲视窗起点" aria-valuetext={label} aria-valuemin={0} aria-valuemax={Math.max(0, duration - current.span)}
    aria-valuenow={current.start} aria-orientation="horizontal" aria-keyshortcuts="ArrowLeft ArrowRight Home End Enter"
    title="点按定位 · 拖动视窗平移 · 拖两端缩放 · 滚轮缩放 · Shift+滚轮平移 · 双击切换选段与整曲"
    style={{ cursor: hover ? cursor(hover.grip, held) : 'pointer' }} onKeyDown={keyboard}
    onPointerDown={down} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish}
    onLostPointerCapture={finish} onPointerLeave={() => { if (!drag.current) setHover(null); }} onDoubleClick={fit}>
    <style>{css}</style>
    <canvas ref={canvas} aria-hidden />
    {sel && <i className="sl-pn-selection" style={{ left: percent(sel.a / FPS), width: percent((sel.b - sel.a) / FPS) }} />}
    <i className={'sl-pn-view' + (part(current.span) * width < 25 ? ' tiny' : '')} style={{ left: percent(current.start), width: percent(current.span) }}>
      <b className={'sl-pn-grip' + (hover?.grip === 'left' ? ' active' : '')} />
      <b className={'sl-pn-grip' + (hover?.grip === 'right' ? ' active' : '')} />
    </i>
    <i className="sl-pn-head" style={{ left: percent(head) }} />
    {hover && <span className="sl-pn-label" aria-hidden>{held ? label : overviewClock(hover.time) + (cue?.text ? '　' + cue.text : '')}</span>}
  </div>;
}
