import React, { useEffect, useRef, useState } from 'react';
import { LOCAL_CHUNK, type LocalInfo, type LocalTrack } from '../localSource';
import { api, type Hit } from './api';
import { getEngine } from './engine';
import { Icon } from './icons';

const languages: Record<string, string> = { chi: '中文', zho: '中文', jpn: '日语', eng: '英语', kor: '韩语' };
function description(track: LocalTrack) {
  const language = languages[track.language] || (track.language && track.language !== 'und' ? track.language : '未标注语言');
  const channels = track.channels === 'mono' ? '单声道' : track.channels === 'stereo' ? '立体声' : track.channels || '未知声道';
  return '音轨 ' + track.page + ' · ' + language + ' · ' + channels;
}

export function LocalImport({ onClose, onSelect }: { onClose: () => void; onSelect: (hit: Hit) => void }) {
  const [info, setInfo] = useState<LocalInfo>();
  const [title, setTitle] = useState('');
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const player = useRef<HTMLAudioElement>(null);
  const current = useRef<{ token?: string; controller: AbortController }>();
  const preview = useRef('');
  const stop = () => {
    const audio = player.current;
    if (audio) { audio.pause(); audio.removeAttribute('src'); audio.load(); }
    if (preview.current) URL.revokeObjectURL(preview.current);
    preview.current = '';
    setPreviewing(false);
  };
  const clear = () => {
    stop();
    const task = current.current;
    current.current = undefined;
    task?.controller.abort();
    if (task?.token) void api.releaseLocal(task.token);
  };
  useEffect(() => clear, []);

  async function choose(file?: File) {
    if (!file || busy) return;
    clear();
    setInfo(undefined);
    setError('');
    if (!/\.mp4$/i.test(file.name)) { setError('请选择 MP4 文件。'); return; }
    const task = { controller: new AbortController(), token: '' };
    current.current = task;
    const signal = task.controller.signal;
    setBusy('正在读取文件…');
    try {
      task.token = await api.beginLocal(file);
      if (signal.aborted) { void api.releaseLocal(task.token); return; }
      for (let offset = 0; offset < file.size; offset += LOCAL_CHUNK) {
        await api.localChunk(task.token, offset, file.slice(offset, offset + LOCAL_CHUNK), signal);
        if (signal.aborted) return;
        setBusy('正在读取文件 · ' + Math.min(100, Math.floor((offset + LOCAL_CHUNK) / file.size * 100)) + '%');
      }
      setBusy('正在查找音轨…');
      const source = await api.localProbe(task.token);
      if (signal.aborted) return;
      setInfo(source);
      setTitle(file.name.slice(0, -4).slice(0, 60));
      setPage(1);
    } catch (err) {
      if (!signal.aborted) { setError((err as Error).message); clear(); }
    } finally {
      if (!signal.aborted || !current.current) setBusy('');
    }
  }

  async function useTrack(listen: boolean) {
    const task = current.current;
    if (!info || !task?.token || busy) return;
    setError('');
    stop();
    setBusy(listen ? '正在准备试听…' : '正在提取音轨…');
    try {
      if (listen) {
        const blob = await api.localPreview(task.token, page);
        if (task.controller.signal.aborted || !player.current) return;
        preview.current = URL.createObjectURL(blob);
        player.current.src = preview.current;
        setPreviewing(true);
        getEngine().pause();
        await player.current.play().catch(() => setError('请点击播放器里的播放键试听。'));
        return;
      }
      await api.localSelect(task.token, page);
      if (task.controller.signal.aborted) return;
      current.current = undefined; // LearnConfirm now owns the selected track until submit or cancel.
      onSelect({ bvid: info.bvid, page, localToken: task.token, guess: title.trim(), title: info.name,
        durationSec: info.durationSec, up: '', cover: '', views: 0 });
    } catch (err) {
      if (!task.controller.signal.aborted) setError((err as Error).message);
    } finally { if (!task.controller.signal.aborted) setBusy(''); }
  }

  const seconds = Math.round(info?.durationSec ?? 0);
  return <div className="sl-modal" onDragOver={e => e.preventDefault()} onDrop={e => e.preventDefault()}
    onKeyDown={e => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.stopPropagation(); onClose(); } }}>
    <section role="dialog" aria-labelledby="sl-mp4-title" className="sl-modal-card sl-learn-confirm">
      <h2 className="sl-modal-title" id="sl-mp4-title">用本地 MP4 学歌</h2>
      <p className="sl-studio-sub">只在本机保存所选音轨，不改变 MV 或壁纸。</p>
      <input hidden type="file" accept=".mp4,video/mp4,audio/mp4" ref={input} onChange={e => { void choose(e.currentTarget.files?.[0]); e.currentTarget.value = ''; }} />
      <button className="sl-btn" type="button" disabled={!!busy} autoFocus onClick={() => input.current?.click()}
        style={{ width: '100%', height: 'auto', minHeight: info ? 58 : 110, padding: 12, border: '1px dashed currentColor', opacity: dragging ? 0.65 : 1 }}
        onDragEnter={e => { e.preventDefault(); setDragging(true); }}
        onDragOver={e => e.preventDefault()} onDragLeave={() => setDragging(false)}
        onDrop={e => { e.preventDefault(); setDragging(false); void choose(e.dataTransfer.files[0]); }}>
        <Icon name="note" size={22} />
        <span style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{info ? info.name : '选择 MP4 文件，或拖放到这里'}
          {info && <small style={{ display: 'block', marginTop: 4 }}>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')} · {info.tracks.length} 条音轨 · 更换文件</small>}
        </span>
      </button>
      {info && <>
        <label className="sl-field"><span>歌名</span><input maxLength={60} value={title} onChange={e => setTitle(e.target.value)} /></label>
        <label className="sl-field"><span>音轨</span><select value={page} disabled={!!busy} onChange={e => { stop(); setError(''); setPage(Number(e.target.value)); }}>
          {info.tracks.map(track => <option key={track.page} value={track.page}>{description(track)}</option>)}
        </select></label>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12 }}>
          {!previewing && <button className="sl-btn" disabled={!!busy} onClick={() => void useTrack(true)}>
            <Icon name="play" size={14} />{seconds > 15 ? '试听前 15 秒' : '试听这条音轨'}
          </button>}
          <audio hidden={!previewing} controls ref={player} preload="none" style={{ flex: 1, minWidth: 0, height: 36 }} />
        </div>
      </>}
      {busy && <p className="sl-studio-sub" role="status">{busy}</p>}
      {error && <div role="alert" className="sl-save-error">{error}</div>}
      <div className="sl-modal-actions">
        <button className="sl-btn" onClick={onClose}>取消</button>
        <button className="sl-btn sl-btn-primary" disabled={!!busy || !info || !title.trim()} onClick={() => void useTrack(false)}>提取音轨，选择角色</button>
      </div>
    </section>
  </div>;
}
