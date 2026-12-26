/** 歌库：搜索、排序、封面网格；底下一条迷你播放条，点它回到正在播放。 */

import React, { useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { matchesSong } from '../search';
import { api, type Hit, type SongSummary } from './api';
import { getEngine } from './engine';
import { Icon } from './icons';

type Sort = 'recent' | 'title';

const collator = new Intl.Collator('zh-Hans-CN', { sensitivity: 'base', numeric: true });

export function Library({ onOpenNow, heroImage }: { onOpenNow: () => void; heroImage: string | null }) {
  const engine = getEngine();
  const s = useSyncExternalStore(engine.subscribe, engine.getState);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>('recent');
  const q = useDeferredValue(query.trim().toLowerCase());

  const shown = useMemo(() => {
    const list = q
      ? s.songs.filter((x) => matchesSong(x, q))
      : s.songs.slice();
    if (sort === 'title') list.sort((a, b) => collator.compare(a.title, b.title));
    return list;
  }, [s.songs, q, sort]);

  const currentId = s.current?.id ?? s.queue[s.index];
  const [bili, setBili] = useState<{ q: string; hits: Hit[] | null; error?: string } | null>(null);
  const [tab, setTab] = useState<'mine' | 'bili'>('mine');
  const [picking, setPicking] = useState<Hit | null>(null);
  const request = useRef(0);
  const header = useRef<HTMLElement>(null);
  const searchBili = async (text = query) => {
    const t = text.trim();
    if (!t) return;
    setTab('bili');
    requestAnimationFrame(() => {
      const head = header.current;
      if (head?.parentElement) head.parentElement.scrollTop = head.offsetTop;
    });
    if (bili?.q === t && (bili.hits === null || bili.hits.length)) return;
    const seq = ++request.current;
    setBili({ q: t, hits: null });
    try {
      const hits = await api.search(t);
      if (request.current === seq) setBili({ q: t, hits });
    } catch (err) {
      if (request.current === seq) setBili({ q: t, hits: [], error: (err as Error).message });
    }
  };
  const play = (song: SongSummary) => {
    if (song.id === currentId) {
      onOpenNow();
      if (!s.playing) engine.toggle();
      return;
    }
    void engine.playSong(song.id, shown.map((x) => x.id));
    onOpenNow();
  };

  return (
    <div className="sl-library">
      <div className="sl-lib-scroll">
      <section className="sl-hero" style={heroImage ? { backgroundImage: `url(${heroImage})` } : undefined}>
        <div className="sl-hero-text">
          <div className="sl-hero-kicker"><Icon name="fish" size={16} /> 大肥鱼的唱片架</div>
          <div className="sl-hero-title">今天想听她唱什么？</div>
          <div className="sl-hero-sub">她已经学会了 {s.songs.length} 首歌</div>
          <div className="sl-hero-actions">
            <button className="sl-btn sl-btn-primary" onClick={() => { if (s.current) { if (!s.playing) engine.toggle(); onOpenNow(); } else if (shown[0]) play(shown[0]); }}>
              <Icon name="play" size={18} /> {s.current ? '继续播放' : '开始播放'}
            </button>
            <button className="sl-btn" onClick={() => {
              const pick = shown[Math.floor(Math.random() * shown.length)];
              if (!pick) return;
              if (!s.shuffle) engine.toggleShuffle();
              void engine.playSong(pick.id, shown.map((x) => x.id));
              onOpenNow();
            }}>
              <Icon name="shuffle" size={18} /> 随机播放
            </button>
          </div>
        </div>
      </section>
      <header className="sl-lib-head" ref={header}>
        <div className="sl-lib-title">全部歌曲</div>
        <div className="sl-lib-tools">
          <button className="sl-btn sl-studio-btn" onClick={() => engine.openStudio()} title="学歌设置：环境、她的声音、配方">
            <Icon name="gear" size={16} /> 学歌设置{s.learnMissing ? <span className="sl-badge" /> : null}
          </button>
          <label className="sl-search">
            <Icon name="search" size={18} />
            <input value={query} onChange={(e) => { setQuery(e.target.value); setTab('mine'); }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void searchBili(); }} placeholder="找歌，回车去 B 站找" />
          </label>
          <div className="sl-seg" role="tablist">
            <button className={sort === 'recent' ? 'is-on' : ''} onClick={() => setSort('recent')}>最近学会</button>
            <button className={sort === 'title' ? 'is-on' : ''} onClick={() => setSort('title')}>按歌名</button>
          </div>
        </div>
      </header>

      {s.error && !s.songs.length ? <div className="sl-empty">{s.error}</div> : null}
      {!s.error && !s.songs.length ? <div className="sl-empty">歌库还是空的</div> : null}
      {q ? (
        <div className="sl-tabs">
          <button className={tab === 'mine' ? 'is-on' : ''} onClick={() => setTab('mine')}>她会唱的 <em>{shown.length}</em></button>
          <button className={tab === 'bili' ? 'is-on' : ''} onClick={() => void searchBili()}>B 站上的「{query.trim()}」{bili?.q === query.trim() && bili.hits ? <em>{bili.hits.length}</em> : null}</button>
        </div>
      ) : null}

      {q && tab === 'bili' && bili ? <BiliResults result={bili} onClose={() => setTab('mine')} onPick={setPicking} onOpen={onOpenNow} /> : (
        <>
          {q && !shown.length ? (
            <div className="sl-bili-bar">
              <span>她还不会唱「{query.trim()}」</span>
              <button className="sl-btn sl-btn-primary" onClick={() => void searchBili()}><Icon name="search" size={16} /> 去 B 站找来让她学</button>
            </div>
          ) : null}
          <div className="sl-grid">
            {shown.map((song) => (
              <Card key={song.id} song={song} active={song.id === currentId} playing={song.id === currentId && s.playing} onPlay={() => play(song)} />
            ))}
          </div>
        </>
      )}
      <div className="sl-lib-pad" />
      </div>
      <MiniBar onOpen={onOpenNow} />
      {picking ? <LearnConfirm hit={picking} onClose={() => setPicking(null)} /> : null}
    </div>
  );
}

/** 确认歌名（对歌词要用），再开始学 */
function LearnConfirm({ hit, onClose }: { hit: Hit; onClose: () => void }) {
  const engine = getEngine();
  const [title, setTitle] = useState(hit.guess);
  const [artist, setArtist] = useState('');
  const [studio, setStudio] = useState<Awaited<ReturnType<typeof api.setup>>>();
  const [voice, setVoice] = useState('');
  const [sourceMode, setSource] = useState<'auto' | 'mix' | 'acapella'>('auto');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const prev = engine.state.songs.find(x => x.id === `${hit.bvid}-p${hit.page}`);
  useEffect(() => {
    let live = true;
    api.setup().then(s => {
      if (live) { setStudio(s); setVoice(s.mode === 'recipe' ? s.voice ?? '' : ''); }
    }).catch(() => live && setError('读不到角色设置，请关闭后重试。'));
    return () => { live = false; };
  }, []);
  const start = async () => {
    setBusy(true);
    const ok = await engine.learn({ bvid: hit.bvid, page: hit.page, title: title.trim(), artist: artist.trim(), voiceId: voice || undefined, sourceMode, relearn: !!prev });
    setBusy(false);
    if (ok) onClose();
    else setError(engine.state.toast?.text ?? '暂时无法开始学歌');
  };
  return (
    <div className="sl-modal" onClick={onClose}>
      <div className="sl-modal-card sl-learn-confirm" role="dialog" aria-label="翻唱设置" onClick={(e) => e.stopPropagation()}>
        <div className="sl-take-head"><img src={api.imgUrl(hit.cover)} alt="" />
          <div><div className="sl-modal-title">{prev ? '重新翻唱' : '谁来唱这首？'}</div>
          <div className="sl-modal-sub">{hit.title} · {hit.up}</div></div>
        </div>
        <label className="sl-field"><span>歌名</span><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="对歌词要用，写准一点" autoFocus /></label>
        <label className="sl-field"><span>歌手</span><input value={artist} onChange={(e) => setArtist(e.target.value)} placeholder="可以不填" /></label>
        {studio?.mode === 'recipe' && <label className="sl-field"><span>角色</span>
          <select aria-label="演唱角色" value={voice} onChange={e => setVoice(e.target.value)}>
            {!voice && <option value="">请先选择角色</option>}
            {studio.voices.map(v => <option key={v.id} value={v.id}>{v.name}{v.id === studio.voice ? '（默认）' : ''}</option>)}
          </select>
        </label>}
        <div className="sl-seg sl-source-options">{([['auto', '自动判断'], ['mix', '有伴奏'], ['acapella', '纯清唱']] as const).map(([value, text]) =>
          <button key={value} aria-pressed={sourceMode === value} className={sourceMode === value ? 'is-on' : ''} onClick={() => setSource(value)}>{text}</button>)}</div>
        <div className="sl-studio-sub">{sourceMode === 'acapella' ? '直接给人声换音色，跳过分离。仅适合没有伴奏的录音。'
          : (sourceMode === 'auto' ? '检测到清唱会跳过和声分离。' : '提取主唱，保留伴奏。') +
            (studio?.mode === 'recipe' ? (!studio.recipe.use.karaoke ? '当前配方不拆和声。' : studio.preciseSeparation ? '精细分离已开启。' : '精细分离已关闭。') : '')}</div>
        {prev && <div className="sl-save-error">学成后将替换歌库里的版本和修音记录。只想换角色，可以在播放页点「换声」试听。</div>}
        {error && <div role="alert" className="sl-save-error">{error}</div>}
        <div className="sl-modal-actions">
          <button className="sl-btn" onClick={onClose}>取消</button>
          <button className="sl-btn sl-btn-primary" disabled={!title.trim() || !studio || busy} onClick={() => void start()}>
            {busy ? '正在提交…' : prev ? '重学并替换' : '开始翻唱'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** B 站搜出来的视频：点「学这首」先确认歌名（对歌词要用），再开始学 */
function BiliResults({ result, onClose, onPick, onOpen }: { onOpen: () => void; result: { q: string; hits: Hit[] | null; error?: string }; onClose: () => void; onPick: (h: Hit) => void }) {
  const engine = getEngine();
  const s = useSyncExternalStore(engine.subscribe, engine.getState);
  const learned = new Set(s.songs.map((x) => x.id));
  const learning = new Set(s.jobs.filter((j) => j.state === 'queued' || j.state === 'running').map((j) => j.id));
  const fmt = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
  const views = (n: number) => (n >= 10000 ? `${(n / 10000).toFixed(n >= 100000 ? 0 : 1)}万` : String(n));
  return (
    <section className="sl-bili">
      <div className="sl-bili-head">
        <div className="sl-lib-title">B 站上的「{result.q}」</div>
        <button className="sl-ctl sl-small" onClick={onClose} title="收起"><Icon name="close" size={18} /></button>
      </div>
      {s.learnMissing ? <div className="sl-bili-warn">学歌还没设置好：{s.learnMissing}</div> : null}
      {result.hits === null ? <div className="sl-empty">在 B 站找……</div> : null}
      {result.error ? <div className="sl-empty">{result.error}</div> : null}
      {result.hits && !result.hits.length && !result.error ? <div className="sl-empty">B 站上也没搜到</div> : null}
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
              {state === 'learned'
                ? <div className="sl-hit-again"><button className="sl-btn sl-hit-btn" onClick={() => { void engine.playSong(id); onOpen(); }}><Icon name="play" size={15} /> 播放</button>
                    <button className="sl-btn sl-hit-btn" onClick={() => onPick(h)}>重学</button></div>
                : state === 'learning'
                  ? <button className="sl-btn sl-hit-btn" disabled>正在学……</button>
                  : <button className="sl-btn sl-btn-primary sl-hit-btn" onClick={() => onPick(h)}><Icon name="note" size={15} /> 学这首</button>}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Card({ song, active, playing, onPlay }: { song: SongSummary; active: boolean; playing: boolean; onPlay: () => void }) {
  const [broken, setBroken] = useState(false);
  return (
    <button className={`sl-card-item ${active ? 'is-active' : ''}`} onClick={onPlay} title={`${song.title} — ${song.artist}`}>
      <div className="sl-card-cover">
        {broken
          ? <div className="sl-card-blank"><Icon name="note" size={30} /></div>
          : <img src={api.coverUrl(song.id)} alt="" loading="lazy" onError={() => setBroken(true)} />}
        <span className="sl-card-play">{playing ? <Eq /> : <Icon name="play" size={20} />}</span>
        {!song.hasLyrics ? <span className="sl-card-tag">无歌词</span> : null}
      </div>
      <div className="sl-card-title">{song.title}</div>
      <div className="sl-card-sub" title={song.alias}>{[song.voice, song.vocalRoute === 'acapella' ? '清唱' : '', song.artist, song.who].filter(Boolean).join(' · ') || song.alias || ' '}</div>
    </button>
  );
}

function Eq() {
  return <span className="sl-eq"><i /><i /><i /></span>;
}

function MiniBar({ onOpen }: { onOpen: () => void }) {
  const engine = getEngine();
  const s = useSyncExternalStore(engine.subscribe, engine.getState);
  if (!s.current) return null;
  return (
    <div className="sl-mini" onClick={onOpen}>
      <img className="sl-mini-cover" src={api.coverUrl(s.current.id)} alt="" />
      <div className="sl-mini-text">
        <div className="sl-mini-title">{s.current.title}</div>
        <div className="sl-mini-sub">{s.current.artist}</div>
      </div>
      <button className="sl-ctl" onClick={(e) => { e.stopPropagation(); engine.step(-1); }} title="上一首"><Icon name="prev" /></button>
      <button className="sl-ctl sl-play sl-play-sm" onClick={(e) => { e.stopPropagation(); engine.toggle(); }} title={s.playing ? '暂停' : '播放'}>
        <Icon name={s.playing ? 'pause' : 'play'} />
      </button>
      <button className="sl-ctl" onClick={(e) => { e.stopPropagation(); engine.step(1); }} title="下一首"><Icon name="next" /></button>
    </div>
  );
}
