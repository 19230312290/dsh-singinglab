import React, { useEffect, useMemo, useRef, useState } from 'react';
import { LYRICS_BYTES, parseLyrics } from '../lyricsText';
import type { SongDetail } from './api';
import { getEngine } from './engine';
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

async function request(id: string, body?: object) {
  const res = await fetch('/api/dsh-singinglab/lyrics?id=' + encodeURIComponent(id), body ? {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  } : { cache: 'no-store' });
  const result = await res.json();
  if (!result.ok) throw new Error(result.error || '歌词读取失败');
  return result.imported as { text: string; shiftSec: number } | null;
}

async function readLyrics(file: File) {
  if (file.size > LYRICS_BYTES) throw new Error('请选择 256 KB 以内的歌词文件');
  if (!/\.(lrc|srt|txt)$/i.test(file.name)) throw new Error('请选择 LRC、SRT 或 TXT 文件');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw new Error('无法识别文件编码，请另存为 UTF-8 或直接粘贴歌词'); }
}

function time(seconds: number) {
  const t = Math.round(seconds * 100);
  return String(Math.floor(t / 6000)).padStart(2, '0') + ':' + ((t % 6000) / 100).toFixed(2).padStart(5, '0');
}

function ImportDialog({ song, close }: { song: SongDetail; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [offset, setOffset] = useState('0');
  const [imported, setImported] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    let cancelled = false;
    request(song.id).then(saved => {
      if (!cancelled && saved) {
        setText(saved.text);
        setOffset(String(saved.shiftSec));
        setImported(true);
      }
    }).catch(e => { if (!cancelled) setError(e.message); })
      .finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; node.close(); };
  }, [song.id]);

  const preview = useMemo(() => {
    if (!text.trim()) return null;
    try { return parseLyrics(text, song.durationSec, Number(offset)); }
    catch (e) { return (e as Error).message; }
  }, [text, offset, song.durationSec]);

  async function select(file: File) {
    setBusy(true); setError(''); setRemoving(false);
    try { setText(await readLyrics(file)); setOffset('0'); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  async function save(clear: boolean) {
    setBusy(true); setError('');
    try {
      await request(song.id, clear ? { clear: true } : { text, shiftSec: Number(offset) });
      const engine = getEngine();
      await engine.refreshLyrics(song.id);
      engine.notify(clear ? '已移除导入的歌词' : '歌词已保存，点击歌词可跳到对应位置');
      close();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  return <dialog className="sl-lyric-dialog sl-modal-card" ref={dialog} aria-label="导入歌词"
    onCancel={e => { e.preventDefault(); close(); }} onKeyDown={e => e.stopPropagation()}>
    <div className="sl-lyric-row">
      <div className="sl-modal-title">{imported ? '编辑歌词' : '导入歌词'}</div>
      <button type="button" className="sl-ctl" aria-label="关闭" onClick={close}>✕</button>
    </div>
    <div className="sl-lyric-song" title={song.title}>{song.title}</div>
    <div className="sl-lyric-row">
      <input hidden type="file" ref={picker} accept=".lrc,.srt,.txt" onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void select(file);
      }}/>
      <button type="button" className="sl-btn" disabled={busy} onClick={() => picker.current?.click()}>选择文件</button>
      <span className="sl-modal-sub">LRC、SRT 或 TXT，最大 256 KB</span>
    </div>
    <textarea aria-label="歌词内容" value={text} spellCheck={false} disabled={busy} rows={6}
      placeholder={'也可以在这里粘贴歌词，每行一句。\n[00:05.00]第一句歌词\n[00:12.50]第二句歌词'}
      onChange={e => { setText(e.target.value); setError(''); setRemoving(false); }}/>
    <label className="sl-lyric-row">整体校时
      <input type="number" min="-600" max="600" step="0.1" value={offset} disabled={busy}
        onChange={e => { setOffset(e.target.value); setError(''); setRemoving(false); }}/> 秒
      <span className="sl-modal-sub">负数提前，正数延后</span>
    </label>
    {preview && typeof preview !== 'string' && <>
      <div className="sl-modal-sub">{preview.format} · {preview.lines.length} 句
        {preview.format === 'TXT' ? ' · 无时间轴，按歌曲时长均分，时间为估算' : ' · 时间轴预览'}</div>
      <div className="sl-lyric-preview">
        {preview.lines.map(line => <div key={line.start}><time>{time(line.start)}</time>{line.text}</div>)}
      </div>
    </>}
    {!preview && <div className="sl-modal-sub">带时间轴的歌词会跟随播放进度，纯文本按时长均分。原歌词会保留。</div>}
    {(error || typeof preview === 'string') && <div role="alert">{error || (typeof preview === 'string' && preview)}</div>}
    {removing && <div className="sl-modal-sub">将删除导入内容，恢复歌曲原来的歌词状态。</div>}
    <div className="sl-modal-actions">
      {imported && !removing && <button className="sl-lyric-remove" disabled={busy} onClick={() => setRemoving(true)}>移除导入</button>}
      <button className="sl-btn" onClick={() => removing ? setRemoving(false) : close()}>取消</button>
      {removing
        ? <button className="sl-btn sl-btn-primary" disabled={busy} onClick={() => void save(true)}>确认移除</button>
        : <button className="sl-btn sl-btn-primary" disabled={busy || !preview || typeof preview === 'string'}
            onClick={() => void save(false)}>保存歌词</button>}
    </div>
  </dialog>;
}
