import React, { useEffect, useRef, useState } from 'react';
import { getEngine } from './engine';
import type { SongDetail } from './api';
import type { SceneSpec } from './scene';
import { SceneView } from './SceneView';
import { Lyrics } from './Lyrics';
import { Icon } from './icons';
import { biliSource, localMedia, mediaStore, playerUrl, type SceneMedia } from './media';

function LocalMV({ src, media, fail }: { src: string; media: SceneMedia; fail: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = video.current!;
    const audio = getEngine().audio;
    v.muted = true;
    const sync = (e: Event) => {
      if (!v.readyState || !Number.isFinite(v.duration)) return;
      const target = audio.currentTime + media.offset;
      const play = !audio.paused && !audio.seeking && target >= 0 && target < v.duration;
      const t = Math.min(Math.max(0, v.duration - .04), Math.max(0, target));
      // 跳转立即对齐，正常播放只在明显偏离时重定位，避免每帧解码。
      if (Math.abs(t - v.currentTime) > (e.type === 'timeupdate' && play ? .22 : .035)) v.currentTime = t;
      if (!play || e.type === 'waiting') v.pause();
      else if (v.paused) void v.play().catch(err => {
        if (err.name !== 'AbortError') getEngine().notify('视频播放失败，请尝试 H.264 MP4 或 WebM');
      });
    };
    const events = ['playing', 'pause', 'seeking', 'seeked', 'waiting', 'timeupdate', 'ended'];
    events.forEach(name => audio.addEventListener(name, sync));
    v.addEventListener('loadedmetadata', sync);
    sync(new Event('start'));
    return () => {
      v.pause();
      events.forEach(name => audio.removeEventListener(name, sync));
      v.removeEventListener('loadedmetadata', sync);
    };
  }, [src, media.offset]);
  return <video ref={video} muted playsInline preload="auto" src={src} style={{ objectFit: media.fit }} onError={fail} />;
}

function BiliPlayer({ media }: { media: SceneMedia }) {
  const audio = getEngine().audio;
  const makeUrl = () => playerUrl(media.name, audio.currentTime + media.offset, !audio.paused);
  const [url, setUrl] = useState(makeUrl);
  useEffect(() => {
    let timer = 0;
    // 跨域播放器不暴露精确时钟。仅在暂停、继续、跳转后按官方参数重新定位。
    const update = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => setUrl(makeUrl()), 180);
    };
    update();
    const events = ['pause', 'playing', 'seeked'];
    events.forEach(e => audio.addEventListener(e, update));
    return () => { clearTimeout(timer); events.forEach(e => audio.removeEventListener(e, update)); };
  }, [audio, media.name, media.offset]);
  return <iframe title="B 站视频" src={url} allow="autoplay; fullscreen" referrerPolicy="strict-origin-when-cross-origin" />;
}

interface Props {
  active: boolean; spec: SceneSpec | null; song: SongDetail | null; settings: boolean; close: () => void;
}
export function Backdrop({ active, song, spec, settings, close }: Props) {
  const [media, setMedia] = useState<SceneMedia | null>(null);
  const [file, setFile] = useState<{ blob: Blob; url: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!song) return;
    let alive = true;
    mediaStore(song.id).then(data => { if (alive) setMedia(data); })
      .catch(() => { if (alive) getEngine().notify('无法读取本机画面设置'); })
      .finally(() => { if (alive) setReady(true); });
    return () => { alive = false; };
  }, [song?.id]);
  useEffect(() => {
    const blob = media?.blob;
    if (!blob || !active) { setFile(null); return; }
    const src = URL.createObjectURL(blob);
    setFile({ blob, url: src });
    return () => URL.revokeObjectURL(src);
  }, [media?.blob, active]);
  const fail = () => {
    setFailed(true);
    getEngine().notify('原画面打不开，请在「画面」里重新选择');
  };
  const url = file && file.blob === media?.blob ? file.url : '';
  const custom = active && !failed && media && (media.kind === 'bili' || url);
  return <>
    {custom && media ? <div className="sl-custom">
      {media.kind === 'bili' ? <BiliPlayer media={media} /> :
        media.kind === 'image' ? <img src={url} alt="" style={{ objectFit: media.fit }} onError={fail} /> :
        <LocalMV src={url} media={media} fail={fail} />}
      {media.lyrics && <div className="sl-glass sl-custom-text"><Lyrics song={song} variant="glass" /></div>}
    </div> : spec ? <SceneView spec={spec} song={song} /> : <div className="sl-scene sl-scene-missing" />}
    {song && ready && settings && <DisplayDialog song={song} initial={media} close={close} apply={next => {
      setFailed(false); setMedia(next); close();
    }} />}
  </>;
}

function DisplayDialog({ song, initial, close, apply }: {
  song: SongDetail; initial: SceneMedia | null; close: () => void; apply: (media: SceneMedia | null) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [local, setLocal] = useState(initial?.kind === 'bili' ? null : initial);
  const [bili, setBili] = useState(initial?.kind === 'bili' ? initial : null);
  const [mode, setMode] = useState<'scene' | 'local' | 'bili'>(!initial ? 'scene' : initial.kind === 'bili' ? 'bili' : 'local');
  const [ref, setRef] = useState(initial?.kind === 'bili' ? initial.name : song.source || song.bvid || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const select = async (file: File) => {
    setBusy(true); setError('');
    try { setLocal(await localMedia(file)); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const setDraft = (m: SceneMedia) => m.kind === 'bili' ? setBili(m) : setLocal(m);
  const remote = biliSource(ref);
  const next: SceneMedia | null = mode === 'scene' ? null : mode === 'local' ? local : remote ? {
    kind: 'bili', name: remote.id + '?p=' + remote.page, fit: 'contain',
    lyrics: bili?.lyrics ?? false, offset: bili?.offset ?? 0,
  } : null;
  const save = async () => {
    setBusy(true); setError('');
    try {
      await mediaStore(song.id, next);
      apply(next);
    } catch { setError('本机存储不可用或空间不足，请释放空间或选择小一些的文件。'); }
    finally { setBusy(false); }
  };
  return <dialog className="sl-display-dialog sl-modal-card" ref={dialog} aria-label="播放画面"
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <div className="sl-display-row">
      <div className="sl-modal-title">播放画面</div>
      <button className="sl-ctl" disabled={busy} onClick={close} aria-label="关闭"><Icon name="close" size={18} /></button>
    </div>
    <div className="sl-modal-sub">{song.title}</div>
    <div className="sl-seg">{(['scene', 'local', 'bili'] as const).map((tab, i) =>
      <button key={tab} disabled={busy} className={mode === tab ? 'is-on' : ''} onClick={() => { setMode(tab); setError(''); }}>
        {['内置场景', '图片 / MV', 'B 站视频'][i]}
      </button>)}</div>
    {mode === 'scene' && <div className="sl-modal-sub">跟随播放器的昼夜主题。{initial && '应用后移除这首歌的自定义画面，保留原文件。'}</div>}
    {mode === 'local' && <>
      <input ref={picker} type="file" hidden accept="image/*,video/*,.mp4,.webm,.mov,.m4v"
        onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void select(file); }} />
      <button className="sl-pick-media" disabled={busy} onClick={() => picker.current?.click()}>
        <Icon name="scene" size={23} />{local?.name || '选择本地图片或 MV'}</button>
      <div className="sl-modal-sub">在本机保存一份副本。MV 静音，跟随歌曲播放和跳转。</div>
      {local && <div className="sl-display-row">画面大小
        <select value={local.fit} onChange={e => setDraft({ ...local, fit: e.target.value as SceneMedia['fit'] })}>
          <option value="contain">完整显示</option><option value="cover">铺满画面</option>
        </select>
      </div>}
    </>}
    {mode === 'bili' && <>
      <input type="text" aria-label="B 站链接" value={ref} placeholder="粘贴 BV 号或含 BV 号的视频链接" onChange={e => setRef(e.target.value)} />
      <div className="sl-modal-sub">{remote ? remote.id + ' · 第 ' + remote.page + ' P' : '请填写有效的 BV 号或完整链接'}</div>
      <div className="sl-modal-sub">使用 B 站官方播放器，默认静音。跳转时重新加载，可能有延迟。部分视频限制外嵌，精确同步可选本地 MV。</div>
    </>}
    {next && next.kind !== 'image' && <label className="sl-display-row">视频起点（秒）
      <input type="number" aria-label="视频起点" min={next.kind === 'bili' ? 0 : -600} max={3600} step={0.1} key={mode + next.name}
        defaultValue={next.offset} onBlur={e => { e.target.value = String(next.offset); }}
        onChange={e => setDraft({ ...next, offset: Math.max(next.kind === 'bili' ? 0 : -600, Math.min(3600, Number(e.target.value) || 0)) })} />
    </label>}
    {next && <label className="sl-display-row">在画面上显示歌词
      <input type="checkbox" checked={next.lyrics} onChange={e => setDraft({ ...next, lyrics: e.target.checked })} /></label>}
    {error && <div role="alert">{error}</div>}
    <div className="sl-modal-actions">
      <button className="sl-btn" disabled={busy} onClick={close}>取消</button>
      <button className="sl-btn sl-btn-primary" disabled={busy || (mode !== 'scene' && !next) || !!error}
        onClick={() => void save()}>{busy ? '正在处理…' : '应用到这首歌'}</button>
    </div>
  </dialog>;
}
