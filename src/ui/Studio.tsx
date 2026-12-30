/**
 * 学歌设置（歌库页右上角「学歌设置」打开的抽屉）。
 * 默认只看到一件事：准备好了没有。没准备好就一个大按钮「一键准备」，缺的东西自己补，不用选。
 * 唯一要用户给的是她的声音（RVC 模型）：拖进来就行。
 * 配方、模型货架收在「高级」里，给愿意折腾的人。
 */

import { configured, preference, remember } from './studioPrefs';
import React, { useEffect, useRef, useState } from 'react';
import { getEngine } from './engine';
import { Icon } from './icons';

const BASE = '/api/dsh-singinglab';
const post = (p: string, body: unknown) => fetch(`${BASE}/${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());

interface StudioState {
  mode: 'recipe' | 'manual';
  ready: boolean;
  needs: Array<{ kind: string; id?: string; name: string; bytes?: number }>;
  preparing: boolean;
  prepareError: string | null;
  env: { ready: boolean; steps: Array<{ id: string; name: string; state: string; detail?: string; sec?: number }>; gpu: { name: string; memoryMB: number } | null };
  recipe: { id: string; name: string; use: Record<string, unknown> };
  recipes: Array<{ id: string; name: string; note: string }>;
  steps: Array<{ id: string; name: string; optional?: boolean; patch?: boolean; why?: string }>;
  models: Array<{ id: string; step: string; name: string; note: string; license: string; installed: boolean; bytes: number; downloading?: { done: number; total: number }; error?: string }>;
  voices: Array<{ id: string; name: string; index: boolean }>;
  voice: string | null;
  voiceFocus: boolean;
  preciseSeparation: boolean;
  focusRate: number;
  mirror: boolean;
}

export const strengths = [[.75, '自然'], [.85, '均衡'], [.95, '更像角色']] as const;

const gb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);

export function StudioPanel({ open, onClose, manual }: { open: boolean; manual: boolean; onClose: () => void }) {
  const [s, setS] = useState<StudioState | null>(null);
  const [auto, setAuto] = useState(() => preference('auto'));
  const [step, setStep] = useState(-1);
  const panel = useRef<HTMLDivElement>(null);
  const checked = useRef(false);
  useEffect(() => {
    if (!open) { checked.current = false; setStep(-1); return; }
    if (!manual || checked.current) return;
    remember('home');
    if (!s || preference('guide')) return;
    checked.current = true;
    if (configured(s, getEngine().state.songs.length)) remember('guide');
    else setStep(0);
  }, [s, open, manual]);
  useEffect(() => {
    if (step < 0) return;
    const target = step === 0 ? '.sl-voices' : step === 1 ? '.sl-voice-settings' : '.sl-studio-head';
    panel.current?.querySelector(target)?.scrollIntoView({ block: 'center' });
  }, [step]);
  const finish = () => { remember('guide'); setStep(-1); };
  const [advanced, setAdvanced] = useState(false);
  const [msg, setMsg] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(0);
  const pending = useRef(false);

  const load = async () => {
    if (pending.current) return;
    const seq = ++request.current;
    try {
      const r = await fetch(`${BASE}/studio`, { cache: 'no-store' }).then((x) => x.json());
      if (!r.ok) throw new Error('设置读取失败');
      if (seq === request.current) {
        setS(r);
        setError(prev => prev === '设置暂时读不到，正在重试' ? '' : prev);
      }
    } catch { if (seq === request.current) setError('设置暂时读不到，正在重试'); }
  };
  useEffect(() => {
    if (!open) return;
    void load();
    const timer = window.setInterval(load, s?.preparing ? 1000 : 3000);
    return () => { clearInterval(timer); ++request.current; };
  }, [open, s?.preparing]);

  // 禁止旧轮询结果盖掉刚确认的选择。关闭窗口后请求仍完成，结果也在播放器中提示。
  const change = async (action: () => Promise<void>, message: string) => {
    if (pending.current) return;
    ++request.current;
    pending.current = true;
    setError(''); setMsg(''); setSaving(true);
    try {
      await action();
      setMsg(message);
      getEngine().notify(message);
    } catch (err) {
      const message = '未能保存，' + (err as Error).message;
      setError(message);
      getEngine().notify(message);
    } finally {
      pending.current = false;
      await load();
      setSaving(false);
    }
  };
  const update = (patch: Partial<StudioState>, message: string) => change(async () => {
    const r = await post('settings', patch);
    if (!r.ok || !Object.entries(patch).every(([k, v]) => r.settings?.[k] === v)) throw new Error(r.error || '请稍后再试');
    setS(prev => prev && { ...prev, ...patch });
  }, message);
  const useVoice = async (id: string) => {
    const r = await post('voice-use', { id });
    if (!r.ok || r.voice !== id) throw new Error(r.error || '角色选择失败');
  };
  const current = s?.voices.find(v => v.id === s.voice);
  const split = !!s?.recipe.use.karaoke;
  const precision = !split ? '当前配方跳过分离' : s?.preciseSeparation ? '精细分离已开启' : '精细分离已关闭';
  const close = () => { setMsg(''); setError(''); onClose(); };
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); close(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  const downloading = s?.models.filter((m) => m.downloading) ?? [];
  const needBytes = (s?.needs ?? []).reduce((sum, n) => sum + (n.bytes ?? 0), 0);

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    const models = [...files].filter(f => /\.pth$/i.test(f.name));
    const indexes = [...files].filter(f => /\.index$/i.test(f.name));
    if (models.length !== 1 || indexes.length > 1) { setError('一次选一个角色的 .pth，配套的 .index 可以一起选'); return; }
    const [pth] = models, [idx] = indexes;
    const up = async (file: File, kind: string, id?: string) => {
      const path = `${BASE}/voice?kind=${kind}&name=${encodeURIComponent(file.name)}${id ? '&id=' + encodeURIComponent(id) : ''}`;
      const r = await fetch(path, { method: 'POST', body: file }).then(x => x.json());
      if (!r.ok) throw new Error(file.name + ' ' + (r.error ?? '导入失败'));
      return r.id;
    };
    await change(async () => {
      const id = await up(pth, 'model');
      if (idx) await up(idx, 'index', id);
      await useVoice(id);
    }, '已导入并选用 ' + pth.name.replace(/\.pth$/i, ''));
  };

  return (
    <div className="sl-modal sl-studio-wrap" onClick={close}>
      <div ref={panel} className="sl-studio" data-guide={step} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="学歌设置">
        <div className="sl-studio-head">
          <div>
            <div className="sl-studio-title">学歌设置</div>
            <div className="sl-studio-sub">{s ? (s.mode === 'manual' ? '正在使用自定义配置文件' : s.ready ? '新歌和重学时使用，已排队的歌保持原设置。' : '完成准备后就能学歌') : '正在读取设置…'}</div>
          </div>
          <button className="sl-ctl sl-small" onClick={close} aria-label="关闭学歌设置"><Icon name="close" size={18} /></button>
        </div>
        <div className="sl-studio-entry">
          <label><input type="checkbox" checked={auto} onChange={e => {
            setAuto(e.target.checked);
            if (!remember('auto', e.target.checked)) setError('无法保存到本机，这个选择只在本次使用期间有效。');
          }} />进入唱歌页时自动打开学歌设置</label>
          {s?.mode === 'recipe' && step < 0 && <button onClick={() => setStep(0)}>重新查看引导</button>}
        </div>
        {step >= 0 && <aside className="sl-first-tip sl-guide">
          <span aria-live="polite"><strong>{step + 1} / 3　{['选择或导入演唱角色', '按需调整音色与主唱分离', '关闭后到「学新歌」选择来源'][step]}</strong>
          <small>{step === 0 ? (s?.voices.length ? '选一个默认角色，每首歌开学前还可以换。' : '点「导入角色」选择 .pth，配套的 .index 可以一起选。')
            : step === 1 ? '设置会自动保存，只对新任务生效。已排队的歌不变。' : '选好来源后还可以改歌名和角色，确认后才开始学。'}</small></span>
          {step < 2 ? <button onClick={() => setStep(step + 1)}>下一步</button> : <button onClick={finish}>完成</button>}
          <button onClick={finish}>跳过</button>
        </aside>}
        {error && <div role="alert" className="sl-save-error">{error}</div>}

        {s && s.mode === 'recipe' ? (
          <>
            {!s.ready ? (
              <section className="sl-studio-card sl-studio-main">
                <div className="sl-studio-need">
                  {s.needs.map((n) => <div key={n.kind + (n.id ?? '')} className="sl-need"><span className={`sl-dot is-${n.kind}`} />{n.name}{n.bytes ? <em>{gb(n.bytes)}</em> : null}</div>)}
                </div>
                {s.needs.some((n) => n.kind !== 'voice') ? (
                  <button className="sl-btn sl-btn-primary sl-big" disabled={s.preparing} onClick={() => { void post('prepare', {}); setTimeout(load, 500); }}>
                    {s.preparing ? '正在准备……（可以关掉这里，后台继续）' : `一键准备（约 ${gb(needBytes)}，装在插件自己的目录里）`}
                  </button>
                ) : null}
                {s.prepareError ? <div className="sl-studio-err">没装成：{s.prepareError}。网络不好时再点一次会接着装。</div> : null}
                {s.preparing || s.env.steps.some((x) => x.state !== 'pending') ? (
                  <div className="sl-steps">
                    {s.env.steps.map((x) => (
                      <div key={x.id} className={`sl-step is-${x.state}`}>
                        <span className="sl-step-dot" />{x.name}
                        {x.detail ? <span className="sl-step-detail">{x.detail}</span> : null}
                      </div>
                    ))}
                    {downloading.map((m) => (
                      <div key={m.id} className="sl-step is-running">
                        <span className="sl-step-dot" />下载 {m.name}
                        <span className="sl-step-detail">{gb(m.downloading!.done)} / {gb(m.downloading!.total)}</span>
                        <div className="sl-job-bar"><i style={{ width: `${(m.downloading!.done / Math.max(1, m.downloading!.total)) * 100}%` }} /></div>
                      </div>
                    ))}
                  </div>
                ) : null}
                {!s.mirror && s.needs.some((n) => n.kind === 'model') ? <div className="sl-studio-hint">国内模型镜像还没配置：部分模型要从 Hugging Face 下，国内网络可能下不动。已经有这些模型的话，可以在「高级 → 从电脑里已有的文件导入」。</div> : null}
              </section>
            ) : null}

            <section className="sl-studio-card">
              <div className="sl-studio-h sl-voice-heading">默认演唱角色
                <span>{current ? '已选 ' + current.name : '请选择声音'}</span>
              </div>
              <div className="sl-voices">
                {s.voices.map(v => <button key={v.id} disabled={saving} aria-pressed={v.id === s.voice}
                  className={`sl-voice ${v.id === s.voice ? 'is-on' : ''}`}
                  onClick={() => void change(() => useVoice(v.id), '已保存 · ' + v.name)}>
                  {v.id === s.voice && '✓ '}{v.name}
                </button>)}
                <label className="sl-drop" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); void upload(e.dataTransfer.files); }}>
                  <input aria-label="导入角色" disabled={saving} type="file" multiple accept=".pth,.index" onChange={e => { void upload(e.target.files); e.target.value = ''; }} />
                  ＋ 导入角色
                </label>
              </div>
              <div className="sl-studio-sub">{current ? current.index ? '已配对声音索引，可调节音色强度。' : '只有声音模型。导入配套的 .index 后可加强音色。' : '选择或拖入一个角色的 .pth 文件，可附带同一角色的 .index。'}</div>
            </section>
            <section className="sl-studio-card sl-voice-settings">
              <label className="sl-preference">
                <span><strong>突出角色音色</strong><small>去掉原唱和声，让所选的声音更清楚。</small></span>
                <span className="sl-switch"><input aria-label="突出角色音色" disabled={saving} type="checkbox" checked={s.voiceFocus}
                  onChange={e => void update({ voiceFocus: e.target.checked }, e.target.checked ? '已保存 · 突出角色音色' : '已保存 · 保留原唱和声')} /><i/></span>
              </label>
              {current?.index && s.voiceFocus && <div className="sl-strength">
                <div className="sl-seg">{strengths.map(([value, label]) =>
                  <button key={value} disabled={saving} className={s.focusRate === value ? 'is-on' : ''} aria-pressed={s.focusRate === value}
                    onClick={() => void update({ focusRate: value }, '已保存 · ' + label)}>{label}</button>)}</div>
                <small>{s.focusRate >= .95 ? '更贴近角色，咬字可能变闷。' : s.focusRate <= .75 ? '保留更多原唱的发音细节。' : '兼顾角色音色和咬字。'}</small>
              </div>}
              <label className="sl-preference">
                <span><strong>精细分离主唱和和声</strong><em>{!split ? '已跳过' : s.preciseSeparation ? '已开启' : '已关闭'}</em>
                  <small>{split ? '和声多时分得更细，学歌会久一些。纯清唱自动跳过。' : '当前配方不拆和声。切回推荐配方会沿用上次的开关。'}</small>
                </span>
                <span className="sl-switch"><input type="checkbox" aria-label="精细分离主唱和和声" checked={s.preciseSeparation} disabled={saving || !split}
                  onChange={e => void update({ preciseSeparation: e.target.checked }, '已保存 · 精细分离' + (e.target.checked ? '已开启' : '已关闭'))}/><i/></span>
              </label>
            </section>
            <div className="sl-saved-caption" role="status">{saving ? '正在写入设置…' : (msg && split ? msg : precision) + ' · 更改自动保存，关闭窗口后仍有效'}</div>
            <button className="sl-adv-toggle" onClick={() => setAdvanced((v) => !v)}>{advanced ? '收起高级设置' : '高级设置：配方、模型货架'}</button>
            {advanced ? <Advanced s={s} reload={load} /> : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

function Advanced({ s, reload }: { s: StudioState; reload: () => void }) {
  const [dir, setDir] = useState('');
  const [note, setNote] = useState('');
  const use = s.recipe.use as Record<string, unknown>;
  const setCustom = (patch: Record<string, unknown>) => void post('recipe', { id: 'custom', custom: { ...use, ...patch } }).then(reload);
  return (
    <>
      <section className="sl-studio-card">
        <div className="sl-studio-h">配方</div>
        <div className="sl-seg sl-recipes">
          {s.recipes.map((r) => <button key={r.id} className={s.recipe.id === r.id ? 'is-on' : ''} onClick={() => void post('recipe', { id: r.id }).then(reload)} title={r.note}>{r.name}</button>)}
          <button className={s.recipe.id === 'custom' ? 'is-on' : ''} onClick={() => setCustom({})}>自定义</button>
        </div>
        <div className="sl-studio-sub">{s.recipes.find((r) => r.id === s.recipe.id)?.note ?? '每一步自己选。'}</div>
        <div className="sl-chain">
          {s.steps.map((st, i) => {
            const options = s.models.filter((m) => m.step === st.id);
            const val = use[st.id];
            return (
              <div key={st.id} className="sl-link">
                <span className="sl-link-n">{i + 1}</span>
                <span className="sl-link-name">{st.name}{st.patch ? <em className="sl-patch">补丁</em> : null}</span>
                <span className="sl-link-ctl">
                  {st.id === 'pitch' ? (
                    <label className="sl-switch"><input type="checkbox" checked={!!val} onChange={(e) => setCustom({ pitch: e.target.checked })} /><i /></label>
                  ) : st.id === 'key' ? (
                    <select value={typeof val === 'number' ? 'fixed' : String(val)} onChange={(e) => setCustom({ key: e.target.value === 'fixed' ? 0 : e.target.value })}>
                      <option value="auto">自动挑她舒服的调</option>
                      <option value="none">不移调</option>
                      <option value="fixed">自己定</option>
                    </select>
                  ) : options.length ? (
                    <select value={val ? String(val) : ''} onChange={(e) => setCustom({ [st.id]: e.target.value || null })}>
                      {st.optional ? <option value="">关掉</option> : null}
                      {options.map((m) => <option key={m.id} value={m.id}>{m.name}{m.installed ? '' : `（要下 ${gb(m.bytes)}）`}</option>)}
                    </select>
                  ) : <span className="sl-link-fixed">{st.id === 'convert' ? 'RVC' : '—'}</span>}
                </span>
                {st.why ? <span className="sl-link-why">{st.why}</span> : null}
              </div>
            );
          })}
        </div>
      </section>
      <section className="sl-studio-card">
        <div className="sl-studio-h">模型货架</div>
        {s.models.map((m) => (
          <div key={m.id} className="sl-shelf-row">
            <div className="sl-shelf-text">
              <div className="sl-shelf-name">{m.name} <em>{gb(m.bytes)}</em></div>
              <div className="sl-shelf-note">{m.note} · {m.license}</div>
              {m.error ? <div className="sl-studio-err">{m.error}</div> : null}
            </div>
            {m.installed ? <span className="sl-shelf-ok">已下好</span>
              : m.downloading ? <span className="sl-shelf-ok">{Math.round((m.downloading.done / Math.max(1, m.downloading.total)) * 100)}%</span>
                : <button className="sl-btn" onClick={() => void post('model', { id: m.id }).then(reload)}>下载</button>}
          </div>
        ))}
        <div className="sl-import">
          <input value={dir} onChange={(e) => setDir(e.target.value)} placeholder="电脑里已经有这些模型？填文件夹路径，按文件名和校验自动认" />
          <button className="sl-btn" onClick={async () => { setNote('在找……'); const r = await post('import', { dirs: [dir] }); setNote(r.ok ? (r.imported.length ? `导入了 ${r.imported.length} 个` : '没找到对得上的文件') : r.error); reload(); }}>导入</button>
        </div>
        {note ? <div className="sl-studio-sub">{note}</div> : null}
      </section>
    </>
  );
}

/** 学歌没准备好时，点「学这首」弹出来的提示：一键准备 */
export function useLearnReady(): boolean {
  const engine = getEngine();
  return !engine.state.learnMissing;
}
