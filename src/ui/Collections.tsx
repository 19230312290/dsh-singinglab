import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  assignSongs, cleanName, folderOf, moveSong, nameFolder, removeFolder, sorts, toggleLike,
  type AlbumGroup, type Collections, type Sort,
} from '../collections';
import { getEngine, type PlayerState } from './engine';
import { Album } from './Versions';
import { Icon } from './icons';

type Action =
  | { kind: 'create' | 'manage' | 'delete'; id?: string; name?: string }
  | { kind: 'assign'; ids: string[] }
  | { kind: 'song' | 'version'; id: string; original: string };

export function useOrganizer(state: PlayerState) {
  const data = state.collections;
  const folder = folderOf(data);
  const [dialog, open] = useState<(Action & { revision: number }) | null>(null);
  const [selection, select] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const disabled = !!(state.collectionLocked || state.savingCollections);
  const show = (action: Action) => {
    if (!disabled) open({ ...action, revision: data.revision });
  };
  const change = async (edit: (draft: Collections) => void, then?: () => void) => {
    setError('');
    try {
      await getEngine().organize(edit, data.revision);
      then?.();
    } catch (err) { setError((err as Error).message); }
  };
  useEffect(() => { select(null); }, [data.active]);
  useEffect(() => {
    if (state.collectionLocked) { open(null); select(null); }
  }, [state.collectionLocked]);
  const overlay = dialog && !state.collectionLocked && <CollectionDialog key={dialog.kind} action={dialog} data={data} busy={!!state.savingCollections}
    close={() => open(null)} show={show} saved={() => {
      if (dialog.kind === 'assign') select(null);
      setError(''); open(null);
    }} />;
  return { data, folder, disabled, change, show, selection, select, overlay, error };
}
type Organizer = ReturnType<typeof useOrganizer>;

export function FolderPicker({ tools, reset }: { tools: Organizer; reset: () => void }) {
  const { data, disabled, folder, show, change } = tools;
  return <div className="sl-folders">
    <select className="sl-folder-select" aria-label="歌曲分类" disabled={disabled} title={folder.name}
      value={folder.id} onChange={e => {
        const id = e.target.value;
        void change(d => { d.active = id; }, reset);
      }}>
      {data.folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
    </select>
    <button disabled={disabled} className="sl-folder-new" onClick={() => show({ kind: 'create' })} title="新建文件夹" aria-label="新建文件夹">
      <span aria-hidden>＋</span><span>新建文件夹</span>
    </button>
    {folder.id.startsWith('folder-') && <button disabled={disabled} className="sl-folder-manage" title="管理文件夹"
      aria-label="管理文件夹" onClick={() => show({ kind: 'manage', id: folder.id, name: folder.name })}><Icon name="more" size={18} /></button>}
  </div>;
}

export function SortPicker({ tools }: { tools: Organizer }) {
  const { disabled, folder, change } = tools;
  return <select className="sl-sort-select" aria-label="排序方式" value={folder.sort} disabled={disabled}
    onChange={e => {
      const sort = e.target.value as Sort;
      void change(d => {
        const current = folderOf(d);
        current.sort = sort;
        if (sort === 'custom') current.monthly = false;
      });
    }}>
    {Object.entries(sorts).map(([key, label]) =>
      (key !== 'likedAt' || folder.id === 'liked') && <option key={key} value={key}>{label}</option>)}
  </select>;
}

export function ArrangeBar({ tools, albums, filtering }: { tools: Organizer; albums: AlbumGroup[]; filtering: boolean }) {
  const { folder, change, disabled, select, selection, show } = tools;
  const manual = folder.sort === 'custom';
  return <div className="sl-arrange">
    <span>{selection ? '已选 ' + selection.length + ' 首' : albums.length + ' 首歌'}</span>
    {selection ? <>
      <button disabled={disabled || !albums.length} onClick={() => select(albums.map(g => g.key))}>全选当前</button>
      <button disabled={disabled || !selection.length} onClick={() => show({ kind: 'assign', ids: selection })}>加入文件夹</button>
      {folder.id.startsWith('folder-') && <button disabled={disabled || !selection.length}
        onClick={() => void change(d => assignSongs(d, [folder.id], selection, true), () => select(null))}>移出当前文件夹</button>}
      <button onClick={() => select(null)}>取消多选</button>
    </> : <>
      <button disabled={disabled} aria-pressed={folder.monthly} onClick={() => void change(d => {
        const current = folderOf(d);
        if (manual) current.sort = 'recent';
        current.monthly = !current.monthly;
      })}>{folder.monthly ? '✓ ' : ''}按年月分组</button>
      <button disabled={disabled || !albums.length} onClick={() => select([])}>批量整理</button>
      {manual && <span className="sl-manual-help">{filtering ? '清除搜索后可调整顺序' : '拖动把手，或点 ··· 调整顺序'}</span>}
    </>}
  </div>;
}

export function AlbumGrid({ tools, sections, currentId, filtering, onOpen }: {
  tools: Organizer; sections: Map<string, AlbumGroup[]>; currentId?: string; filtering: boolean; onOpen: (id: string) => void;
}) {
  const { data, folder, disabled, selection, select, change, show } = tools;
  const [menu, setMenu] = useState('');
  const [target, setTarget] = useState('');
  const dragging = useRef('');
  const popup = useRef<HTMLDivElement>(null);
  const manual = folder.sort === 'custom' && !filtering && !selection && !disabled;
  const move = (from: string, to: string) => {
    if (manual && from && to && from !== to) void change(d => moveSong(folderOf(d), from, to));
  };
  const endDrag = () => { dragging.current = ''; setTarget(''); };
  // A menu near the sticky search bar must open downwards. Leave the mini player clickable.
  useLayoutEffect(() => {
    const el = popup.current;
    const scroll = el?.closest('.sl-lib-scroll');
    if (!el || !scroll) return;
    const place = () => {
      const button = el.parentElement!.getBoundingClientRect();
      const top = scroll.querySelector('.sl-lib-head')!.getBoundingClientRect().bottom;
      const bottom = scroll.parentElement?.querySelector('.sl-mini')?.getBoundingClientRect().top ?? scroll.getBoundingClientRect().bottom;
      const above = button.top - top - 5, below = bottom - button.bottom - 5;
      const down = above < el.scrollHeight + 2 && below > above;
      el.style.bottom = down ? 'auto' : '100%';
      el.style.top = down ? '100%' : 'auto';
      el.style.maxHeight = Math.max(72, down ? below : above) + 'px';
    };
    place();
    scroll.addEventListener('scroll', place);
    window.addEventListener('resize', place);
    return () => {
      scroll.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
    };
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (!(e.target as HTMLElement)?.closest?.('.sl-song-actions')) setMenu('');
    };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(''); };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', escape);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', escape); };
  }, [menu]);
  return <>{Array.from(sections, ([label, albums]) => <section key={label}>
    {label && <h3 className="sl-month">{label} <span>{albums.length} 首</span></h3>}
    <div className="sl-grid">
      {albums.map((album, i) => {
        const id = album.key;
        const liked = !!data.likes[id];
        const checked = selection?.includes(id);
        const opened = menu === id;
        const pick = () => selection ? select(checked ? selection.filter(x => x !== id) : [...selection, id]) : onOpen(id);
        return <div className={'sl-collection-item' + (target === id || checked ? ' is-picked' : '')} key={id}
          onDragOver={e => {
            if (!manual || !dragging.current) return;
            e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setTarget(id);
          }}
          onDrop={e => {
            if (!dragging.current) return;
            e.preventDefault(); move(dragging.current, id); endDrag();
          }}>
          <Album group={album} active={album.versions.some(v => v.id === currentId)} onOpen={pick} />
          {selection ? <input className="sl-song-check" aria-label={'选择 ' + album.title} type="checkbox" checked={checked} onChange={pick} /> :
            <>
              <button className="sl-like" disabled={disabled} aria-pressed={liked} aria-label={liked ? '取消喜欢' : '喜欢'}
                title={liked ? '取消喜欢' : '喜欢'} onClick={() => void change(d => toggleLike(d, id))}>
                <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden fill={liked ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2">
                  <path d="M12 21C9 18 2 14 2 8a5.4 5.4 0 0 1 10-2.7A5.4 5.4 0 0 1 22 8c0 6-7 10-10 13Z" />
                </svg>
              </button>
              {folder.sort === 'custom' && <button className="sl-grab" draggable={manual} disabled={!manual}
                aria-label="拖动排序" title={manual ? '拖动排序' : '清除搜索后可调整顺序'}
                onDragStart={e => {
                  if (!manual) { e.preventDefault(); return; }
                  setMenu(''); dragging.current = id; e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', album.title);
                }} onDragEnd={endDrag}><Icon name="grip" size={17} /></button>}
              <div className="sl-song-actions" onBlur={e => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setMenu('');
              }}>
                <button className="sl-menu-trigger" disabled={disabled} aria-label="歌曲菜单" title="歌曲菜单"
                  aria-expanded={opened} onClick={() => setMenu(opened ? '' : id)}><Icon name="more" size={20} /></button>
                {opened && <div ref={popup} className="sl-song-menu" onClick={() => setMenu('')}>
                  <button onClick={() => show({ kind: 'assign', ids: [id] })}>加入文件夹</button>
                  <button onClick={() => show({ kind: 'song', id, original: album.original })}>歌曲改名</button>
                  {folder.id.startsWith('folder-') && <button onClick={() => void change(d => assignSongs(d, [folder.id], [id], true))}>移出当前文件夹</button>}
                  {manual && <>
                    <button disabled={!i} onClick={() => move(id, albums[0].key)}>置顶</button>
                    <button disabled={!i} onClick={() => move(id, albums[i - 1].key)}>上移</button>
                    <button disabled={i === albums.length - 1} onClick={() => move(id, albums[i + 1].key)}>下移</button>
                  </>}
                </div>}
              </div>
            </>}
        </div>;
      })}
    </div>
  </section>)}</>;
}

function CollectionDialog({ action, data, busy, close, saved, show }: {
  action: Action & { revision: number }; data: Collections; busy: boolean; close: () => void; saved: () => void; show: (a: Action) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { kind } = action;
  const titles = { create: '新建文件夹', manage: '管理文件夹', delete: '删除文件夹', song: '歌曲改名', version: '版本改名', assign: '加入文件夹' };
  const current = action.kind === 'song' ? data.titles[action.id] : action.kind === 'version' ? data.versions[action.id] : '';
  const [name, setName] = useState(current || ('original' in action ? action.original : 'name' in action ? action.name ?? '' : ''));
  const [checked, setChecked] = useState<string[]>([]);
  const [error, setError] = useState('');
  const custom = data.folders.slice(2);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.querySelector<HTMLInputElement>('input[type=text]')?.select();
    return () => el.close();
  }, []);
  const save = async (restore = false) => {
    if (busy) return;
    try {
      await getEngine().organize(d => {
        if (action.kind === 'assign') {
          const ids = [...checked];
          if (name.trim()) {
            nameFolder(d, name);
            ids.push(d.folders.at(-1)!.id);
          }
          if (!ids.length) throw new Error('请选择至少一个文件夹，或填写新文件夹名称');
          assignSongs(d, ids, action.ids);
        } else if (action.kind === 'song' || action.kind === 'version') {
          const names = action.kind === 'song' ? d.titles : d.versions;
          if (restore) delete names[action.id];
          else names[action.id] = cleanName(name);
        } else if (action.kind === 'delete') removeFolder(d, action.id!);
        else nameFolder(d, name, action.id);
      }, action.revision);
      saved();
    } catch (err) { setError((err as Error).message); }
  };
  return <dialog ref={ref} className="sl-modal-card sl-collection-dialog" aria-label={titles[kind]}
    onCancel={e => { e.preventDefault(); if (!busy) close(); }} onKeyDown={e => e.stopPropagation()}>
    <form onSubmit={e => { e.preventDefault(); void save(); }}>
      <div className="sl-modal-title">{titles[kind]}</div>
      {action.kind === 'delete' ? <p>仅删除分类，歌曲仍保留在全部歌曲。确定删除「{action.name}」吗？</p> : <>
        {action.kind === 'assign' && <>
          <p>已选 {action.ids.length} 首，包含所有演唱版本。可多选，已加入的歌曲不会重复。</p>
          <div className="sl-folder-options">{custom.map(f => <label key={f.id}>
            <input type="checkbox" checked={checked.includes(f.id)} onChange={e => setChecked(e.target.checked ? [...checked, f.id] : checked.filter(x => x !== f.id))} />
            <span>{f.name}</span>{action.ids.every(id => f.order.includes(id)) && <small>已加入</small>}
          </label>)}</div>
        </>}
        {'original' in action && <p>原名 · {action.original}</p>}
        <input type="text" value={name} maxLength={160} onChange={e => setName(e.target.value)}
          aria-label={kind === 'assign' ? '新建文件夹' : '名称'} placeholder={kind === 'assign' ? '也可以新建文件夹' : '输入名称'} />
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="sl-modal-actions">
        {action.kind === 'manage' && <button type="button" disabled={busy} className="sl-remove-folder"
          onClick={() => show({ kind: 'delete', id: action.id, name: action.name })}>删除文件夹</button>}
        {current && <button type="button" disabled={busy} onClick={() => void save(true)}>恢复原名</button>}
        <button type="button" className="sl-btn" onClick={close} disabled={busy}>取消</button>
        <button className="sl-btn sl-btn-primary" disabled={busy}>{kind === 'delete' ? '确认删除' : '保存'}</button>
      </div>
    </form>
  </dialog>;
}
