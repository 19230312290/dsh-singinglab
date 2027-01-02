import { VersionMenu } from './Trash';
import React, { useState } from 'react';
import { localRef } from '../localSource';
import { songPage, type SongGroup, type SongSource } from '../songGroups';
import type { AlbumGroup } from '../collections';
import { api, type Hit, type SongSummary } from './api';
import { Icon } from './icons';
import { VersionFile } from './VersionFile';

function Cover({ song }: { song: SongSummary }) {
  const [failed, setFailed] = useState('');
  return failed === song.id
    ? <div className="sl-card-blank"><Icon name="note" size={30} /></div>
    : <img src={api.coverUrl(song.id)} alt="" loading="lazy" onError={() => setFailed(song.id)} />;
}

export function Album({ group, active, onOpen }: { group: SongGroup; active: boolean; onOpen: () => void }) {
  const names = [...new Set(group.sources.map(src => src.label))].join('、');
  return <button className={'sl-card-item sl-album' + (active ? ' is-active' : '')} onClick={onOpen} title={group.title + ' · ' + names}>
    <div className="sl-card-cover">
      <Cover song={group.versions[0]} />
      <span className="sl-album-count"><Icon name="disc" size={14} />{group.versions.length} 版</span>
    </div>
    <div className="sl-card-title">{group.title}</div>
    <div className="sl-card-sub">{group.sources.length} 个来源 · {names}</div>
  </button>;
}

const duration = (sec: number) => Math.floor(sec / 60) + ':' + String(Math.floor(sec % 60)).padStart(2, '0');

function sourceInfo(song: SongSummary) {
  const local = localRef(song.localOrigin);
  if (local) return '本地 MP4 · 音轨 ' + local.page + ' · ' + duration(song.durationSec);
  return [song.who && 'UP ' + song.who, song.bvid ? song.bvid + ' · P' + songPage(song) : song.alias || song.id, duration(song.durationSec)].filter(Boolean).join(' · ');
}

export function Versions({ onEnsemble, group, source, currentId, playing, onRoot, onBack, onSource, onPlay, onLearn, versions, collectionName, onRename, renameDisabled, onRemove }: {
  onEnsemble?: (song: SongSummary) => void;
  onRemove: (song: SongSummary) => void;
  versions: Record<string, string>; collectionName: string; renameDisabled: boolean; onRename: (song: SongSummary) => void;
  group: AlbumGroup; source?: SongSource; currentId?: string; playing: boolean;
  onRoot: () => void; onBack: () => void; onSource: (src: SongSource) => void;
  onPlay: (song: SongSummary) => void; onLearn: (hit: Hit) => void;
}) {
  const base = source?.versions[0];
  const local = localRef(base?.localOrigin);
  return <section className="sl-versions">
    <nav aria-label="歌库导航" className="sl-trail">
      <button className="sl-btn" onClick={onBack}><Icon name="down" size={17} />{source ? '返回翻唱来源' : '返回歌库'}</button>
      {source && <button onClick={onRoot}>{collectionName}</button>}
    </nav>
    <div className="sl-record">
      <div className="sl-card-cover"><Cover song={base || group.versions[0]} /></div>
      <div className="sl-record-info">
        <h2>{group.title}</h2>
        {source && base
          ? <><strong>{source.label}</strong><div>{sourceInfo(base)}</div></>
          : <div>{group.sources.length} 个翻唱来源 · {group.versions.length} 个演唱版本</div>}
      </div>
    </div>
    <div className="sl-versions-head">
      <h3>{source ? '角色版本' : '翻唱来源'}</h3>
      {base && (base.bvid || local) && <button className="sl-btn sl-btn-primary" onClick={() => onLearn({
        bvid: local?.bvid ?? base.bvid!, page: local?.page ?? songPage(base), title: base.sourceTitle || base.title, guess: group.original,
        up: base.who, durationSec: base.durationSec, cover: '', views: 0,
      })}><span aria-hidden="true">＋</span> 新学角色</button>}
    </div>
    <div className="sl-version-list">
      {!source ? group.sources.map(src => {
        const song = src.versions[0];
        const track = song.sourceTitle || song.title;
        return <button key={src.key} className="sl-source-row" onClick={() => onSource(src)}>
          <div className="sl-card-cover"><Cover song={song} /></div>
          <div className="sl-version-info">
            <strong>{src.label}</strong>
            <span title={track}>{track}</span>
            <small>{sourceInfo(song)}</small>
          </div>
          <span className="sl-version-count">{src.versions.length} 版</span><Icon name="down" size={17} />
        </button>;
      }) : source.versions.map((song, i) => {
        const selected = song.id === currentId;
        const label = song.voice || song.voiceId || '未标注角色';
        const ambiguous = source.versions.filter(x => (x.voice || x.voiceId || '未标注角色') === label).length > 1;
        const detail = [ambiguous && (song.voiceId || ('版本 ' + (i + 1))), song.vocalRoute === 'acapella' && '清唱',
          song.hasLyrics ? '有歌词' : '无歌词', song.learnedAt > 0 && new Date(song.learnedAt).toLocaleDateString('zh-CN')].filter(Boolean);
        const name = versions['v:' + song.id];
        return <div className="sl-version-tools" key={song.id}>
          <button className={'sl-version-row' + (selected ? ' is-current' : '')}
            title={[name, label, song.id].filter(Boolean).join(' · ')} onClick={() => onPlay(song)}>
            <span className="sl-version-play"><Icon name={selected && playing ? 'disc' : 'play'} size={19} /></span>
            <div className="sl-version-info"><strong>{name || label}</strong><span>{name && label + ' · '}{detail.join(' · ')}</span></div>
            <span className="sl-version-count">{selected && playing ? '播放中' : duration(song.durationSec)}</span>
          </button>
          {onEnsemble && <button className="sl-btn sl-ensemble-start" onClick={() => onEnsemble(song)}>多人演唱</button>}
          <button className="sl-version-rename" disabled={renameDisabled} onClick={() => onRename(song)}>版本改名</button>
          <VersionFile song={song} />
          <VersionMenu disabled={renameDisabled} remove={() => onRemove(song)} />
        </div>;
      })}
    </div>
  </section>;
}
