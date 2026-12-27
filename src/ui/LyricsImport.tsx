import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { LYRICS_BYTES, asLrc, decodeLyrics, parseLyrics, splitParagraph } from '../lyricsText';
import type { LyricLine, SongDetail } from './api';
import { getEngine } from './engine';
import { Icon } from './icons';
import { lyricsImportStyle } from './lyricsImportStyle';

const OPEN = 'singinglab:lyrics-import';
export function openLyricsImport() {
  window.dispatchEvent(new Event(OPEN));
}

export function LyricsImport({ song }: { song: SongDetail }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN, show);
    return () => window.removeEventListener(OPEN, show);
  }, []);
  return <>
    <style>{lyricsImportStyle}</style>
    {open && <ImportDialog song={song} close={() => setOpen(false)} />}
  </>;
}

type Sources = {
  imported: { text: string; shiftSec: number } | null;
  original: LyricLine[];
  sidecar?: string;
};
type Draft = { text: string; offset: string };
// 避免自动切歌、关闭面板导致刚粘贴的歌词丢失。草稿只在本次会话的内存中保留。
const drafts = new Map<string, Draft>();

async function request<T>(id: string, query = '', body?: object): Promise<T> {
  const res = await fetch('/api/dsh-singinglab/lyrics?id=' + encodeURIComponent(id) + query, body ? {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  } : { cache: 'no-store' });
  const result = await res.json();
  if (!result.ok) throw new Error(result.error || '歌词读取失败');
  return result;
}

async function readLyrics(file: File) {
  if (file.size > LYRICS_BYTES) throw new Error('请选择 256 KB 以内的歌词文件');
  if (!/\.(lrc|srt|vtt|txt|bcc|json)$/i.test(file.name)) throw new Error('请选择 LRC、SRT、VTT、TXT 或 B 站字幕文件');
  const text = decodeLyrics(new Uint8Array(await file.arrayBuffer()));
  if (/\.(bcc|json)$/i.test(file.name) && !text.trimStart().startsWith('{')) throw new Error('请选择包含字幕的 B 站 BCC 文件');
  return text;
}

function time(seconds: number) {
  const t = Math.round(seconds * 100);
  return String(Math.floor(t / 6000)).padStart(2, '0') + ':' + ((t % 6000) / 100).toFixed(2).padStart(5, '0');
}

function Preview({ lines, format }: ReturnType<typeof parseLyrics>) {
  const engine = getEngine();
  const playing = useSyncExternalStore(engine.subscribe, () => engine.state.playing);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = list.current!;
    let last = -1;
    const update = () => {
      const t = engine.time;
      const active = lines.findIndex(l => l.start <= t && t < l.end);
      if (active === last) return;
      el.children[last]?.classList.remove('is-active');
      el.children[active]?.classList.add('is-active');
      last = active;
    };
    update();
    engine.audio.addEventListener('timeupdate', update);
    return () => {
      engine.audio.removeEventListener('timeupdate', update);
      el.children[last]?.classList.remove('is-active');
    };
  }, [engine, lines]);
  return <>
    <div className="sl-lyric-row sl-lyric-audition">
      <strong>预览 · {lines.length} 句</strong>
      <span>{format === 'TXT' ? '按歌曲时长估算' : '点击歌词试听'}</span>
      <button onClick={() => engine.toggle()}>
        <Icon name={playing ? 'pause' : 'play'} size={16} />{playing ? '暂停' : '播放'}
      </button>
    </div>
    <div className="sl-lyric-preview" ref={list}>
      {lines.map(line => <button key={line.start} title="从这句开始试听" onClick={() => {
        engine.seek(line.start);
        if (!engine.state.playing) engine.toggle();
      }}><time>{time(line.start)}</time>{line.text}</button>)}
    </div>
  </>;
}

function ImportDialog({ song, close }: { song: SongDetail; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState<Draft>({ text: '', offset: '0' });
  const { text, offset } = draft;
  const [undo, setUndo] = useState<Draft | null>(null);
  const [sources, setSources] = useState<Sources>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState(false);
  const [dragging, setDragging] = useState(false);
  const saved = sources?.imported;
  const original = sources?.original ?? [];
  const sidecar = sources?.sidecar;
  const locked = busy || !sources || removing;
  const dirty = !!sources && (text !== (saved?.text ?? '') || Number(offset) !== (saved?.shiftSec ?? 0));

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    let cancelled = false;
    request<Sources>(song.id, '&sources=1').then(data => {
      if (cancelled) return;
      setSources(data);
      setDraft(drafts.get(song.id) ?? { text: data.imported?.text ?? '', offset: String(data.imported?.shiftSec ?? 0) });
    }).catch(() => { if (!cancelled) setError('暂时读不到这首歌的歌词，请关闭后重试'); })
      .finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; node.close(); };
  }, [song.id]);

  const parsed = useMemo(() => {
    if (!text.trim()) return null;
    try { return parseLyrics(text, song.durationSec, Number(offset)); }
    catch (e) { return (e as Error).message; }
  }, [text, offset, song.durationSec]);
  const preview = typeof parsed === 'string' ? null : parsed;
  const split = useMemo(() => splitParagraph(text), [text]);
  const canSplit = split !== text.trim() && (!preview ? !/-->|\[\d+:|^\s*\{/.test(text) : preview.format === 'TXT');
  const match = preview?.format === 'TXT' && !Number(offset) && original.length === preview.lines.length;

  function change(next: Draft) {
    setDraft(next);
    setError('');
    drafts.delete(song.id);
    if (next.text !== (saved?.text ?? '') || Number(next.offset) !== (saved?.shiftSec ?? 0)) {
      drafts.set(song.id, next);
      if (drafts.size > 5) drafts.delete(drafts.keys().next().value!);
    }
  }
  function replace(next: string, shift = '0') {
    setUndo(draft);
    change({ text: next, offset: shift });
  }
  async function load(read: () => Promise<string>) {
    if (locked) return;
    setBusy(true); setError('');
    try {
      const value = await read();
      if (!value.trim()) throw new Error('没有读到歌词，请换个文件或粘贴文字');
      if (new TextEncoder().encode(value).length > LYRICS_BYTES) throw new Error('歌词不能超过 256 KB');
      replace(value);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  function accept(files: FileList) {
    if (files.length > 1) setError('每次只能导入一个歌词文件');
    else if (files.length) {
      const file = files[0];
      void load(() => readLyrics(file));
    }
  }
  async function paste() {
    try { return await navigator.clipboard.readText(); }
    catch {
      window.requestAnimationFrame(() => editor.current?.select());
      throw new Error('这里无法读取剪贴板，请在输入框里直接粘贴');
    }
  }
  async function save(clear: boolean) {
    setBusy(true); setError('');
    try {
      await request(song.id, '', clear ? { clear: true } : { text, shiftSec: Number(offset) });
      drafts.delete(song.id);
      const engine = getEngine();
      try {
        await engine.refreshLyrics(song.id);
        engine.notify(clear ? '已移除导入的歌词' : '歌词已保存');
      } catch { engine.notify('已写入歌库，重新播放这首歌即可刷新歌词'); }
      close();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  function adjust(delta: number) {
    change({ text, offset: String(Math.round((Number(offset) + delta) * 1000) / 1000) });
  }
  return <dialog className={'sl-lyric-dialog sl-modal-card' + (dragging ? ' is-dragging' : '')}
    ref={dialog} aria-label={saved ? '编辑歌词' : '导入歌词'}
    onCancel={e => { e.preventDefault(); if (!busy) close(); }} onKeyDown={e => e.stopPropagation()}
    onDragOver={e => { e.preventDefault(); if (!locked) setDragging(true); }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }}
    onDrop={e => {
      e.preventDefault(); setDragging(false);
      if (locked) return;
      if (e.dataTransfer.files.length) accept(e.dataTransfer.files);
      else {
        const data = e.dataTransfer.getData('text/plain');
        if (data) replace(data);
      }
    }}
    onPaste={e => {
      if (locked || e.target instanceof HTMLInputElement) return;
      if (e.clipboardData.files.length) { e.preventDefault(); accept(e.clipboardData.files); }
      else if (e.target !== editor.current) {
        const data = e.clipboardData.getData('text/plain');
        if (data) { e.preventDefault(); replace(data); }
      }
    }}>
    <div className="sl-lyric-row sl-lyric-head">
      <div className="sl-lyric-title">
        <div className="sl-modal-title">{saved ? '编辑歌词' : '导入歌词'}</div>
        <div className="sl-lyric-song" title={song.title}>{song.title}</div>
      </div>
      <button className="sl-ctl" aria-label="关闭" disabled={busy} onClick={close}>
        <Icon name="close" size={18} />
      </button>
    </div>
    <div className="sl-lyric-body">
      {sidecar && <button className="sl-lyric-found" disabled={locked}
        onClick={() => void load(() => request<{ text: string }>(song.id, '&sidecar=' + encodeURIComponent(sidecar)).then(r => r.text))}>
        <span title={sidecar}>{sidecar}</span><strong>导入同名歌词</strong>
      </button>}
      <input hidden type="file" ref={picker} accept=".lrc,.srt,.vtt,.txt,.bcc,.json" onChange={e => {
        if (e.target.files) accept(e.target.files);
        e.target.value = '';
      }}/>
      <div className="sl-lyric-options">
        <button disabled={locked} onClick={() => picker.current?.click()}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9V5h6l3 3h9v11H3V9h18"/></svg>选择文件
        </button>
        <button disabled={locked} onClick={() => void load(paste)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5H5v16h14V5h-3M8 3h8v4H8zM9 12h6M9 16h4"/></svg>粘贴歌词
        </button>
        {!!original.length && <button disabled={locked} onClick={() => replace(asLrc(original))}>
          <Icon name="lyrics" size={18}/>用原歌词
        </button>}
      </div>
      <textarea ref={editor} aria-label="歌词内容" value={text} spellCheck={false} disabled={locked} rows={4}
        placeholder={'把歌词文件拖到这里，或直接粘贴整段文字。\n支持 LRC、TXT、SRT、VTT 和 B 站字幕。'}
        onChange={e => change({ ...draft, text: e.target.value })}/>
      {(canSplit || match || undo) && <div className="sl-lyric-row sl-lyric-tools">
        {canSplit && <button disabled={locked} onClick={() => replace(split, offset)}>按标点分行</button>}
        {match && <button disabled={locked} onClick={() => replace(asLrc(original, preview.lines.map(l => l.text)))}>套用原时间</button>}
        {undo && <button disabled={locked} onClick={() => { change(undo); setUndo(null); }}>撤销替换</button>}
      </div>}
      {preview && <Preview {...preview}/>}
      {!!text.trim() && <div className="sl-lyric-row sl-lyric-sync">
        <strong>整体校时</strong>
        <button disabled={locked || Number(offset) < -599.8} onClick={() => adjust(-.2)}>提前 0.2 秒</button>
        <label><input aria-label="整体校时（秒）" type="number" min="-600" max="600" step="0.1" value={offset} disabled={locked}
          onChange={e => change({ text, offset: e.target.value })}/> 秒</label>
        <button disabled={locked || Number(offset) > 599.8} onClick={() => adjust(.2)}>延后 0.2 秒</button>
        <button disabled={locked || !Number(offset)} onClick={() => change({ text, offset: '0' })}>归零</button>
      </div>}
    </div>
    <div>
      {(error || typeof parsed === 'string') && <div role="alert">{error || (typeof parsed === 'string' && parsed)}</div>}
      {removing && <p>确认移除导入内容并恢复原歌词？</p>}
      <div className="sl-modal-actions">
        {saved && !removing && <button className="sl-lyric-remove" disabled={busy} onClick={() => setRemoving(true)}>移除导入</button>}
        {!saved && <span className="sl-lyric-note">{dirty ? '关闭后暂存草稿' : '保存时会保留原歌词'}</span>}
        <button className="sl-btn" disabled={busy} onClick={() => {
          if (removing) setRemoving(false);
          else { drafts.delete(song.id); close(); }
        }}>{dirty && !removing ? '放弃草稿' : '取消'}</button>
        {removing
          ? <button className="sl-btn sl-btn-primary" disabled={busy} onClick={() => void save(true)}>确认移除</button>
          : <button className="sl-btn sl-btn-primary" disabled={busy || !preview || !dirty}
              onClick={() => void save(false)}>保存歌词</button>}
      </div>
    </div>
  </dialog>;
}
