import React, { useEffect, useRef, useState } from 'react';
import type { TrashRequest } from '../trash';
import type { AlbumGroup } from '../collections';
import type { SongSummary } from './api';
import { getEngine } from './engine';
import { Icon } from './icons';

export type Removal = { album: AlbumGroup; version?: SongSummary; revision: number };

export function VersionMenu({ disabled, remove }: { disabled: boolean; remove: () => void }) {
  const [open, toggle] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return <div className="sl-version-menu" onBlur={e => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) toggle(false);
  }} onKeyDown={e => {
    if (e.key === 'Escape' && open) {
      e.preventDefault(); e.stopPropagation(); toggle(false); trigger.current?.focus();
    }
  }}>
    <button ref={trigger} className="sl-ctl sl-small" aria-label="版本菜单" title="更多" disabled={disabled}
      aria-expanded={open} onClick={() => toggle(!open)}><Icon name="more" size={18}/></button>
    {open && <div className="sl-song-menu"><button className="sl-danger-link" onClick={() => {
      toggle(false); remove();
    }}>删除此版本</button></div>}
  </div>;
}

export function TrashDialog({ target, dismiss, done }: {
  target: Removal; dismiss: () => void; done: () => void;
}) {
  const { album, version, revision } = target;
  const engine = getEngine();
  const action = version ? '删除此版本' : '删除整首歌曲';
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector('button')?.focus();
    return () => el.close();
  }, []);
  const confirm = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const req: Omit<TrashRequest, 'stamps'> = version
        ? { scope: 'version', key: 'v:' + version.id, ids: [version.id], revision }
        : { scope: 'song', key: album.key, ids: album.versions.map(v => v.id), revision };
      const stamps = (version ? [version] : album.versions).map(s => s.trashStamp ?? '');
      await engine.moveToTrash(req.scope, req.key, req.ids, req.revision, stamps);
      done();
    } catch (e) { setError((e as Error).message); }
    finally { pending.current = false; setBusy(false); }
  };
  return <dialog className="sl-modal-card sl-collection-dialog sl-trash-dialog" ref={dialog} aria-label={action}
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); if (!pending.current) dismiss(); }}
    onClick={e => { if (e.target === e.currentTarget && !pending.current) dismiss(); }}>
    <div>
      <div className="sl-modal-title">{action}？</div>
      <p><strong>《{album.title}》</strong></p>
      {version ? <p>只移除「{engine.state.collections.versions['v:' + version.id] || version.voice || version.voiceId || '未标注角色'}」这一版。
        其他版本、歌词和修音记录都会保留。</p> : <>
        <p>将移除 {album.sources.length} 个来源下的全部 {album.versions.length} 个演唱版本。</p>
        <ul>{album.sources.map(src => <li key={src.key}>{src.label} · {src.versions[0].sourceTitle || src.versions[0].title}
          {src.versions[0].bvid ? ' · P' + (src.versions[0].page || 1) : ' · 本地'}（{src.versions.length} 版）</li>)}</ul>
      </>}
      <small>移入回收站后，可在歌库从最近一笔开始逐次撤销。文件保留在原位，不会释放磁盘空间。</small>
      {error && <p role="alert">{error}</p>}
      <div className="sl-modal-actions">
        <button disabled={busy} className="sl-btn" onClick={dismiss}>取消</button>
        <button disabled={busy} className="sl-btn sl-trash-confirm" onClick={() => void confirm()}>{busy ? '移入中…' : action}</button>
      </div>
    </div>
  </dialog>;
}

export function Restore({ token, busy }: { token: string; busy: boolean }) {
  const [error, setError] = useState('');
  return <div className="sl-trash-undo">
    <span>已移入回收站</span>
    <button disabled={busy} onClick={() => {
      setError('');
      void getEngine().restoreTrash(token).catch(e => setError(e.message));
    }}>撤销上次删除</button>
    {error && <span role="alert">{error}</span>}
  </div>;
}
