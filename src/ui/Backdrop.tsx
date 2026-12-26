import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getEngine } from './engine';
import { api, type SongDetail } from './api';
import type { SceneSpec } from './scene';
import { SceneView } from './SceneView';
import { Lyrics } from './Lyrics';
import { Icon } from './icons';
import { biliName, biliSource, interactionUrl, localMedia, mediaStore, playerUrl, songVideo, videoOffset, type SceneMedia } from './media';
import { backdropStyle } from './backdropStyle';

function useBlobUrl(blob?: Blob) {
  const [file, setFile] = useState<{ blob: Blob; url: string } | null>(null);
  useEffect(() => {
    if (!blob) { setFile(null); return; }
    const url = URL.createObjectURL(blob);
    setFile({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return file && file.blob === blob ? file.url : '';
}

function LocalMV({ src, media, fail }: { src: string; media: SceneMedia; fail: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = video.current!;
    const audio = getEngine().audio;
    v.muted = true;
    const sync = (e: Event) => {
      // 录屏生成的部分 WebM 没有写总时长，浏览器显示 Infinity，但仍可播放和定位。
      if (!v.readyState || !(v.duration > 0)) return;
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
  const makeUrl = () => playerUrl(media.name, audio.currentTime + media.offset, !audio.paused, media.danmaku);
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
  }, [audio, media.name, media.offset, media.danmaku]);
  return <iframe title="B 站视频" src={url} allow="autoplay" referrerPolicy="strict-origin-when-cross-origin"
    sandbox="allow-scripts allow-same-origin" tabIndex={-1} aria-hidden="true" style={{ pointerEvents: 'none' }} />;
}

/** 播放页和设置预览共用同一首歌的播放状态。避免在跨域视频内误触原站链接。 */
function VideoSwitch({ preview = false }: { preview?: boolean }) {
  const engine = getEngine();
  const playing = useSyncExternalStore(engine.subscribe, () => engine.state.playing);
  const label = playing ? '暂停歌曲' : '随歌曲播放';
  return <button type="button" className={playing ? 'sl-mv-toggle is-playing' : 'sl-mv-toggle'} aria-label={label} title={label} onClick={() => engine.toggle()}>
    {preview ? <span className="sl-visual-play"><Icon name={playing ? 'pause' : 'play'} size={15} />{label}</span> :
      <span key={String(playing)} className="sl-mv-indicator"><Icon name={playing ? 'pause' : 'play'} size={32} /></span>}
  </button>;
}

function Interaction({ url, close }: { url: string; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog className="sl-bili-dialog" aria-label="B 站互动" ref={ref}
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); close(); }}>
    <header>
      <strong>B 站互动</strong>
      <span>点赞、发弹幕需登录 B 站。页面打不开或无法登录时，可用浏览器打开。</span>
      <a href={url} target="_blank" rel="noopener noreferrer">在浏览器打开 ↗</a>
      <button onClick={close}><Icon name="close" size={16} />返回翻唱</button>
    </header>
    <iframe src={url} title="B 站原视频互动页" sandbox="allow-scripts allow-same-origin allow-forms"
      referrerPolicy="strict-origin-when-cross-origin" />
  </dialog>;
}

interface Props {
  active: boolean; spec: SceneSpec | null; song: SongDetail | null; settings: boolean; close: () => void;
}
export function Backdrop({ active, song, spec, settings, close }: Props) {
  const [media, setMedia] = useState<SceneMedia | null>(null);
  const url = useBlobUrl(active ? media?.blob : undefined);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [interaction, setInteraction] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (!active) setInteraction(''); }, [active]);
  useEffect(() => {
    if (!song) return;
    let alive = true;
    mediaStore(song.id).then(data => { if (alive) setMedia(data); })
      .catch(() => { if (alive) getEngine().notify('无法读取本机画面设置'); })
      .finally(() => { if (alive) setReady(true); });
    return () => { alive = false; };
  }, [song?.id]);
  const fail = () => {
    setFailed(true);
    getEngine().notify('原画面打不开，请在「画面」里重新选择');
  };
  const custom = active && !failed && media && (media.kind === 'bili' || url);
  const toggleDanmaku = async () => {
    if (!song || media?.kind !== 'bili' || saving) return;
    const next = { ...media, danmaku: !media.danmaku };
    setSaving(true);
    try {
      await mediaStore(song.id, next);
      setMedia(next);
    } catch { getEngine().notify('弹幕设置未保存，请重试'); }
    finally { setSaving(false); }
  };
  return <>
    {custom && media ? <div className="sl-custom">
      {media.kind === 'bili' ? (!interaction && <BiliPlayer media={media} />) :
        media.kind === 'image' ? <img src={url} alt="" style={{ objectFit: media.fit }} onError={fail} /> :
        <LocalMV src={url} media={media} fail={fail} />}
      {media.kind !== 'image' && <VideoSwitch />}
      {media.lyrics && <div className="sl-glass sl-custom-text"><Lyrics song={song} variant="glass" /></div>}
      {media.kind === 'bili' && <div className="sl-mv-tools">
        <button disabled={saving || settings} aria-pressed={!!media.danmaku} onClick={() => void toggleDanmaku()}>
          {media.danmaku ? '隐藏弹幕' : '显示弹幕'}
        </button>
        <button title="在这里打开 B 站原视频，点赞或发送弹幕" onClick={() => {
          const engine = getEngine();
          const url = interactionUrl(media.name, engine.time + media.offset);
          if (!url) return;
          engine.audio.pause();
          setInteraction(url);
        }}>B 站互动</button>
      </div>}
      {interaction && <Interaction url={interaction} close={() => setInteraction('')} />}
    </div> : spec ? <SceneView spec={spec} song={song} /> : <div className="sl-scene sl-scene-missing" />}
    {song && ready && settings && !saving && <DisplayDialog song={song} spec={spec} initial={media} close={close} apply={next => {
      setFailed(false); setMedia(next); close();
    }} />}
  </>;
}

function VideoTiming({ media, update }: { media: SceneMedia; update: (m: SceneMedia) => void }) {
  const online = media.kind === 'bili';
  const input = useRef<HTMLInputElement>(null);
  const step = online ? 1 : .5;
  const offset = media.offset;
  const adjust = (value: number) => {
    const next = videoOffset(value, online);
    input.current!.value = String(next);
    update({ ...media, offset: next });
  };
  return <div className="sl-visual-row">
    <div>画面同步
      <span>{offset > 0 ? `跳过开头 ${offset} 秒` : offset < 0 ? `晚 ${-offset} 秒开始` : '从头一起播放'}</span>
    </div>
    <div className="sl-visual-timing">
      <button disabled={offset <= (online ? 0 : -600)} onClick={() => adjust(offset - step)}>延后 {step}s</button>
      <input ref={input} type="number" aria-label="视频起点" min={online ? 0 : -600} max={3600} step={online ? 1 : .1}
        defaultValue={offset} onBlur={() => adjust(offset)}
        onChange={e => update({ ...media, offset: videoOffset(e.target.valueAsNumber, online) })} />
      <button disabled={offset >= 3600} onClick={() => adjust(offset + step)}>提前 {step}s</button>
    </div>
  </div>;
}

const modes = { scene: '内置场景', local: '图片 / MV', bili: 'B 站视频' };
type Mode = keyof typeof modes;

function DisplayDialog({ song, spec, initial, close, apply }: {
  song: SongDetail; spec: SceneSpec | null; initial: SceneMedia | null; close: () => void; apply: (media: SceneMedia | null) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const original = songVideo(song);
  const savedMode = !initial ? 'scene' : initial.kind === 'bili' ? 'bili' : 'local';
  const [mode, setMode] = useState<Mode>(savedMode);
  const [local, setLocal] = useState(initial?.kind === 'bili' ? null : initial);
  const [bili, setBili] = useState(initial?.kind === 'bili' ? initial : null);
  const [link, setLink] = useState(bili && bili.name !== original ? bili.name : '');
  const [preview, setPreview] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState<'正在读取文件…' | '正在保存…' | ''>('');
  const [error, setError] = useState('');
  const engine = getEngine();
  const url = useBlobUrl(mode === 'local' ? local?.blob : undefined);
  const source = biliName(link.trim() || original);
  const remote = biliSource(source);
  const next: SceneMedia | null = mode === 'scene' ? null : mode === 'local' ? local : source ? {
    kind: 'bili', name: source, fit: 'contain', danmaku: bili?.danmaku ?? false,
    lyrics: bili?.lyrics ?? false, offset: bili?.name === source ? videoOffset(bili.offset, true) : 0,
  } : null;
  const update = (m: SceneMedia) => m.kind === 'bili' ? setBili(m) : setLocal(m);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  const choose = (tab: Mode) => {
    setMode(tab); setError(''); setPreview(false);
  };
  const select = async (files: FileList) => {
    if (busy || !files.length) return;
    choose('local');
    if (files.length > 1) { setError('一次只选一张图片或一个 MV。'); return; }
    setBusy('正在读取文件…');
    try { setLocal(await localMedia(files[0])); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(''); }
  };
  const save = async () => {
    if (busy || (!next && mode !== 'scene')) return;
    setBusy('正在保存…'); setError('');
    try {
      await mediaStore(song.id, next);
      engine.notify(next ? '已为这首歌保存' + (next.kind === 'bili' ? ' B 站视频' : next.kind === 'image' ? '背景图片' : '本地 MV') : '已恢复内置场景');
      apply(next);
    } catch { setError('画面没能保存。请检查本机存储空间，或换个小一点的文件重试。'); }
    finally { setBusy(''); }
  };

  return <dialog className="sl-display-dialog sl-modal-card" ref={dialog} aria-label="播放画面"
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); if (!busy) close(); }}
    onDragOver={e => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault(); if (!busy) setDragging(true);
    }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }}
    onDrop={e => {
      setDragging(false);
      if (e.dataTransfer.files.length) { e.preventDefault(); void select(e.dataTransfer.files); }
    }}>
    <style>{backdropStyle}</style>
    <div className="sl-visual-head">
      <div className="sl-modal-title">播放画面</div>
      <span>当前 · {initial?.kind === 'image' ? '背景图片' : initial?.kind === 'video' ? '本地 MV' : modes[savedMode]}</span>
      <button className="sl-ctl" disabled={!!busy} onClick={close} aria-label="关闭"><Icon name="close" size={18} /></button>
    </div>
    <div className="sl-visual-title" title={song.title}>{song.title}</div>
    <fieldset disabled={!!busy}>
      <div className="sl-seg">{(['scene', 'local', 'bili'] as const).map(tab =>
        <button key={tab} className={mode === tab ? 'is-on' : ''} aria-pressed={mode === tab} onClick={() => choose(tab)}>
          {modes[tab]}
        </button>)}</div>
      <div className="sl-visual-frame">
        {mode === 'scene' && (spec
          ? <img src={api.assetUrl(spec.image)} alt="内置场景预览" />
          : <span>暂时无法预览内置场景</span>)}
        {mode === 'local' && (!local
          ? <button className="sl-visual-drop" onClick={() => picker.current?.click()}>
            <Icon name="scene" size={32} /><strong>拖入图片或 MV</strong><span>或点击选择本地文件</span>
          </button>
          : url && <>
            {local.kind === 'image'
              ? <img src={url} style={{ objectFit: local.fit }} alt="图片预览" onError={() => setError('图片打不开，请重新选择。')} />
              : <LocalMV src={url} media={local} fail={() => setError('视频打不开，请重新选择。')} />}
            {local.kind === 'video' && <VideoSwitch preview />}
          </>)}
        {mode === 'bili' && (preview && next ? <><BiliPlayer media={next} /><VideoSwitch preview /></> :
          <div className="sl-visual-poster">
            <span>{!remote ? 'B 站视频' : (source === original ? '学歌时用的视频' : '已选视频') + ' · 第 ' + remote.page + ' P'}</span>
            <strong>{!remote ? '粘贴视频链接或 BV 号' : source === original ? song.sourceTitle || song.title : remote.id}</strong>
            {remote && <button onClick={() => setPreview(true)}><Icon name="play" size={15} />联网预览</button>}
          </div>)}
        {next?.lyrics && song.lyrics.length > 0 && (mode !== 'bili' || preview) &&
          <div className="sl-glass sl-visual-lyrics" aria-hidden><Lyrics song={song} variant="glass" /></div>}
        {dragging && <div className="sl-visual-over">松开以预览图片或 MV</div>}
      </div>
      {mode === 'scene' && <div className="sl-modal-sub">{initial
        ? '应用后将恢复内置场景，原文件会保留。' : '场景跟随昼夜主题切换，歌词显示在窗边。'}</div>}
      {mode === 'local' && <>
        <input ref={picker} type="file" hidden accept="image/*,video/*,.mp4,.webm,.mov,.m4v"
          onChange={e => { if (e.target.files) void select(e.target.files); e.target.value = ''; }} />
        {local && <>
          <div className="sl-visual-line">
            <span title={local.name}>{local.name}</span>
            <button onClick={() => picker.current?.click()}>更换文件</button>
          </div>
          <div className="sl-visual-row">画面大小
            <div className="sl-seg">{(['contain','cover'] as const).map(fit =>
              <button key={fit} aria-pressed={local.fit === fit} className={local.fit === fit ? 'is-on' : ''}
                onClick={() => setLocal({ ...local, fit })}>{fit === 'contain' ? '完整显示' : '铺满画面'}</button>)}</div>
          </div>
        </>}
        <div className="sl-modal-sub">只在本机保存副本。MV 静音，跟随歌曲播放。</div>
      </>}
      {mode === 'bili' && <>
        <div className="sl-visual-line">
          <input type="text" aria-label="B 站链接" value={link} placeholder={original ? '换视频？粘贴链接或 BV 号' : '粘贴含 BV 号的视频链接或 BV 号'}
            onChange={e => { setPreview(false); setLink(e.target.value); setError(''); }} />
          {original && link && <button onClick={() => { choose('bili'); setLink(''); }}>用学歌视频</button>}
          {preview && <button onClick={() => setPreview(false)}>关闭预览</button>}
        </div>
        <div className="sl-modal-sub">{!remote && link.trim() ? '没找到有效视频，请检查 BV 号和分 P，短链接请先在浏览器打开。'
          : '点画面暂停或继续。点赞、发弹幕请点播放页的「B 站互动」。视频静音，跳转可能稍有延迟。'}</div>
      </>}
      {next && next.kind !== 'image' && <VideoTiming key={mode + next.name} media={next} update={update} />}
      {next && <label className="sl-visual-row sl-visual-toggle">
        <span>在画面上显示歌词{!song.hasLyrics && next.lyrics && <small>这首歌还没有歌词，可在播放器里导入。</small>}</span>
        <input type="checkbox" checked={next.lyrics} onChange={e => update({ ...next, lyrics: e.target.checked })} />
      </label>}
    </fieldset>
    {error && <div role="alert">{error}</div>}
    <div className="sl-modal-actions">
      <button className="sl-btn" disabled={!!busy} onClick={close}>取消</button>
      <button className="sl-btn sl-btn-primary" disabled={!!busy || (mode !== 'scene' && !next)}
        onClick={() => void save()}>{busy || '应用到这首歌'}</button>
    </div>
  </dialog>;
}
