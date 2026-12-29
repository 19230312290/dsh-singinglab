import React, { useEffect, useRef, useState } from 'react';
import type { Wallpaper, WallpaperProperty } from '../wallpaper';
import { Icon } from './icons';
import { defaults, pickWall, ranges, type WallArea, type WallCatalogue, type WallChoice, type WallPair, type WallStatus } from './wallSettings';

const names = { hero: '首页横幅', player: '播放页' };
const modes = { loading: '正在加载', default: '内置背景', preview: '静态预览图', scene: '实时场景', video: '循环视频', web: '沙箱网页' };
const kinds = { scene: 'Scene', web: 'Web', video: 'Video' };
const tabs = ['壁纸库', '构图与色彩', '播放与互动', '作者选项'] as const;
interface Props {
  failure: string;
  initial: WallArea;
  visible: WallArea;
  pair: WallPair;
  scans: Map<string, WallCatalogue & { busy?: boolean; error?: string }>;
  reports: Partial<Record<WallArea, WallStatus & { id: string }>>;
  update: (pair: WallPair) => void;
  close: (apply: boolean) => Promise<void>;
  scan: (dir: string) => void;
}

export function WallPanel({ failure, initial, visible, pair, scans, reports, update, close, scan }: Props) {
  const [area, setArea] = useState(initial);
  const [both, setBoth] = useState(false);
  const [fold, setFold] = useState(false);
  const [tab, setTab] = useState<typeof tabs[number]>('壁纸库');
  const [query, setQuery] = useState('');
  const [source, setSource] = useState(pair[initial].dir);
  const [input, setInput] = useState(source);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const choice = pair[area];
  const current = scans.get(choice.dir);
  const list = scans.get(source);
  const project = current?.items.find(item => item.id === choice.id);
  const report = reports[area];
  const status = report?.id === choice.id ? report : undefined;
  const patch = (partial: Partial<WallChoice>) => update({ ...pair, [area]: { ...choice, ...partial } });
  const pick = (id: string) => update(pickWall(pair, area, both, id, source));
  const selectArea = (key: WallArea) => {
    setArea(key);
    const dir = pair[key].dir;
    setInput(dir); setSource(dir);
    if (!scans.has(dir)) scan(dir);
  };
  const refresh = () => {
    const dir = input.trim().replace(/^"(.+)"$/, '$1');
    setInput(dir); setSource(dir); scan(dir);
  };
  const matches = list?.items.filter(p => (p.title + ' ' + p.type).toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);
  const finish = async (save: boolean) => {
    if (saving) return;
    setSaving(true);
    try { await close(save); }
    catch (e) { setError((e as Error).message); setSaving(false); }
  };
  const missing = choice.id && !project && current && !current.busy;
  const actual = status ? modes[status.mode] : !choice.id || missing ? modes.default :
    area !== visible ? '到该页面后播放' : area === 'player' ? '当前画面优先，返回场景后播放' : '等待横幅显示';
  return <aside role="dialog" aria-label="场景设置" ref={ref} tabIndex={-1}
    className={'sl-wall-panel' + (fold ? ' is-fold' : '')}
    onKeyDown={e => {
      if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.preventDefault(); finish(false); }
      e.stopPropagation();
    }}>
    <fieldset disabled={saving}>
    <header>
      <Icon name="scene" size={19} /><strong>场景设置</strong>
      <button onClick={() => setFold(!fold)}>{fold ? '展开' : '收起预览'}</button>
      <button aria-label="关闭并撤销" onClick={() => finish(false)}><Icon name="close" size={17} /></button>
    </header>
    {!fold && <>
      <div className="sl-wall-top">
        <div className="sl-wall-row">
          {(['hero', 'player'] as const).map(key => <button key={key} aria-pressed={area === key}
            onClick={() => selectArea(key)}>{names[key]}</button>)}
          <label><input type="checkbox" checked={both} onChange={e => {
            setBoth(e.target.checked);
            if (e.target.checked && choice.id) update(pickWall(pair, area, true, choice.id, choice.dir));
          }} />两处共用</label>
        </div>
        {both && <p>共用壁纸，构图和效果只调整{names[area]}。</p>}
        <div className="sl-wall-info" aria-live="polite"><strong title={project?.title}>{project?.title || (choice.id ? '已选壁纸' : '跟随昼夜主题')}</strong>
          <span>{project && kinds[project.type] + ' · '}{actual}</span></div>
        {missing && <p role="alert">原壁纸已移动或无法访问，已显示内置背景。检查目录后点刷新。</p>}
        {(status?.error || project?.error) && <p role="alert">{status?.error || project?.error}</p>}
        {(failure || error) && <p role="alert">{failure || error}</p>}
        <nav>{tabs.map(item => <button key={item} aria-pressed={item === tab} onClick={() => setTab(item)}>{item}</button>)}</nav>
      </div>
      <div className="sl-wall-body" key={tab}>
        {tab === '壁纸库' ? <>
          <div className="sl-wall-row">
            <input type="search" placeholder="搜索标题或类型" aria-label="搜索壁纸" value={query} onChange={e => setQuery(e.target.value)} />
            <button disabled={list?.busy} onClick={refresh}>{list?.busy ? '查找中…' : '刷新'}</button>
          </div>
          <details open={!list?.busy && !list?.items.length || undefined}>
            <summary>指定目录 · {source ? '已添加本机目录' : '自动查找 Steam 订阅'}</summary>
            <div className="sl-wall-row"><input type="text" aria-label="壁纸目录" placeholder="粘贴项目或壁纸文件夹路径" value={input}
              onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) refresh(); }} />
              <button onClick={refresh}>读取</button></div>
            <p>留空后点读取，可返回 Steam 壁纸库。只读取本机资源。</p>
          </details>
          {list?.error && <p role="alert">{list.error}</p>}
          {list?.warnings.length ? <details><summary>{list.warnings.length} 条扫描提示</summary>{list.warnings.map((s, i) => <p key={i}>{s}</p>)}</details> : null}
          {!list?.busy && !matches?.length && <p>{query ? '没有匹配项，试试其他关键词。' : '尚未找到壁纸。可以指定目录，也可以继续使用默认背景。'}</p>}
          <div className="sl-wall-grid">{matches?.map(p =>
            <button key={p.id} title={p.title} aria-pressed={choice.id === p.id} onClick={() => pick(p.id)}>
              <div>{p.preview ? <img loading="lazy" src={p.preview} alt="" onError={e => { e.currentTarget.hidden = true; }} /> : <Icon name="scene" size={24} />}
                <span>{kinds[p.type]}</span></div><strong>{p.title}</strong>
            </button>)}</div>
        </> : !project ? <p>请先从壁纸库选一张壁纸。</p> :
          <Controls tab={tab} project={project} choice={choice} patch={patch} status={status} />}
      </div>
      <footer><button onClick={() => pick('')}>恢复默认背景</button>
        <button disabled={!project} onClick={() => patch(defaults(choice.id, choice.dir))}>重置参数</button>
        <button onClick={() => finish(false)}>取消</button>
        <button disabled={!!failure || saving} className="sl-wall-apply" onClick={() => finish(true)}>{saving ? '保存中…' : '应用'}</button>
      </footer>
    </>}
    </fieldset>
  </aside>;
}

const sliders = { zoom: '缩放', x: '水平偏移', y: '垂直偏移', brightness: '亮度', contrast: '对比度', saturation: '饱和度', blur: '模糊', mask: '遮罩', sensitivity: '灵敏度' };
function Controls({ tab, choice, patch, project, status }: {
  tab: string; choice: WallChoice; patch: (p: Partial<WallChoice>) => void; project: Wallpaper; status?: WallStatus;
}) {
  const mode = status && status.mode !== 'loading' ? status.mode : project.type;
  const scene = mode === 'scene';
  const slider = (k: keyof typeof ranges) => {
    const [min, max, step] = ranges[k];
    return <label key={k} className="sl-wall-range">{sliders[k]}
      <input type="range" min={min} max={max} step={step} value={choice[k]} onChange={e => patch({ [k]: e.target.valueAsNumber })} />
      <output>{Math.round(choice[k] * (step === 1 ? 1 : 100))}{k === 'blur' ? 'px' : '%'}</output></label>;
  };
  const toggle = (key: 'paused' | 'muted' | 'mouse' | 'parallax' | 'reactive', text: string, enabled: boolean) =>
    <label className="sl-wall-line">{text}<input type="checkbox" disabled={!enabled} checked={choice[key]} onChange={e => patch({ [key]: e.target.checked })} /></label>;
  if (mode === 'default') return <p>当前使用内置背景。请换一张可用的壁纸。</p>;
  if (tab === '构图与色彩') return <>
    <div className="sl-wall-row">{(['cover', 'contain', 'fill'] as const).map((fit, i) =>
      <button key={fit} aria-pressed={choice.fit === fit} onClick={() => patch({ fit })}>{['填充', '适应', '拉伸'][i]}</button>)}</div>
    {(Object.keys(sliders) as (keyof typeof sliders)[]).filter(k => k !== 'sensitivity').map(slider)}
  </>;
  if (tab === '作者选项') return scene && project.properties.length ?
    <>{project.properties.map(p => <Author key={p.key} p={p} value={choice.properties[p.key] ?? p.value}
      change={v => patch({ properties: { ...choice.properties, [p.key]: v } })} />)}</> :
    <p>{scene ? '作者没有提供可调参数。' : '只有正在实时渲染的场景可以应用作者选项。'}</p>;
  return <>
    {toggle('paused', '暂停壁纸', mode !== 'preview')}
    {toggle('muted', '壁纸静音', scene || mode === 'video')}
    <label className="sl-wall-line">帧率上限<select value={choice.fps} disabled={!scene} onChange={e => patch({ fps: Number(e.target.value) })}>
      {[15, 24, 30, 60].map(n => <option key={n} value={n}>{n} fps</option>)}</select></label>
    <label className="sl-wall-line">渲染质量<select value={choice.quality} disabled={!scene} onChange={e => patch({ quality: Number(e.target.value) })}>
      {[.5, .75, 1].map((n, i) => <option key={n} value={n}>{['节能', '均衡', '清晰'][i]}</option>)}</select></label>
    {toggle('mouse', '跟随鼠标', scene)}
    {toggle('parallax', '视差', scene)}
    {toggle('reactive', '音乐响应', scene && !!project.audio)}
    {scene && project.audio && choice.reactive && slider('sensitivity')}
    <p>{scene ? (project.audio ? '频谱来自当前歌曲，音乐响应效果由壁纸作者决定。' : '此场景未声明音乐响应。鼠标和视差效果取决于作者设计。')
      : mode === 'preview' ? '静态预览图只能调整构图和色彩。' : '帧率、渲染质量与互动选项仅用于实时场景。网页仅播放隔离的本地画面，声音关闭。'}</p>
  </>;
}

function Author({ p, value, change }: { p: WallpaperProperty; value: WallpaperProperty['value']; change: (v: WallpaperProperty['value']) => void }) {
  return <label className="sl-wall-line"><span>{p.label}</span>
    {p.type === 'bool' ? <input type="checkbox" checked={!!value} onChange={e => change(e.target.checked)} /> :
      p.type === 'color' ? <input type="color" value={String(value)} onChange={e => change(e.target.value)} /> :
      p.type === 'slider' ? <><input type="range" min={p.min} max={p.max} step={p.step ?? 1} value={Number(value)}
        onChange={e => change(e.target.valueAsNumber)} /><output>{value}</output></> :
        <select value={String(value)} onChange={e => change(p.options?.[e.target.selectedIndex]?.value ?? e.target.value)}>
          {p.options?.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>}
  </label>;
}
