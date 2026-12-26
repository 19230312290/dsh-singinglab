import React, { useEffect, useMemo, useRef } from 'react';
import { FPS, midiOf } from '../pitch';
import type { EditOp } from './api';
import { Icon } from './icons';
import type { Phrase } from './phrases';

export const phraseTime = (frame: number) => {
  const deci = Math.round(frame * 10 / FPS);
  return Math.floor(deci / 600) + ':' + String(Math.floor(deci / 10) % 60).padStart(2, '0') + '.' + deci % 10;
};

/** 只展示这一句的走向。上下两条线共用刻度，停顿处断开。 */
function Melody({ line, before, after, time, playing }: {
  line: Phrase; before: Float32Array; after: Float32Array; time: () => number; playing: boolean;
}) {
  const cursor = useRef<HTMLSpanElement>(null);
  const paths = useMemo(() => {
    const { a, b } = line;
    const values = [before, after].map(f => Array.from(f.subarray(a, b), hz => hz > 0 ? midiOf(hz) : null));
    const sung = values.flat().filter((v): v is number => v !== null);
    const low = Math.min(...sung), high = Math.max(...sung);
    const scale = 60 / Math.max(8, high - low);
    return values.map(arr => arr.map((v, i) => v === null ? '' :
      (arr[i - 1] == null ? 'M' : 'L') + (i * 600 / (b - a)).toFixed(1) + ',' +
      (42 - (v - (low + high) / 2) * scale).toFixed(1)).join(''));
  }, [line, before, after]);
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const update = () => {
      if (cursor.current) cursor.current.style.left = Math.min(100, Math.max(0, (time() * FPS - line.a) / (line.b - line.a) * 100)) + '%';
      raf = requestAnimationFrame(update);
    };
    update();
    return () => cancelAnimationFrame(raf);
  }, [line, time, playing]);
  return <div className="sl-easy-melody" aria-hidden>
    <svg width="100%" height="100%" viewBox="0 0 600 84" preserveAspectRatio="none" fill="none" strokeLinecap="round">
      {paths[0] !== paths[1] && <path d={paths[0]} vectorEffect="non-scaling-stroke" stroke="#a2afc4" strokeWidth="1.5" strokeDasharray="3 5" />}
      <path d={paths[1]} vectorEffect="non-scaling-stroke" stroke="#77c7ff" strokeWidth="2.2" />
    </svg>
    {playing && <span ref={cursor} />}
  </div>;
}

interface Props {
  phrases: Phrase[]; index: number; select: (index: number) => void;
  before: Float32Array; after: Float32Array;
  apply: (op: EditOp) => void; undo: () => void; redo: () => void;
  canUndo: boolean; canRedo: boolean; busy: string | null;
  playing: boolean; listen: (mode: 'mix' | 'her') => void; mode: string; time: () => number;
  unavailable: boolean; message: string | null; dirty: boolean;
}

export function EasyEditor(p: Props) {
  const { phrases, index, select, before, after, playing, busy, unavailable, listen } = p;
  const line = phrases[index];
  const list = useRef<HTMLDivElement>(null);
  const changed = useMemo(() => phrases.map(({ a, b }) => {
    for (let i = a; i < b; i++) if (before[i] !== after[i]) return true;
    return false;
  }), [before, after, phrases]);
  useEffect(() => {
    const pane = list.current, row = pane?.children[index] as HTMLElement | undefined;
    if (!pane || !row) return;
    const y = row.offsetTop - pane.scrollTop;
    if (y < 0 || y + row.clientHeight > pane.clientHeight) pane.scrollTop = row.offsetTop - pane.clientHeight / 2 + row.clientHeight / 2;
  }, [index, phrases]);
  if (!line) return <div className="sl-ed-empty"><p>没有找到能调整音高的片段。可以切到「专业修音」检查人声轨。</p></div>;
  const { a, b } = line;
  const heading = (s: Phrase, i: number) => s.text || '人声片段 ' + (i + 1);
  const shift = (semitones: number) => p.apply({ kind: 'shift', a, b, semitones });
  const changedCount = changed.filter(Boolean).length;
  const status = busy || (playing ? (p.mode === 'mix' ? '正在播放歌库里的版本' : '正在播放调整后的效果') : p.message) ||
    (unavailable ? '原模型已移动，请先选一个演唱角色。' : '先听原版，再试着调整。试听不会改动歌库。');
  return <div className="sl-easy">
    <aside aria-label="选择片段">
      <div className="sl-easy-heading"><b>选一句</b><span>{index + 1} / {phrases.length}</span></div>
      <div className="sl-easy-list" ref={list}>
        {phrases.map((s, i) =>
          <button key={s.a} aria-pressed={i === index} disabled={!!busy} onClick={() => select(i)}>
            <time>{phraseTime(s.a)}</time><span>{heading(s, i)}</span>{changed[i] && <i title="已调整" aria-label="已调整" />}
          </button>)}
      </div>
    </aside>
    <section className="sl-easy-current">
      <div className="sl-easy-heading">
        <span>{phraseTime(a)} – {phraseTime(b)}</span>
        <div>
          <button title="上一句" aria-label="上一句" disabled={!!busy || index === 0} onClick={() => select(index - 1)}><Icon name="prev" size={17} /></button>
          <button title="下一句" aria-label="下一句" disabled={!!busy || index === phrases.length - 1} onClick={() => select(index + 1)}><Icon name="next" size={17} /></button>
        </div>
      </div>
      <h2>{heading(line, index)}</h2>
      <Melody line={line} before={before} after={after} playing={playing} time={p.time} />
      <div className="sl-easy-key"><span>这句的音高</span>{changed[index] && <span>调整前</span>}</div>
      <div className="sl-easy-compare">
        {(['mix', 'her'] as const).map(mode => {
          const on = playing && p.mode === mode;
          return <button key={mode} className={mode === 'her' ? 'is-primary' : ''}
            title={mode === 'mix' ? '听歌库里已保存的这句翻唱' : '用当前角色和调整重新唱这句'}
            disabled={!!busy || (mode === 'her' && unavailable)} onClick={() => listen(mode)}>
            <Icon name={on ? 'pause' : 'play'} size={18} />{on ? '停止试听' : mode === 'mix' ? '听原版' : '听效果'}
          </button>;
        })}
      </div>
      <div className="sl-easy-status" role="status">{status}</div>
      <div className="sl-easy-heading"><b>只调这一句</b>
        <div>
          <button disabled={!!busy || !p.canUndo} onClick={p.undo}>撤销</button>
          <button disabled={!!busy || !p.canRedo} onClick={p.redo}>重做</button>
        </div>
      </div>
      <div className="sl-easy-tweaks">
        <button disabled={!!busy} aria-label="稳一点" onClick={() => p.apply({ kind: 'tune', a, b, center: .65, flatten: .2 })}>
          <b>稳一点</b><small>音准飘时试试</small></button>
        <button disabled={!!busy} aria-label="低一点" onClick={() => shift(-1)}><b>低一点</b><small>降一个半音</small></button>
        <button disabled={!!busy} aria-label="高一点" onClick={() => shift(1)}><b>高一点</b><small>升一个半音</small></button>
      </div>
      <div className="sl-easy-tip">{changedCount > 0 && <strong>已调 {changedCount} 句 · </strong>}
        {p.dirty ? '保存会替换整首翻唱。角色和音色对整首生效。' : '「听原版」播放歌库里已保存的翻唱。'}</div>
    </section>
  </div>;
}
