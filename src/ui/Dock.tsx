/**
 * 全局迷你播放条：人不在「唱歌」页面时（比如在对话里等学歌、学完自动放）也能看到在放什么，
 * 并且随手就能暂停。挂在 DSH 的 shell.overlay 里，默认浮在输入框上方；按住左侧六点把手可以拖到任意位置，
 * 点「收起」缩成一颗小圆片（还能点开、也能拖），位置和收起状态会记住。回到「唱歌」页面后自动让位。
 */

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from './api';
import { namedSong } from '../collections';
import { dockSong, getEngine } from './engine';
import { Icon } from './icons';

interface Pos { x: number; y: number }
const POS_KEY = 'dsh-singinglab.dock.pos';
const COLLAPSED_KEY = 'dsh-singinglab.dock.collapsed';
/** 默认离右边、下边的距离：让开输入框和底部的模式 / 模型控件 */
const EDGE_X = 18;
const EDGE_Y = 150;
const SAFE = 8;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

function readPos(): Pos | null {
  try {
    const raw = localStorage.getItem(POS_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<Pos>;
    if (typeof v.x === 'number' && typeof v.y === 'number' && Number.isFinite(v.x) && Number.isFinite(v.y)) return { x: v.x, y: v.y };
  } catch { /* 存不了就算了 */ }
  return null;
}

function readCollapsed(): boolean {
  try { return localStorage.getItem(COLLAPSED_KEY) === '1'; } catch { return false; }
}

export function Dock({ onOpen }: { onOpen: () => void }) {
  const engine = getEngine();
  const s = useSyncExternalStore(engine.subscribe, engine.getState);
  const current = dockSong(s);
  const song = current && namedSong(current, s.collections);
  const [coverOk, setCoverOk] = useState(true);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [pos, setPos] = useState<Pos | null>(readPos);
  const posRef = useRef<Pos | null>(pos);
  const elRef = useRef<HTMLElement | null>(null);
  const drag = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number; moved: boolean } | null>(null);
  const dragged = useRef(false);

  const applyPos = (next: Pos) => {
    posRef.current = next;
    setPos(next);
    try { localStorage.setItem(POS_KEY, JSON.stringify(next)); } catch { /* 存不了就算了 */ }
  };

  useEffect(() => { setCoverOk(true); }, [song?.id]);

  // 第一次出现 / 收起展开 / 窗口变化时：摆到不挡输入框的默认位置，或把拖出去的部分拉回可视范围
  useEffect(() => {
    if (!song) return;
    const fit = () => {
      const el = elRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const maxX = window.innerWidth - r.width - SAFE;
      const maxY = window.innerHeight - r.height - SAFE;
      const base = posRef.current;
      const next = base
        ? { x: clamp(base.x, SAFE, maxX), y: clamp(base.y, SAFE, maxY) }
        : { x: clamp(window.innerWidth - r.width - EDGE_X, SAFE, maxX), y: clamp(window.innerHeight - r.height - EDGE_Y, SAFE, maxY) };
      if (!base || next.x !== base.x || next.y !== base.y) applyPos(next);
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [song?.id, collapsed]);

  const startDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || !e.isPrimary) return;
    const el = elRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    drag.current = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, originX: r.left, originY: r.top, moved: false };
    dragged.current = false;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 不支持捕获也能拖 */ }
  };

  const moveDrag = (e: React.PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
    if (!d.moved) {
      if (Math.hypot(dx, dy) < 4) return;
      d.moved = true;
      dragged.current = true;
    }
    const r = elRef.current?.getBoundingClientRect();
    applyPos({
      x: clamp(d.originX + dx, SAFE, window.innerWidth - (r?.width ?? 0) - SAFE),
      y: clamp(d.originY + dy, SAFE, window.innerHeight - (r?.height ?? 0) - SAFE),
    });
    e.preventDefault();
  };

  const endDrag = (e: React.PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    drag.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* 没捕获就算了 */ }
  };

  const setCollapsedState = (v: boolean) => {
    setCollapsed(v);
    try { localStorage.setItem(COLLAPSED_KEY, v ? '1' : '0'); } catch { /* 存不了就算了 */ }
  };

  if (!song) return null;
  const sub = s.loading
    ? '正在载入…'
    : [song.voice, song.who || song.artist].filter(Boolean).join(' · ') || '未知歌手';
  const cover = coverOk
    ? <img src={api.coverUrl(song.id)} alt="" draggable={false} onError={() => setCoverOk(false)} />
    : <Icon name="fish" size={18} />;
  const style = pos ? { left: pos.x, top: pos.y } : undefined;

  if (collapsed) {
    return (
      <div
        role="button"
        tabIndex={0}
        ref={(el) => { elRef.current = el; }}
        className={`sl-dock-mini${s.playing ? ' is-playing' : ''}${pos ? ' is-pos' : ''}`}
        style={style}
        title="拖动可移动，点击展开迷你播放条"
        aria-label={`展开迷你播放条：${song.title}`}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDragStart={(e) => e.preventDefault()}
        onClick={() => {
          if (dragged.current) { dragged.current = false; return; }
          setCollapsedState(false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setCollapsedState(false);
          }
        }}
      >
        <span className="sl-dock-cover sl-dock-mini-cover">{cover}</span>
        {s.playing ? <span className="sl-dock-mini-dot" aria-hidden /> : null}
      </div>
    );
  }

  return (
    <section
      ref={(el) => { elRef.current = el; }}
      className={`sl-dock${pos ? ' is-pos' : ''}`}
      style={style}
      aria-label="正在播放"
    >
      <span
        className="sl-dock-grip"
        title="按住拖动"
        aria-hidden="true"
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <Icon name="grip" size={14} />
      </span>
      <button className="sl-dock-main" onClick={onOpen} title="打开唱歌播放器（也可以点歌名或封面）" aria-label={`打开播放器：${song.title}`}>
        <span className="sl-dock-cover">{cover}</span>
        <span className="sl-dock-text">
          <span className="sl-dock-title">{song.title}</span>
          <span className="sl-dock-sub">{sub}</span>
        </span>
      </button>
      <div className="sl-dock-ctls">
        <button className="sl-dock-btn sl-dock-play" onClick={() => engine.toggle()} title={s.playing ? '暂停' : '播放'} aria-label={s.playing ? '暂停' : '播放'}>
          <Icon name={s.playing ? 'pause' : 'play'} size={18} />
        </button>
        <button className="sl-dock-btn" onClick={() => engine.step(1)} title="下一首" aria-label="下一首">
          <Icon name="next" size={17} />
        </button>
        <button className="sl-dock-btn sl-dock-open" onClick={onOpen} title="打开唱歌播放器" aria-label="打开播放器">
          <Icon name="disc" size={14} /><span>播放器</span>
        </button>
        <button className="sl-dock-btn sl-dock-collapse" onClick={() => setCollapsedState(true)} title="收起迷你播放条" aria-label="收起迷你播放条">
          <Icon name="down" size={16} />
        </button>
      </div>
      <DockProgress playing={s.playing} track={song.id} />
    </section>
  );
}

/** 迷你条底部的细进度线，播放时才每帧更新 */
function DockProgress({ playing, track }: { playing: boolean; track: string }) {
  const engine = getEngine();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const paint = () => {
      const d = engine.state.duration || 0;
      const p = d ? Math.min(100, Math.max(0, engine.time / d * 100)) : 0;
      ref.current?.style.setProperty('--p', `${p}%`);
    };
    paint();
    if (!playing) return;
    let raf = 0;
    const frame = () => { paint(); raf = requestAnimationFrame(frame); };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [engine, playing, track]);
  return <div className="sl-dock-progress" ref={ref} aria-hidden><i /></div>;
}
