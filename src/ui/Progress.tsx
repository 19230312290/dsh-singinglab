import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { getEngine } from './engine';

const fmt = (sec: number) => {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
};

export function Progress({ label = '歌曲进度' }: { label?: string }) {
  const engine = getEngine();
  const duration = useSyncExternalStore(engine.subscribe, () => engine.state.duration);
  const now = useRef<HTMLSpanElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const pointer = useRef<number | null>(null);

  useEffect(() => {
    const input = slider.current!;
    let raf = 0;
    const frame = () => {
      const d = engine.state.duration || 0;
      const t = pointer.current === null ? engine.time : input.valueAsNumber;
      if (pointer.current === null) input.value = String(t);
      input.style.setProperty('--progress', (d ? Math.min(100, t / d * 100) : 0) + '%');
      const label = fmt(t);
      if (now.current && now.current.textContent !== label) {
        now.current.textContent = label;
        input.setAttribute('aria-valuetext', label);
      }
      raf = requestAnimationFrame(frame);
    };
    frame();
    return () => cancelAnimationFrame(raf);
  }, [engine]);

  const finish = (e: React.PointerEvent<HTMLInputElement>) => {
    if (pointer.current !== e.pointerId) return;
    pointer.current = null;
    engine.seek(e.currentTarget.valueAsNumber);
  };
  return (
    <div className="sl-progress">
      <input className="sl-bar" type="range" min={0} max={duration || 0} step="any" ref={slider}
        defaultValue={0} disabled={!duration} aria-label={label}
        onPointerDown={e => {
          if (e.button !== 0 || !e.isPrimary) return;
          pointer.current = e.pointerId;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerUp={finish} onLostPointerCapture={finish}
        onPointerCancel={() => { pointer.current = null; }}
        onInput={e => { if (pointer.current === null) engine.seek(e.currentTarget.valueAsNumber); }}
        onKeyDown={e => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault();
            engine.seek(engine.time + (e.key === 'ArrowLeft' ? -5 : 5));
          }
        }} />
      <div className="sl-times"><span ref={now}>0:00</span><span>{fmt(duration)}</span></div>
    </div>
  );
}
