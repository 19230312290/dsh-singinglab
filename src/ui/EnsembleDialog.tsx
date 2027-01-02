import React, { useEffect, useRef, useState } from 'react';
import { api, type EnsembleList, type SongSummary, type Take } from './api';
import { getEngine } from './engine';

const stamp = (name: string) => name.replace(/^SingingLab-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-.+$/, '$1/$2/$3 $4:$5:$6');

export function EnsembleDialog({ song, onClose }: { song: SongSummary; onClose: () => void }) {
  const engine = getEngine();
  const box = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<EnsembleList>();
  const [preview, setPreview] = useState<{ url: string; name: string }>();
  const [error, warn] = useState('');
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(true);
  const [uncertain, setUncertain] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    const el = box.current!;
    el.showModal();
    engine.holdEnsemble(true);
    void refresh();
    return () => { seq.current++; el.close(); engine.holdEnsemble(false); };
  }, [song.id]);

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);

  async function refresh(action: 'list' | 'open' | 'link' | 'preview' = 'list', take?: Take) {
    const token = ++seq.current;
    const current = () => token === seq.current;
    setBusy(true);
    warn('');
    setPreview(undefined);
    try {
      if (action === 'preview' && take) {
        const blob = await api.ensemblePreview(song.id, take);
        if (current()) setPreview({ url: URL.createObjectURL(blob), name: take.name });
        return;
      }
      if (action === 'link' && take) {
        const next = await api.ensembleList(song.id, take);
        if (current()) setData(next);
        return;
      }
      let state = action === 'open' ? await engine.launchEnsemble(song.id) : await api.ensembleStatus(song.id);
      while (current() && state.running) {
        engine.setEnsembleActive(true);
        setRunning(true);
        await new Promise(done => setTimeout(done, 900));
        if (!current()) return;
        state = await api.ensembleStatus(song.id);
      }
      if (!current()) return;
      setUncertain(false);
      engine.setEnsembleActive(false);
      setRunning(false);
      if (state.error) warn(state.error);
      const next = await api.ensembleList(song.id);
      if (current()) setData(next);
    } catch (e) {
      if (current()) {
        setRunning(false);
        if (engine.state.ensembleActive) setUncertain(true);
        warn((e as Error).message);
      }
    } finally { if (current()) setBusy(false); }
  }

  return <dialog ref={box} className="sl-modal-card sl-ensemble" aria-labelledby="sl-ensemble-title"
    onCancel={e => { e.preventDefault(); onClose(); }}>
    <div className="sl-modal-sub">多人演唱 · {song.voice || '歌库版本'}</div>
    <h2 id="sl-ensemble-title">{song.title}</h2>
    <div className="sl-ensemble-intro">
      {uncertain ? '连接暂时中断。请重新检查工作室状态后再试听。'
        : running ? '工作室已启动。编辑并导出后，点「返回歌库」选择成品。'
        : data?.exists ? '继续上次分工，所有导出都单独保留。关联成品不会替换单人版。'
        : '复制人声和伴奏，按歌词分给两位角色。没有歌词时先用一轨，之后可以自由分配。'}
    </div>
    {error && <p role="alert">{error}</p>}
    {!running && !uncertain && data?.results.length ? <>
      <h3>选择成品</h3>
      {data.results.map(item => <div className="sl-ensemble-result" key={item.name}>
        <div>{stamp(item.name)}<div className="sl-modal-sub">{item.dry ? '干声' : '带效果'} · {item.seconds.toFixed(1)} 秒 · {item.hash.slice(0, 6)}</div></div>
        <button className="sl-btn" disabled={busy} onClick={() => refresh('preview', item)}>试听</button>
        <button className="sl-btn" disabled={busy || item.name === data.linked} onClick={() => refresh('link', item)}>
          {item.name === data.linked ? '已关联' : '关联这版'}</button>
        {preview?.name === item.name && <audio src={preview.url} controls autoPlay aria-label="成品试听" />}
      </div>)}
    </> : null}
    {!!data?.skipped && <p>有 {data.skipped} 条导出或关联记录未通过检查，已跳过。</p>}
    <div className="sl-modal-actions">
      <button className="sl-btn" onClick={onClose}>关闭</button>
      {error && <button className="sl-btn" disabled={busy} onClick={() => refresh()}>重新检查</button>}
      <button className="sl-btn sl-btn-primary" disabled={busy || uncertain} onClick={() => refresh('open')}>
        {running ? '等待工作室返回' : busy ? '正在检查…' : data?.exists ? '继续编辑' : error && !data ? '尝试打开工程' : '新建多人副本'}
      </button>
    </div>
  </dialog>;
}
