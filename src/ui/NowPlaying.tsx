/**
 * 正在播放：整页是场景（SceneView：大肥鱼坐在窗台听歌，歌词映在窗玻璃上），
 * 角落一张磨砂玻璃小卡片放控制：转着的小唱片、歌名、频谱、进度、按钮、音量。
 * 放歌时鼠标 4 秒不动，卡片和返回键淡出，整页就是一张会动的壁纸；一动鼠标又回来。
 */

import React, { useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { api } from './api';
import { getEngine } from './engine';
import { matchesVersion, namedSong } from '../collections';
import { Icon } from './icons';
import { Progress } from './Progress';
import { Backdrop } from './Backdrop';
import { LyricsImport, openLyricsImport } from './LyricsImport';
import { useCardPosition } from './useCardPosition';
import type { SceneSpec } from './scene';

const IDLE_MS = 4000;

interface Props { active: boolean; spec: SceneSpec | null; onBack: () => void; theme: 'auto' | 'day' | 'night'; onTheme: () => void }

export function NowPlaying({ active, spec, onBack, theme, onTheme }: Props) {
  const engine = getEngine();
  const state = useSyncExternalStore(engine.subscribe, engine.getState);
  const song = useMemo(() => state.current && namedSong(state.current, state.collections), [state.current, state.collections]);
  const id = song?.id ?? state.queue[state.index] ?? null;
  const [listOpen, setListOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [display, setDisplay] = useState(false);
  const [over, setOver] = useState(false);
  const { card, style, grip } = useCardPosition();
  const idle = useIdle(active && state.playing && !over && !display && !listOpen && !state.error);
  useEffect(() => { setDisplay(false); setOver(false); }, [id, active]);

  return (
    <div className={`sl-now ${idle ? 'is-idle' : ''} ${listOpen ? 'is-list' : ''}`}>
      <Backdrop key={id} song={song} spec={spec} active={active} settings={display} close={() => setDisplay(false)} />
      {state.playing ? (
        <button className="sl-quickpause" onClick={() => engine.toggle()} title="暂停" aria-label="暂停">
          <Icon name="pause" size={18} />
        </button>
      ) : null}
      <button className="sl-back sl-library-back" onClick={onBack} title="回到歌库" aria-label="回到歌库">
        <Icon name="down" size={20} /><span>歌库</span>
      </button>
      {!song && !state.loading ? (
        <div className="sl-player-empty">
          {state.error && <div role="alert">{state.error}</div>}
          <button className="sl-btn sl-btn-primary" onClick={onBack}><Icon name="disc" size={18} />从歌库选一首歌</button>
        </div>
      ) : collapsed ? (
        <button className="sl-back sl-expand" onClick={() => setCollapsed(false)} title="展开播放器" aria-label="展开播放器">
          <Icon name="disc" size={18} /><span>展开</span>
        </button>
      ) : (
      <section className={`sl-card sl-card-${spec?.card ?? 'left'}`} ref={card} style={style}
        onPointerEnter={() => setOver(true)} onPointerLeave={() => setOver(false)}>
        <div className="sl-card-actions" {...grip}>
          <Icon name="grip" size={18} />
          <button onClick={openLyricsImport} disabled={!song} title="导入或编辑歌词"><Icon name="lyrics" size={16} />歌词</button>
          <button onClick={() => setDisplay(true)} disabled={!song} title="更换画面或播放 MV"><Icon name="scene" size={16} />画面</button>
          <button onClick={() => song && engine.openEditor(song.id)} disabled={!song} title="选择角色，试听后再保存"><Icon name="tune" size={16} />换声</button>
          <button onClick={() => { setOver(false); setCollapsed(true); }} title="收起播放器"><Icon name="down" size={16} />收起</button>
        </div>
        <div className="sl-card-head" {...grip}>
          <MiniDisc id={id} />
          <div className="sl-card-meta">
            <div className="sl-title" title={song?.title} tabIndex={0}>{song?.title ?? (state.loading ? '……' : '还没放歌')}</div>
            <div className="sl-artist">
              {song?.voice || song?.artist || '未知歌手'}
              {song?.who ? <span className="sl-who"> · {song.who}</span> : null}
            </div>
            <Spectrum />
          </div>
        </div>
        <Progress key={id} />
        <Controls onList={() => setListOpen((v) => !v)} listOpen={listOpen} theme={theme} onTheme={onTheme} />
        {state.error ? <div className="sl-error">{state.error}</div> : null}
      </section>)}
      {song && <LyricsImport key={song.id} song={song} />}
      <Playlist open={listOpen} side={spec?.card === 'left' ? 'left' : 'right'} onClose={() => setListOpen(false)} />
    </div>
  );
}

/** 放歌时鼠标、键盘一段时间没动 → true */
function useIdle(playing: boolean): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (!playing) { setIdle(false); return; }
    let timer = window.setTimeout(() => setIdle(true), IDLE_MS);
    const wake = () => {
      setIdle(false);
      clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), IDLE_MS);
    };
    window.addEventListener('pointermove', wake);
    window.addEventListener('pointerdown', wake);
    window.addEventListener('keydown', wake);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointermove', wake);
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
    };
  }, [playing]);
  return idle;
}

function MiniDisc({ id }: { id: string | null }) {
  const engine = getEngine();
  const playing = useSyncExternalStore(engine.subscribe, () => engine.state.playing);
  const [ok, setOk] = useState(true);
  useEffect(() => setOk(true), [id]);
  return (
    <div className={`sl-minidisc ${playing ? 'is-playing' : ''}`}>
      <div className="sl-minidisc-spin">
        <div className="sl-minidisc-label">
          {id && ok ? <img src={api.coverUrl(id)} alt="" onError={() => setOk(false)} /> : <Icon name="fish" size={18} />}
        </div>
      </div>
    </div>
  );
}

/** 歌名下面一排细细的频谱 */
function Spectrum() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const g = canvas?.getContext('2d');
    if (!canvas || !g) return;
    const engine = getEngine();
    const n = 40;
    const bars = new Float32Array(n);
    const smooth = new Float32Array(n);
    let raf = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      if (document.hidden) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      engine.spectrum(bars);
      const step = w / n;
      const grad = g.createLinearGradient(0, 0, w, 0);
      grad.addColorStop(0, '#5aa7ff');
      grad.addColorStop(1, '#8fd3ff');
      g.fillStyle = grad;
      for (let i = 0; i < n; i++) {
        smooth[i] += (bars[i] - smooth[i]) * 0.35;
        const v = Math.pow(smooth[i], 1.5);
        const bh = Math.max(2, v * h);
        const x = i * step + step * 0.2;
        g.globalAlpha = 0.45 + v * 0.55;
        g.beginPath();
        g.roundRect(x, h - bh, step * 0.6, bh, step * 0.3);
        g.fill();
      }
      g.globalAlpha = 1;
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas className="sl-spectrum" ref={ref} />;
}

/** 歌单抽屉：不用回歌库也能换歌。默认列的是播放队列，搜索时搜整个歌库 */
function Playlist({ open, side, onClose }: { open: boolean; side: 'left' | 'right'; onClose: () => void }) {
  const engine = getEngine();
  const s = useSyncExternalStore(engine.subscribe, engine.getState);
  const [query, setQuery] = useState('');
  const q = useDeferredValue(query.trim().toLowerCase());
  const listRef = useRef<HTMLDivElement>(null);
  const byId = useMemo(() => new Map(s.songs.map((x) => [x.id, x])), [s.songs]);
  const rows = useMemo(() => {
    const list = q ? s.songs.filter(x => matchesVersion(x, s.collections, q))
      : s.queue.length ? s.queue.map(id => byId.get(id)).filter((x): x is NonNullable<typeof x> => !!x) : s.songs;
    return list.map(song => namedSong(song, s.collections));
  }, [q, s.queue, s.songs, byId, s.collections]);
  const currentId = s.current?.id ?? s.queue[s.index];

  // 打开时把正在放的那首滚到视线里
  useEffect(() => {
    if (!open || q) return;
    const el = listRef.current?.querySelector('.is-current') as HTMLElement | null;
    el?.scrollIntoView({ block: 'center' });
  }, [open, q]);

  const pick = (id: string) => {
    if (id === currentId) { if (!s.playing) engine.toggle(); return; }
    if (q) void engine.playSong(id, rows.map((x) => x.id));
    else engine.jump(id);
  };

  return (
    <aside className={`sl-drawer sl-drawer-${side} ${open ? 'is-open' : ''}`} aria-hidden={!open} ref={(el) => { el?.toggleAttribute('inert', !open); }}>
      <div className="sl-drawer-head">
        <div className="sl-drawer-title">{q ? `找到 ${rows.length} 首` : `播放列表 · ${rows.length} 首`}</div>
        <button className="sl-ctl sl-small" onClick={onClose} title="收起"><Icon name="close" size={18} /></button>
      </div>
      <label className="sl-search sl-drawer-search">
        <Icon name="search" size={16} />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="在全部歌里找" />
      </label>
      <div className="sl-drawer-list" ref={listRef}>
        {rows.map((song) => (
          <button key={song.id} className={`sl-row ${song.id === currentId ? 'is-current' : ''}`} onClick={() => pick(song.id)}>
            <img className="sl-row-cover" src={api.coverUrl(song.id)} alt="" loading="lazy" onError={(e) => { (e.target as HTMLImageElement).style.visibility = 'hidden'; }} />
            <span className="sl-row-text">
              <span className="sl-row-title">{song.title}</span>
              <span className="sl-row-sub">{[song.voice, song.who || song.artist].filter(Boolean).join(' · ')}</span>
            </span>
            {song.id === currentId ? <span className="sl-row-eq">{s.playing ? <span className="sl-eq"><i /><i /><i /></span> : <Icon name="pause" size={14} />}</span> : null}
          </button>
        ))}
      </div>
    </aside>
  );
}

function Controls({ onList, listOpen, theme, onTheme }: { onList: () => void; listOpen: boolean; theme: 'auto' | 'day' | 'night'; onTheme: () => void }) {
  const engine = getEngine();
  const s = useSyncExternalStore(engine.subscribe, engine.getState);
  return (
    <>
    <div className="sl-controls">
      <button className={`sl-ctl sl-small ${s.shuffle ? 'is-on' : ''}`} onClick={() => engine.toggleShuffle()} title="随机播放"><Icon name="shuffle" size={19} /></button>
      <button className="sl-ctl" onClick={() => engine.step(-1)} title="上一首"><Icon name="prev" /></button>
      <button className="sl-ctl sl-play" onClick={() => engine.toggle()} title={s.playing ? '暂停' : '播放'}><Icon name={s.playing ? 'pause' : 'play'} /></button>
      <button className="sl-ctl" onClick={() => engine.step(1)} title="下一首"><Icon name="next" /></button>
      <button className={`sl-ctl sl-small ${s.repeat !== 'off' ? 'is-on' : ''}`} onClick={() => engine.cycleRepeat()} title={s.repeat === 'one' ? '单曲循环' : s.repeat === 'all' ? '列表循环' : '不循环'}>
        <Icon name={s.repeat === 'one' ? 'repeat1' : 'repeat'} size={19} />
      </button>
    </div>
    <div className="sl-controls sl-tools">
      <Volume />
      <button className="sl-ctl sl-small" onClick={onTheme} title={theme === 'auto' ? '主题：跟着系统' : theme === 'day' ? '主题：白天' : '主题：雨夜'}>
        <Icon name={theme === 'auto' ? 'auto' : theme === 'day' ? 'sun' : 'moon'} size={18} />
      </button>
      <button className={`sl-ctl sl-small ${listOpen ? 'is-on' : ''}`} onClick={onList} title="歌单"><Icon name="list" size={19} /></button>
      <button className="sl-ctl sl-small" onClick={() => s.current && engine.openEditor(s.current.id)} disabled={!s.current} title="修音：看她唱的音高，改音、移调"><Icon name="tune" size={19} /></button>
    </div>
    </>
  );
}

function Volume() {
  const engine = getEngine();
  const volume = useSyncExternalStore(engine.subscribe, () => engine.state.volume);
  return (
    <label className="sl-volume" title="音量">
      <Icon name={volume === 0 ? 'mute' : 'volume'} size={18} />
      <input type="range" min={0} max={1} step={0.01} value={volume} onChange={(e) => engine.setVolume(Number(e.target.value))} style={{ ['--v' as string]: `${volume * 100}%` }} />
    </label>
  );
}
