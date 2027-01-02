/** 歌库：搜索、排序、封面网格；底下一条迷你播放条，点它回到正在播放。 */

import React, { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { looksLikeSource } from '../videoSource';
import { alternateSpelling } from '../search';
import { SourceDialog, WebSearch, useSearchKeys, type SourceChoice } from './SourcePicker';
import { sourceKey } from '../songGroups';
import { catalog, matchesVersion, namedSong, visibleAlbums } from '../collections';
import { AlbumGrid, ArrangeBar, FolderPicker, SortPicker, useOrganizer } from './Collections';
import { Restore, TrashDialog, type Removal } from './Trash';
import { EnsembleDialog } from './EnsembleDialog';
import { Versions } from './Versions';
import { LocalImport } from './LocalImport';
import { LearnConfirm } from './LearnConfirm';
import { api, type Hit, type SongSummary } from './api';
import { getEngine } from './engine';
import { WallSurface, useWallBackground } from './Wallpapers';
import { configured, preference, remember } from './studioPrefs';
import { Icon } from './icons';

interface Result { q: string; page: number; hits: Hit[]; loading: boolean; more?: boolean; error?: string }

export function Library({ onOpenNow, heroImage }: { onOpenNow: () => void; heroImage: string | null }) {
  const [ensemble, setEnsemble] = useState<SongSummary>();
  const [importing, setImporting] = useState(false);
  const customHero = useWallBackground('hero');
  const engine = getEngine();
  const s = useSyncExternalStore(engine.subscribe, engine.getState);
  const [query, setQuery] = useState('');
  const tools = useOrganizer(s);
  const { data, folder } = tools;
  const q = useDeferredValue(query.trim().toLowerCase());
  const groups = useMemo(() => catalog(s.songs, data).groups, [s.songs, data]);
  const { shown, sections } = useMemo(() => visibleAlbums(groups, data, q), [groups, data, q]);
  const playlist = useMemo(() => shown.flatMap(group => group.versions.filter(song => !q || matchesVersion(song, data, q))), [shown, data, q]);
  const [path, setPath] = useState<{ album: string; source?: string }>();
  const [removal, remove] = useState<Removal>();
  const group = path && groups.find(g => g.key === path.album);
  const source = group?.sources.find(src => src.key === path?.source);
  const scroll = useRef<HTMLDivElement>(null);
  const positions = useRef([0, 0]);
  const nextScroll = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (scroll.current && nextScroll.current !== null) scroll.current.scrollTop = nextScroll.current;
    nextScroll.current = null;
  }, [path]);
  const navigate = (album?: string, key?: string) => {
    const depth = source ? 2 : group ? 1 : 0;
    const next = key ? 2 : album ? 1 : 0;
    if (next > depth) positions.current[depth] = scroll.current?.scrollTop ?? 0;
    nextScroll.current = next < depth ? positions.current[next] : 0;
    setPath(album ? { album, source: key } : undefined);
  };

  const currentId = s.current?.id ?? s.queue[s.index];
  const [bili, setBili] = useState<Result | null>(null);
  const [choice, setChoice] = useState<SourceChoice>();
  const [tab, setTab] = useState<'mine' | 'bili'>('mine');
  const [picking, setPicking] = useState<Hit | null>(null);
  const back = () => navigate(source ? group?.key : undefined);
  useEffect(() => {
    if (ensemble || removal || (!picking && !group)) return;
    const handle = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        document.querySelector('.sl-learn-confirm[aria-busy="true"]') || scroll.current?.closest('[inert]') ||
        document.querySelector('.sl-editor, .sl-studio, .sl-lyric-dialog, .sl-display-dialog, .sl-collection-dialog')) return;
      if (picking) setPicking(null);
      else back();
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  });
  const request = useRef(0);
  const header = useRef<HTMLElement>(null);
  const reset = (value: string) => {
    request.current++;
    setQuery(value);
    setTab('mine');
    setBili(null);
    tools.select(null);
  };
  const paste = (text = '') => setChoice({ kind: 'link', text, preview: !!text });
  const searchBili = async (text = query, page = 1) => {
    const t = text.trim();
    if (!t) return;
    if (looksLikeSource(t)) return paste(t);
    setChoice(undefined);
    setQuery(t);
    setTab('bili');
    tools.select(null);
    if (page === 1) requestAnimationFrame(() => {
      const head = header.current;
      if (head?.parentElement) head.parentElement.scrollTop = head.offsetTop;
    });
    const seq = ++request.current;
    const previous = page > 1 && bili?.q === t ? bili.hits : [];
    setBili({ q: t, page, hits: previous, loading: true });
    try {
      const { hits, hasMore } = await api.search(t, page);
      if (request.current !== seq) return;
      const unique = new Map([...previous, ...hits].map(h => [h.bvid, h]));
      setBili({ q: t, page, hits: [...unique.values()], loading: false, more: hasMore });
    } catch (err) {
      if (request.current === seq) setBili({ q: t, page, hits: previous, loading: false, error: (err as Error).message });
    }
  };
  const keys = useSearchKeys(() => void searchBili());
  const local = () => {
    if (engine.ensembleBlocked) { engine.notify('请先从多人演唱返回歌库。'); return; }
    setChoice(undefined); setImporting(true);
  };
  const play = (song: SongSummary, shuffle = s.shuffle) => {
    const order = source?.versions ?? playlist;
    engine.playCollection(song.id, order.map(x => x.id), shuffle, !!source || folder.id !== 'all' || !!q);
    onOpenNow();
  };
  const playLabel = folder.id === 'all' ? '开始播放' : '顺序播放';

  return (
    <div className="sl-library">
      <div className="sl-lib-scroll" ref={scroll}>
      {/* 保留横幅本身的尺寸和壁纸实例。进入来源页时只收起占位，返回时不必重新解码。 */}
      <div className={'sl-hero-slot' + (group ? ' is-away' : '')} aria-hidden={!!group}>
      <section className="sl-hero" style={heroImage && !customHero ? { backgroundImage: `url(${heroImage})` } : undefined}>
        <WallSurface area="hero" />
        <div className="sl-hero-text">
          <div className="sl-hero-kicker"><Icon name="fish" size={16} /> 大肥鱼的唱片架</div>
          <div className="sl-hero-title">今天想听她唱什么？</div>
          <div className="sl-hero-sub">{groups.length} 首歌 · {s.songs.length} 个演唱版本</div>
          <div className="sl-hero-actions">
            <button className="sl-btn sl-btn-primary" onClick={onOpenNow}>
              <Icon name="expand" size={18} /> 进入播放页
            </button>
            <button className="sl-btn" title={playLabel} aria-label={playLabel} disabled={!playlist.length}
              onClick={() => { if (playlist[0]) play(playlist[0], false); }}>
              <Icon name="play" size={18} /><span>{playLabel}</span>
            </button>
            <button className="sl-btn" aria-label="随机播放" title="随机播放" disabled={!playlist.length} onClick={() => {
              const pick = playlist[Math.floor(Math.random() * playlist.length)];
              if (pick) play(pick, true);
            }}>
              <Icon name="shuffle" size={18} /><span>随机播放</span>
            </button>
          </div>
        </div>
      </section>
      </div>
      {s.trashToken && <Restore token={s.trashToken} busy={!!s.savingCollections} />}
      {group ? <Versions onEnsemble={s.ensembleEnabled ? setEnsemble : undefined} onRemove={version => remove({ album: group, version, revision: data.revision })} group={group} source={source} currentId={currentId} playing={s.playing}
        onBack={back} onRoot={() => navigate()} onSource={src => navigate(group.key, src.key)} onPlay={play} onLearn={setPicking}
        versions={data.versions} collectionName={folder.name}
        renameDisabled={tools.disabled} onRename={song => tools.show({ kind: 'version', id: 'v:' + song.id, original: song.voice || song.voiceId || '未标注角色' })} /> : <>
      <header className="sl-lib-head" ref={header}>
        <FolderPicker tools={tools} reset={() => reset('')} />
        <div className="sl-lib-tools">
          <button className="sl-btn sl-studio-btn" onClick={() => engine.openStudio()} title="学歌设置：环境、她的声音、配方">
            <Icon name="gear" size={16} /> 学歌设置{s.learnMissing ? <span className="sl-badge" /> : null}
          </button>
          <button className="sl-btn sl-btn-primary sl-new-song" onClick={() => setChoice({
            kind: looksLikeSource(query) ? 'link' : 'keyword', text: query,
          })}>学新歌</button>
          <label className="sl-search">
            <Icon name="search" size={18} />
            <input value={query} onChange={e => reset(e.target.value)} {...keys}
              onPaste={e => {
                const text = e.clipboardData.getData('text/plain').trim();
                if (!looksLikeSource(text)) return;
                e.preventDefault();
                paste(text);
              }} placeholder="找歌，回车去 B 站找" />
          </label>
          <SortPicker tools={tools} />
        </div>
      </header>
      <FirstTip />

      {(tools.error || s.collectionWarning) && <div className="sl-version-note" role="alert">{tools.error || s.collectionWarning}
        <button className="sl-folder-retry" onClick={() => void engine.refresh()}>刷新</button></div>}
      {s.error && !s.songs.length ? <div className="sl-empty">{s.error}</div> : null}
      {!s.error && !s.songs.length && tab === 'mine' ? <div className="sl-empty">歌库还是空的</div> : null}
      {q && !looksLikeSource(query) ? (
        <div className="sl-tabs">
          <button className={tab === 'mine' ? 'is-on' : ''} onClick={() => setTab('mine')}>她会唱的 <em>{shown.length}</em></button>
          <button className={tab === 'bili' ? 'is-on' : ''} onClick={() => void searchBili()}>B 站上的「{query.trim()}」{bili?.q === query.trim() && !bili.loading ? <em>{bili.hits.length}</em> : null}</button>
        </div>
      ) : null}

      {tab === 'bili' && bili ? <BiliResults result={bili} onClose={() => setTab('mine')} onLocal={local}
        search={searchBili} paste={paste} onOpen={src => {
        const target = groups.find(g => g.sources.some(x => x.key === src));
        if (target) navigate(target.key, src);
      }} /> : (
        <>
          <ArrangeBar tools={tools} albums={shown} filtering={!!query.trim() || !!q} />
          {!q && !shown.length && !!s.songs.length && <div className="sl-empty">{folder.id === 'liked'
            ? '在歌曲卡片上点亮爱心，就能在这里找到它。' : '回到全部歌曲，点卡片上的 ··· 把歌加入这个文件夹。'}</div>}
          {q && !shown.length ? (
            <div className="sl-bili-bar">
              <span>当前分类没找到「{query.trim()}」</span>
              <button className="sl-btn sl-btn-primary" onClick={() => void searchBili()}><Icon name="search" size={16} /> 去 B 站找来让她学</button>
            </div>
          ) : null}
          <AlbumGrid onRemove={album => remove({ album, revision: data.revision })} tools={tools} sections={sections} currentId={currentId} filtering={!!query.trim() || !!q} onOpen={id => navigate(id)} />
        </>
      )}
      </>}
      <div className="sl-lib-pad" />
      </div>
      <MiniBar onOpen={onOpenNow} />
      {tools.overlay}
      {removal && <TrashDialog target={removal} dismiss={() => remove(undefined)} done={() => {
        remove(undefined);
        if (removal.version && source?.versions.length === 1) navigate(group?.versions.length === 1 ? undefined : group?.key);
      }} />}
      {choice && <SourceDialog choice={choice} close={() => setChoice(undefined)} search={searchBili} onLocal={local}
        select={hit => { setChoice(undefined); setPicking(hit); }} />}
      {ensemble && <EnsembleDialog song={ensemble} onClose={() => setEnsemble(undefined)} />}
      {importing && <LocalImport onClose={() => setImporting(false)} onSelect={hit => { setImporting(false); setPicking(hit); }} />}
      {picking ? <LearnConfirm hit={picking} onClose={() => setPicking(null)} /> : null}
    </div>
  );
}

function FirstTip() {
  const engine = getEngine();
  const [visible, show] = useState(false);
  useEffect(() => {
    if (preference('home')) return;
    let live = true;
    api.setup().then(s => {
      if (!live || preference('home')) return;
      if (configured(s, engine.state.songs.length)) {
        remember('home');
        remember('guide');
      } else show(true);
    }).catch(() => {});
    return () => { live = false; };
  }, [engine]);
  if (!visible || engine.state.studioOpen || engine.state.songs.length || preference('home')) return null;
  return <aside className="sl-first-tip">
    <span>第一次学歌？点「学歌设置」选默认演唱角色，之后随时可以回来改。</span>
    <button onClick={() => { remember('home'); show(false); engine.openStudio(); }}>去设置</button>
    <button onClick={() => { remember('home'); show(false); }}>知道了</button>
  </aside>;
}

function BiliResults({ result, onClose, paste, onOpen, search, onLocal }: {
  onOpen: (key: string) => void; result: Result; onClose: () => void; paste: (text?: string) => void;
  search: (query: string, page?: number) => void; onLocal?: () => void;
}) {
  const alternate = alternateSpelling(result.q);
  const engine = getEngine();
  const s = useSyncExternalStore(engine.subscribe, engine.getState);
  const learned = new Set(s.songs.map(sourceKey));
  const learning = new Set(s.jobs.filter((j) => j.state === 'queued' || j.state === 'running').map(j => j.bvid + '-p' + j.page));
  const fmt = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
  const views = (n: number) => (n >= 10000 ? `${(n / 10000).toFixed(n >= 100000 ? 0 : 1)}万` : String(n));
  return (
    <section className="sl-bili">
      <div className="sl-bili-head">
        <div className="sl-lib-title">B 站上的「{result.q}」</div>
        <button className="sl-ctl sl-small" onClick={onClose} title="收起"><Icon name="close" size={18} /></button>
      </div>
      {s.learnMissing ? <div className="sl-bili-warn">学歌还没设置好：{s.learnMissing}</div> : null}
      <div className="sl-source-actions">
        <WebSearch key={result.q} query={result.q} paste={paste} />
        <button className="sl-btn" onClick={() => paste()}>粘贴链接</button>
        {onLocal && <button className="sl-btn" onClick={onLocal}>导入 MP4</button>}
        {alternate !== result.q && <button className="sl-btn" onClick={() => search(alternate)}>改搜「{alternate}」</button>}
      </div>
      {!result.loading && !result.error && !result.hits.length &&
        <div className="sl-empty">换个关键词，或去 B 站网页找，再把视频链接粘贴回来。</div>}
      <div className="sl-grid">
        {(result.hits ?? []).map((h) => {
          const id = `${h.bvid}-p${h.page}`;
          const state = learned.has(id) ? 'learned' : learning.has(id) ? 'learning' : '';
          return (
            <div key={id} className="sl-card-item sl-hit">
              <div className="sl-card-cover">
                <img src={api.imgUrl(h.cover)} alt="" loading="lazy" />
                <span className="sl-card-tag">{fmt(h.durationSec)}{h.views ? ` · ${views(h.views)}播放` : ''}</span>
              </div>
              <div className="sl-card-title" title={h.title}>{h.title}</div>
              <div className="sl-card-sub">{h.up}</div>
              <div className="sl-hit-again">
                {state === 'learned' && <button className="sl-btn sl-hit-btn" onClick={() => onOpen(id)}>查看版本</button>}
                <button className="sl-btn sl-btn-primary sl-hit-btn" onClick={() => paste(h.bvid)}>
                  {state ? '新学角色' : '学这首'}
                </button>
              </div>
            </div>
          );
        })}
      </div>
      <div className="sl-source-actions" role="status">
        {result.loading ? '正在搜索…' : result.error ? <>
          <span>{result.error}</span><button className="sl-btn" onClick={() => search(result.q, result.page)}>重试</button>
        </> : result.more && <button className="sl-btn" onClick={() => search(result.q, result.page + 1)}>加载更多</button>}
      </div>
    </section>
  );
}

function MiniBar({ onOpen }: { onOpen: () => void }) {
  const engine = getEngine();
  const s = useSyncExternalStore(engine.subscribe, engine.getState);
  if (!s.current) return null;
  const song = namedSong(s.current, s.collections);
  return (
    <div className="sl-mini">
      <button className="sl-mini-open" onClick={onOpen} aria-label={'进入播放页，' + song.title} title={song.title}>
      <img className="sl-mini-cover" src={api.coverUrl(s.current.id)} alt="" />
      <span className="sl-mini-text">
        <span className="sl-mini-title">{song.title}</span>
        <span className="sl-mini-sub">{[song.voice, song.who || song.artist].filter(Boolean).join(' · ')}</span>
      </span>
      </button>
      <button className="sl-ctl" onClick={(e) => { e.stopPropagation(); engine.step(-1); }} title="上一首"><Icon name="prev" /></button>
      <button className="sl-ctl sl-play sl-play-sm" onClick={(e) => { e.stopPropagation(); engine.toggle(); }} title={s.playing ? '暂停' : '播放'}>
        <Icon name={s.playing ? 'pause' : 'play'} />
      </button>
      <button className="sl-ctl" onClick={(e) => { e.stopPropagation(); engine.step(1); }} title="下一首"><Icon name="next" /></button>
    </div>
  );
}
