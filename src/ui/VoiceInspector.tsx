import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FPS, noteName, type Range, type Note } from '../pitch';
import { decodeLyrics, LYRICS_BYTES } from '../lyricsText';
import { colorFor, importCues, partsIn, patchRange, shortVoice, summarize, timecode, type Shape } from './proTools';
import type { EditData, EditOp, VocalEdit } from './api';
import type { Phrase } from './phrases';
import { Icon } from './icons';

export type Macro = { center: number; drift: number; flatten: number };
export type Preferences = { grid: 'chromatic' | 'major' | 'minor' | 'free'; root: number; follow: boolean;
  wave: boolean; original: boolean; monitor: boolean; macro: Macro; };
export const initialPrefs: Preferences = { grid: 'chromatic', root: 0, follow: true, wave: true, original: true, monitor: true,
  macro: { center: 70, drift: 28, flatten: 0 } };
const prefKey = 'singinglab.pitchDesk.v1';
export function readPrefs(): Preferences {
  const p = { ...initialPrefs, macro: { ...initialPrefs.macro } };
  try {
    const x = JSON.parse(localStorage.getItem(prefKey) || '{}');
    for (const k of ['follow','wave','original','monitor'] as const) if (typeof x[k] === 'boolean') p[k] = x[k];
    if (['chromatic','major','minor','free'].includes(x.grid)) p.grid = x.grid;
    if (Number.isInteger(x.root) && x.root >= 0 && x.root <= 11) p.root = x.root;
    for (const k of ['center','drift','flatten'] as const) if (Number.isInteger(x.macro?.[k]) && x.macro[k] >= 0 && x.macro[k] <= 100) p.macro[k] = x.macro[k];
  } catch { /* 紧缩存储模式仍可在本次使用 */ }
  return p;
}
export function storePrefs(p: Preferences) { try { localStorage.setItem(prefKey, JSON.stringify(p)); } catch { /* 保留本次会话设置 */ } }
type Tab = '人声' | '音高' | '台词' | '设置';
type Props = {
  data: EditData; dryAvailable: boolean; global: string; voices: VocalEdit[]; phrases: Phrase[]; index: number; sel: Range | null;
  notes: Note[]; transpose: number; busy: boolean; rate: number; focus: boolean;
  prefs: Preferences; configure: (p: Preferences) => void; pick: (i: number, play?: boolean) => void;
  apply: (ops: EditOp[], message?: string) => void; preview: (track: 'solo' | 'her' | 'mix' | 'dry') => void;
  changeTune: (m: Macro | null) => void; tune: Macro | null; applyTune: () => void;
  close: () => void; tab: Tab; setTab: (s: Tab) => void;
};
export type InspectorTab = Tab;

function Slider({ name, value, min = 0, max = 100, step = 1, unit = '%', tip, change, live = false, mixed }: {
  name: string; value: number; min?: number; max?: number; step?: number; unit?: string; tip: string;
  change: (v: number) => void; live?: boolean; mixed?: boolean;
}) {
  const [temp, set] = useState<number | null>(null);
  const commit = () => { if (temp !== null && (mixed || temp !== value)) change(temp); set(null); };
  const show = temp ?? value;
  return <label className="sl-param" title={tip}><span>{name}</span>
    <input aria-label={name} type="range" min={min} max={max} step={step} value={show}
      onChange={e => live ? change(+e.target.value) : set(+e.target.value)}
      onPointerUp={commit} onKeyUp={commit} onBlur={commit} onPointerCancel={() => set(null)}
      onDoubleClick={() => { set(null); change(0); }} />
    <output>{mixed && temp === null ? '多值' : (show > 0 && min < 0 ? '+' : '') + show + unit}</output></label>;
}

function ImportLines({ data, apply, phrases, close }: Pick<Props, 'data' | 'apply' | 'phrases' | 'close'>) {
  const [text, setText] = useState('');
  const [offset, setOffset] = useState('0');
  const [cast, setCast] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const draft = useMemo(() => {
    if (!text.trim()) return {};
    try { return { result: importCues(text, Number(offset), Math.min(data.durationSec, data.frames / FPS), data.voices, phrases) }; }
    catch (e) { return { problem: (e as Error).message }; }
  }, [text, offset, data, phrases]);
  const plan = draft.result;
  const applyImport = () => {
    if (!plan) return;
    const batch: EditOp[] = [{ kind: 'cues', a: 0, b: data.frames, lines: plan.lines }];
    if (cast) for (const c of plan.casts) {
      const a = Math.round(c.start * FPS), b = Math.round(c.end * FPS);
      if (b > a) batch.push({ kind: 'vocal', a, b, voiceId: c.voiceId, ...c.settings });
    }
    apply(batch, '已导入 ' + plan.lines.length + ' 句。保存后在本曲修音页保留。');
    close();
  };
  return <div className="sl-pro-shade" onKeyDown={e => { if (e.key === 'Escape') close(); }}>
    <div className="sl-pro-dialog" role="dialog" aria-modal="true" aria-label="导入台词">
      <header><strong>导入台词</strong><button aria-label="关闭导入" onClick={close}><Icon name="close" size={16}/></button></header>
      <p>支持 LRC、SRT、VTT、BCC、纯文本或分唱 CSV。只修改本曲修音时间线。</p>
      <textarea autoFocus value={text} placeholder={'[00:03.40] 第一句台词\n[00:05.61] 第二句台词'} onChange={e => { setText(e.target.value); setError(''); }} />
      <div className="sl-row"><button onClick={() => input.current?.click()}>选择文件</button>
        <input hidden ref={input} type="file" accept=".lrc,.srt,.vtt,.bcc,.json,.txt,.csv" onChange={async e => {
          const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
          try {
            if (file.size > LYRICS_BYTES) throw new Error('请选择 256 KB 内的文件');
            setText(decodeLyrics(new Uint8Array(await file.arrayBuffer()))); setCast(false); setError('');
          } catch (err) { setError((err as Error).message); }
        }}/>
        <label>延后 <input type="number" aria-label="延后秒数" step=".01" min="-600" max="600" value={offset} onChange={e => setOffset(e.target.value)} /> 秒</label>
      </div>
      {plan && <><p>{plan.format === 'TXT' ? '按全曲时长估算，请核对时间' : plan.format} · {plan.lines.length} 句 · 首句 {timecode(Math.round(plan.lines[0].start * FPS))}</p>
        {plan.casts.length > 0 && <label><input type="checkbox" checked={cast} onChange={e => setCast(e.target.checked)} /> 同步 {plan.casts.length} 句主唱，覆盖这些区间原有的人声设置</label>}
        {plan.casts.some(c => c.settings) && <p>同步主唱时也会应用表内的逐句修音参数。</p>}
        {!!plan.duets && <p>{plan.duets} 句有同唱，仅导入主唱。</p>}
        {!!plan.missing.size && <p>未匹配，保留原声部 · {[...plan.missing].join('、')}</p>}</>}
      {(error || draft.problem) && <p role="alert">{error || draft.problem}</p>}
      <div className="sl-row"><button onClick={close}>取消</button><button className="primary" disabled={!plan || !!error || !offset.trim()} onClick={applyImport}>导入到时间线</button></div>
    </div>
  </div>;
}

export function VoiceInspector(p: Props) {
  const { data, global, voices, phrases, index, sel, busy, prefs, configure, tune, tab, setTab } = p;
  const [dialog, show] = useState(false);
  const [query, filter] = useState('');
  const current = phrases[index];
  const [words, setWords] = useState('');
  useEffect(() => setWords(current?.text || ''), [current?.a, current?.text]);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { if (tab === '台词') list.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' }); }, [tab, index]);
  const selected = sel ?? current;
  const segments = selected ? partsIn(selected, voices) : [];
  const setting = segments[0];
  const mixed = (field: keyof Shape) => segments.some(e => e[field] !== setting?.[field]);
  const patch = (change: Shape, msg?: string) => {
    if (!selected) return;
    const next = patchRange(selected, voices, change);
    if (next.length) p.apply(next, msg);
  };
  const voice = data.voices.find(v => v.id === (setting?.voiceId || global));
  const feature = !!data.supportsVocalEdits;
  const m = tune ?? prefs.macro;
  const lineInfo = useMemo(() => phrases.map(q => summarize(q, voices, data.voices, global, data.voiceName || '原角色')), [phrases, voices, global, data]);
  const warning = !feature ? '请重启 DSH NEXT 后使用本版的人声处理。' : undefined;
  const macro = (change: Partial<Macro>) => p.changeTune({ ...m, ...change });
  const single = p.notes.length === 1 ? p.notes[0].midi + p.transpose : null;
  const grid = <div className="sl-row"><label>吸附</label><select aria-label="音高吸附" value={prefs.grid} onChange={e => configure({ ...prefs, grid: e.target.value as Preferences['grid'] })}>
      <option value="chromatic">半音</option><option value="major">大调</option><option value="minor">自然小调</option><option value="free">自由</option></select>
    {['major','minor'].includes(prefs.grid) && <select aria-label="主音" value={prefs.root} onChange={e => configure({ ...prefs, root: +e.target.value })}>
      {Array.from({ length: 12 }, (_, n) => <option value={n} key={n}>{noteName(60+n).slice(0,-1)}</option>)}</select>}</div>;
  return <aside className="sl-inspector" aria-label="选区检查器">
    <nav>{(['人声','音高','台词','设置'] as Tab[]).map(t => <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>{t}</button>)}
      <button title="收起检查器" aria-label="收起检查器" onClick={p.close}><Icon name="close" size={14}/></button></nav>
    {tab !== '设置' && <div className="sl-current">
      <div className="sl-row"><button title="上一句  [" aria-label="上一句" disabled={index <= 0 || busy} onClick={() => p.pick(index-1)}><Icon name="prev" size={14}/></button>
        <button className="sl-current-no" title="选中整句" disabled={!current || busy} onClick={() => p.pick(index)}>第 {index+1} / {phrases.length} 句</button>
        <button title="下一句  ]" aria-label="下一句" disabled={index < 0 || index >= phrases.length-1 || busy} onClick={() => p.pick(index+1)}><Icon name="next" size={14}/></button></div>
      <button className="sl-current-words" title={current?.text || '点此选中整句'} disabled={!current || busy} onClick={() => p.pick(index)}>
        {current?.text || (current ? '人声片段 ' + String(index+1).padStart(2,'0') : '框选一段人声')}</button>
      <small>{selected ? timecode(selected.a) + ' – ' + timecode(selected.b) : '未选择'}{sel && (sel.a !== current?.a || sel.b !== current?.b) ? ' · 选区' : ''}</small>
    </div>}
    {tab === '人声' && <div className="sl-ins-body">
      {warning && <p>{warning}</p>}
      <fieldset disabled={!feature || !selected || busy}>
        <div className="sl-row"><strong>选段角色</strong><button className="sl-text" onClick={() => setTab('台词')}>管理台词</button></div>
        <select className="sl-wide" aria-label="选段角色" value={mixed('voiceId') ? '--mixed' : setting?.voiceId ?? ''} onChange={e => {
          const id = e.target.value || undefined;
          const next = data.voices.find(v => v.id === (id || global));
          patch({ voiceId: id, ...(next && !next.index ? { indexRate: undefined } : {}) }, '已设置选段角色，点击「独听人声」试听。');
        }}>
          {mixed('voiceId') && <option value="--mixed" disabled>多位角色</option>}
          <option value="">跟随全曲 · {shortVoice(data.voices.find(v => v.id === global)?.name || data.voiceName || '原角色')}</option>
          {!mixed('voiceId') && setting?.voiceId && !voice && <option disabled value={setting.voiceId}>原角色已移除</option>}
          {data.voices.map(v => <option key={v.id} value={v.id}>{v.name}{data.voices.some(w => w.id !== v.id && w.name === v.name) ? ' · '+v.id : ''}</option>)}
        </select>
        <div className="sl-presets">{([
          ['补弱字', { level: .72, clarity: .16 }], ['去闷哑', { level: .38, clarity: .72, deEss: .32 }], ['柔齿音', { deEss: .65 }]
        ] as [string, Shape][]).map(([name, edit]) => <button key={name} onClick={() => patch(edit, name + '已应用到选段，可撤销。')}>{name}</button>)}</div>
        <Slider name="增益" value={setting?.gainDb ?? 0} mixed={mixed('gainDb')} min={-12} max={12} step={.5} unit=" dB" tip="相对全曲的选段电平" change={gainDb => patch({ gainDb })}/>
        {([['level','弱字','只托起有声的弱字，保留换气'],['clarity','清晰度','削减低中频浑浊，适量提亮字音'],['deEss','去齿音','只在高频突出时衰减齿音']] as const).map(([k, label, tip]) =>
          <Slider key={k} name={label} mixed={mixed(k)} value={Math.round((setting?.[k] ?? 0)*100)} tip={tip} change={v => patch({ [k]: v/100 })} />)}
        <div className="sl-row sl-rule"><strong>音色检索</strong><button className="sl-text" onClick={() => patch({ indexRate: undefined })}>跟随全曲</button></div>
        {voice?.index && !mixed('voiceId') ? <>
          <select className="sl-wide" aria-label="选段音色检索" value={mixed('indexRate') ? 'many' : setting?.indexRate ?? ''} onChange={e => patch({ indexRate: e.target.value === '' ? undefined : +e.target.value })}>
            {mixed('indexRate') && <option value="many" disabled>多值</option>}<option value="">沿用模型设置{p.focus ? ' · ' + Math.round(p.rate*100) + '%' : ''}</option>
            {[...new Set([0,.36,.6,.75,.85,.95,...(setting?.indexRate == null ? [] : [setting.indexRate])])].map(k => <option key={k} value={k}>{Math.round(k*100)}%{k === .36 ? ' · 轻检索' : k === 0 ? ' · 关闭' : ''}</option>)}
          </select>
          {setting?.indexRate !== undefined && <Slider name="检索率" value={Math.round(setting.indexRate*100)} tip="较低时更接近原唱发音，较高时角色特征更明显" change={v => patch({indexRate:v/100})}/>}
        </> : <p>{mixed('voiceId') ? '选中单一角色后可调检索率。' : '此声音没有可用索引。'}</p>}
        <div className="sl-row sl-bottom"><button disabled={!setting || !segments.some(e => Object.keys(e).length > 3)} onClick={() => selected && p.apply([{kind:'vocal', a:selected.a, b:selected.b}], '已还原选段人声设置。')}>还原人声</button>
          {p.dryAvailable && <button title="听同一选段的原始人声分轨" onClick={() => p.preview('dry')}>原人声</button>}
          <button className="primary" title="只听本句处理后的角色声" onClick={() => p.preview('solo')}>独听人声</button></div>
      </fieldset>
      {!current?.text && <button className="sl-emptycue" onClick={() => setTab('台词')}>按发声自动分句 · 添加台词</button>}
    </div>}
    {tab === '音高' && <div className="sl-ins-body">
      <div className="sl-row"><strong>{single !== null ? noteName(single) + ' · ' + (Math.round(100*(single-Math.round(single))) || 0) + ' 音分' : '已选 ' + p.notes.length + ' 个音符'}</strong></div>
      {grid}
      <fieldset disabled={!sel || !p.notes.length || busy}>
        <div className="sl-row sl-rule"><strong>音高校正</strong><button className="sl-text" onClick={() => macro({center:70,drift:28,flatten:0})}>自然</button></div>
        <Slider live name="音高中心" value={m.center} tip="向最近的半音或所选音阶移动" change={center => macro({center})}/>
        <Slider live name="漂移校正" value={m.drift} tip="减少慢速跑调，保留短促颤音" change={drift => macro({drift})}/>
        <Slider live name="颤音收敛" value={m.flatten} tip="减少快速起伏，100% 会压平颤音" change={flatten => macro({flatten})}/>
        <p>{tune ? '曲线为预览。应用后计为一次修改。' : '移动滑杆预览曲线，确认后再应用。'}</p>
        <div className="sl-row"><button disabled={!tune} onClick={() => p.changeTune(null)}>取消</button>
          <button onClick={() => { if (!tune) p.changeTune(m); setTimeout(() => p.preview('her'),0); }}>试听</button>
          <button className="primary" onClick={p.applyTune}>应用</button></div>
      </fieldset>
      <p>双击对准，Alt 拖动可微调到音分。高低音提示基于默认模型，仅供参考。</p>
    </div>}
    {tab === '台词' && <div className="sl-ins-body sl-lines-body">
      <div className="sl-row"><input type="search" placeholder="搜台词或角色" value={query} onChange={e => filter(e.target.value)} />
        <button disabled={!feature || busy} onClick={() => show(true)}>导入台词</button></div>
      {current && <div className="sl-row"><input aria-label="本句台词" maxLength={2000} placeholder="输入本句台词" value={words} onChange={e => setWords(e.target.value)}/>
        <button disabled={!feature || busy || !words.trim() || words.trim() === current.text} onClick={() => {
          const lines = phrases.map((q,i) => ({ start:q.a/FPS, end:q.b/FPS, text:i===index ? words.trim() : q.text })).filter(l=>l.text);
          p.apply([{ kind:'cues',a:0,b:data.frames,lines }], '已更新本句台词。');
        }}>改词</button></div>}
      <div className="sl-phrase-list" ref={list}>
      {phrases.map((q,i) => {
        const who = lineInfo[i];
        if (query.trim() && !(q.text + who.text).toLowerCase().includes(query.trim().toLowerCase())) return null;
        return <div key={q.a} aria-current={i===index} className="sl-phrase">
          <button disabled={busy} onClick={() => p.pick(i)} title={q.text || '按人声自动分句'}>
            <span>{q.text || '人声片段 ' + (i+1)}</span><small>{timecode(q.a)}　<i style={{ color:colorFor(who.id) }}>{who.text}</i></small></button>
          <button aria-label={'独听第 ' + (i+1) + ' 句'} disabled={busy || !feature} onClick={() => p.pick(i,true)}><Icon name="play" size={14}/></button>
        </div>;
      })}
      </div>
    </div>}
    {tab === '设置' && <div className="sl-ins-body">
      <strong>编辑偏好</strong>{grid}
      {([['follow','播放时跟随光标'],['wave','显示原人声波形'],['original','显示原始音高对照'],['monitor','改音后自动试听']] as const).map(([k,label]) =>
        <label className="sl-pref" key={k}><input type="checkbox" checked={prefs[k]} onChange={e => configure({ ...prefs, [k]:e.target.checked })}/>{label}</label>)}
      <p>此设备会记住偏好和上次应用的校正强度。各句角色与修音记录随歌曲保存。</p>
      <button onClick={() => configure(initialPrefs)}>恢复默认偏好</button>
    </div>}
    {dialog && <ImportLines data={data} phrases={phrases} apply={p.apply} close={() => show(false)}/>}
  </aside>;
}
