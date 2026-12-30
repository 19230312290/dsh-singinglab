import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isLocalSource } from '../localSource';
import { maskClick } from './maskClick';
import { sourceKey } from '../songGroups';
import { api, type Hit } from './api';
import { getEngine } from './engine';

function duration(sec: number) {
  return Math.floor(sec / 60) + ':' + String(Math.floor(sec % 60)).padStart(2, '0');
}

export function LearnConfirm({ hit: initial, onClose }: { hit: Hit; onClose: () => void }) {
  const [hit, setHit] = useState(initial);
  const engine = getEngine();
  const state = useSyncExternalStore(engine.subscribe, engine.getState);
  const local = isLocalSource(hit.bvid);
  const origin = hit.bvid + '-p' + hit.page;
  const key = (local ? 'local:' : '') + origin;
  const versions = state.songs.filter(x => sourceKey(x) === key);
  const base = versions.find(x => x.id === origin) ?? versions[0];
  const [title, setTitle] = useState(hit.localToken ? hit.guess : base?.title || hit.guess);
  const [artist, setArtist] = useState(base?.artist || '');
  const [studio, setStudio] = useState<Awaited<ReturnType<typeof api.setup>>>();
  const [voice, setVoice] = useState('');
  const [sourceMode, setSource] = useState<'auto' | 'mix' | 'acapella'>('auto');
  const [{ clicked, ...pointer }] = useState(maskClick);
  const submitting = useRef(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    first.current?.focus({ preventScroll: true });
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState('');
  const managed = studio?.mode === 'recipe';
  const matches = versions.filter(x => managed ? voice && x.voiceId === voice : !x.voiceId && x.id === origin);
  const existing = matches[0];
  const pending = state.jobs.some(j => j.bvid === hit.bvid && j.page === hit.page &&
    (j.state === 'running' || j.state === 'queued') && (j.take?.voice ?? '') === voice);
  const canReplace = matches.length === 1 && !existing.id.startsWith('copy-') && !!studio?.supportsVersions;
  const ready = studio?.supportsVersions && (!managed || !!voice) && (!existing || (canReplace && confirmed === existing.id));
  useEffect(() => {
    let live = true;
    api.setup().then(s => {
      if (!live) return;
      setStudio(s);
      if (s.mode !== 'recipe') return;
      const learned = new Set(engine.state.songs.filter(x => sourceKey(x) === key).map(x => x.voiceId));
      for (const job of engine.state.jobs) {
        if (job.bvid === hit.bvid && job.page === hit.page && (job.state === 'queued' || job.state === 'running')) learned.add(job.take?.voice);
      }
      const favorite = s.voices.find(v => v.id === s.voice);
      const next = favorite && !learned.has(favorite.id) ? favorite : s.voices.find(v => !learned.has(v.id));
      setVoice((next ?? favorite ?? s.voices[0])?.id ?? '');
    }).catch(() => live && setError('读不到角色设置，请关闭后重试。'));
    return () => { live = false; };
  }, [engine, hit, key, state.studioRevision]);

  // StrictMode remounts its effects immediately. Release only after the dialog has actually closed.
  const owner = useRef<string>();
  useEffect(() => {
    const token = owner.current = hit.localToken;
    if (!token) return;
    return () => {
      owner.current = undefined;
      queueMicrotask(() => { if (owner.current !== token) void api.releaseLocal(token); });
    };
  }, [hit.localToken]);

  const changePart = (page: number) => {
    const part = hit.parts?.find(p => p.page === page);
    if (!part || busy) return;
    const stored = state.songs.find(s => sourceKey(s) === hit.bvid + '-p' + page);
    const guess = part.title || hit.title;
    setHit({ ...hit, page, durationSec: part.durationSec, guess });
    setTitle(stored?.title || guess);
    setArtist(stored?.artist || '');
    setConfirmed('');
    setError('');
    setStudio(undefined);
  };
  const start = async () => {
    if (!ready || submitting.current || pending || !title.trim()) return;
    submitting.current = true;
    setBusy(true);
    try {
      const ok = await engine.learn({
        bvid: hit.bvid, page: hit.page, title: title.trim(), artist: artist.trim(), voiceId: voice || undefined, sourceMode,
        ...(local ? { localToken: hit.localToken, sourceTitle: hit.title } : {}),
        ...(existing ? { relearn: true, targetId: existing.id } : {}),
      });
      if (ok) onClose();
      else setError(engine.state.toast?.text ?? '暂时无法开始学歌');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="sl-modal" {...pointer} onClick={e => { if (clicked(e) && !submitting.current) onClose(); }}>
      <div className="sl-modal-card sl-learn-confirm" role="dialog" aria-label="翻唱设置" aria-busy={busy}>
        <div className="sl-take-head">
          {!local && <img src={base ? api.coverUrl(base.id) : api.imgUrl(hit.cover)} alt="" />}
          <div><div className="sl-modal-title">{base ? '新学角色' : '谁来唱这首？'}</div>
          <div className="sl-modal-sub" title={hit.title}>{local ? '本地 MP4 · 音轨 ' + hit.page : hit.up + ' · P' + hit.page} · {duration(hit.durationSec)} · {hit.title}</div></div>
        </div>
        {local && <div className="sl-studio-sub">{base ? '将复用已保存的音轨。' : ''}本地学歌不联网找词，可在播放页导入歌词。</div>}
        {hit.parts && hit.parts.length > 1 && <label className="sl-field"><span>分 P</span>
          <select aria-label="选择分 P" value={hit.page} disabled={busy} onChange={e => changePart(Number(e.target.value))}>
            {hit.parts.map(p => <option key={p.page} value={p.page}>P{p.page} · {p.title} · {duration(p.durationSec)}</option>)}
          </select>
        </label>}
        <label className="sl-field"><span>歌名</span><input ref={first} value={title} onChange={e => setTitle(e.target.value)} placeholder={local ? '请输入歌名' : '对歌词要用，写准一点'} /></label>
        <label className="sl-field"><span>歌手</span><input value={artist} onChange={e => setArtist(e.target.value)} placeholder="可以不填" /></label>
        {managed && <label className="sl-field"><span>角色</span>
          <select aria-label="演唱角色" value={voice} onChange={e => { setVoice(e.target.value); setConfirmed(''); setError(''); }}>
            {!voice && <option value="">请先添加角色</option>}
            {studio.voices.map(v => <option key={v.id} value={v.id}>{v.name}
              {studio.voices.some(x => x.name === v.name && x.id !== v.id) ? ' · ' + v.id : ''}
              {v.id === studio.voice ? '（默认）' : ''}{versions.some(x => x.voiceId === v.id) ? ' · 已学' : ''}</option>)}
          </select>
        </label>}
        <div className="sl-seg sl-source-options">{([['auto', '自动判断'], ['mix', '有伴奏'], ['acapella', '纯清唱']] as const).map(([value, text]) =>
          <button key={value} aria-pressed={sourceMode === value} className={sourceMode === value ? 'is-on' : ''} onClick={() => setSource(value)}>{text}</button>)}</div>
        <div className="sl-studio-sub">{sourceMode === 'acapella' ? '直接给人声换音色，跳过分离。仅适合没有伴奏的录音。'
          : (sourceMode === 'auto' ? '检测到清唱会跳过和声分离。' : '提取主唱，保留伴奏。') +
            (managed ? (!studio.recipe.use.karaoke ? '当前配方不拆和声。' : studio.preciseSeparation ? '精细分离已开启。' : '精细分离已关闭。') : '')}</div>
        {studio && base && <div className={existing ? 'sl-save-error' : 'sl-version-note'} role="status">
          {pending ? '这个角色正在学，换个角色可以继续排队。' : existing ? <>
            {managed ? '这个角色已经学过，换个角色可以新学。' : '手动配置下已有这首歌，换角色请使用配方模式。'}
            {canReplace ? <label><input type="checkbox" checked={confirmed === existing.id}
              onChange={e => setConfirmed(e.target.checked ? existing.id : '')} />我确认重学本版，替换它的成品和修音记录</label>
              : <div>无法唯一确认可替换的版本，已保护原版。</div>}
          </> : <>会新增一个独立版本，保留已有的 {versions.length} 版和各自的修音记录。</>}
        </div>}
        {studio && !studio.supportsVersions && <div className="sl-save-error">学歌服务尚未更新，请先重启 DSH NEXT。原版已保留。</div>}
        {error && <div role="alert" className="sl-save-error">{error}</div>}
        <div className="sl-modal-actions">
          <button className="sl-btn" disabled={busy} onClick={onClose}>取消</button>
          {managed && !voice ? <button className="sl-btn sl-btn-primary" onClick={() => engine.openStudio()}>添加角色</button> :
            <button className="sl-btn sl-btn-primary" disabled={!title.trim() || !ready || pending || busy} onClick={() => void start()}>
              {busy ? '正在提交…' : pending ? '正在学' : existing ? '重学此版本' : base ? '开始新学' : '开始学歌'}
            </button>}
        </div>
      </div>
    </div>
  );
}
