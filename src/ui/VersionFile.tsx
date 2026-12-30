import React, { useRef, useState } from 'react';
import { api, type SongSummary } from './api';
import { Icon } from './icons';
import { sourceKey } from '../songGroups';

interface Notice { message: string; copy?: boolean; folder?: boolean; path?: string }

export function VersionFile({ song }: { song: SongSummary }) {
  const [notice, setNotice] = useState<Notice>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const unfinished = song.audioReady === false;
  const title = unfinished ? '成品还没生成，请稍后刷新歌库' : '在文件资源管理器中选中此版本的音频';
  const locate = async (action: 'reveal' | 'folder' | 'copy') => {
    if (pending.current || unfinished) return;
    pending.current = true;
    setBusy(true);
    try {
      const result = await api.locate(song.id, sourceKey(song), action);
      switch (result.state) {
        case 'missing':
          setNotice({ message: '未找到此版本的音频文件', folder: result.folder }); break;
        case 'requested':
          setNotice({ message: '已请求资源管理器选中音频', copy: true }); break;
        case 'folder':
          setNotice({ message: '已请求打开所在文件夹' }); break;
        case 'unavailable':
          setNotice(action === 'folder' ? { message: '无法打开所在文件夹，请检查系统权限。' }
            : { message: '无法启动资源管理器，可复制文件路径。', copy: true }); break;
        case 'path':
          try {
            await navigator.clipboard.writeText(result.path);
            setNotice({ message: '已复制文件路径' });
          } catch {
            setNotice({ message: '无法自动复制，请手动复制下方路径。', path: result.path });
          }
      }
    } catch {
      setNotice({ message: '定位失败，请刷新歌库后重试。' });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return <>
    <button className="sl-locate" aria-label="定位文件" disabled={unfinished || busy} title={title}
      onClick={e => { e.stopPropagation(); void locate('reveal'); }}>
      <Icon name="folder" size={17} /><span>定位文件</span>
    </button>
    {notice && <div className="sl-file-notice" role="status">
      <span>{notice.message}</span>
      {notice.folder && <button disabled={busy} onClick={() => void locate('folder')}>打开所在文件夹</button>}
      {notice.copy && <button disabled={busy} onClick={() => void locate('copy')}>复制文件路径</button>}
      <button onClick={() => setNotice(undefined)} aria-label="收起定位提示"><Icon name="close" size={15} /></button>
      {notice.path && <input readOnly aria-label="文件路径" value={notice.path} onFocus={e => e.target.select()} />}
    </div>}
  </>;
}
