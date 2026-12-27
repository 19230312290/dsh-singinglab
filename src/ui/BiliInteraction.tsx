import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getEngine } from './engine';
import { desktopBrowser, openBiliGuest, type GuestState } from './biliGuest';
import { Icon } from './icons';

const guides = {
  '去点赞': '点原视频下方的赞，确认后才会点赞。',
  '评论': '在视频下方的评论区查看或发表评论。',
  '发弹幕': '在原视频下方输入弹幕，确认时间后点发送。',
  '更多': '在原视频页关注 UP 主、收藏或投币。',
  'B 站互动': '在原视频页登录后即可互动。',
};
export type InteractionAction = keyof typeof guides;

export function BiliInteraction({ url, action, close }: { url: string; action: InteractionAction; close: () => void }) {
  const engine = getEngine();
  const playing = useSyncExternalStore(engine.subscribe, () => engine.state.playing);
  const ref = useRef<HTMLDialogElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const [bridge] = useState(desktopBrowser);
  const [status, setStatus] = useState<GuestState>('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (!bridge || !host.current) return;
    setStatus('loading');
    return openBiliGuest(bridge, host.current, url, setStatus);
  }, [bridge, url, attempt]);
  return <dialog className="sl-bili-dialog" aria-label="B 站互动" ref={ref}
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); close(); }}>
    <header>
      <strong>{action}</strong>
      <span>{guides[action]}{bridge ? '原视频已静音。' : '若页面受限，可在浏览器打开。'}</span>
      <button onClick={() => engine.toggle()}><Icon name={playing ? 'pause' : 'play'} size={16} />{playing ? '暂停翻唱' : '播放翻唱'}</button>
      {!bridge && <a href={url} target="_blank" rel="noopener noreferrer">在浏览器打开 ↗</a>}
      <button onClick={close}><Icon name="close" size={16} />返回翻唱</button>
    </header>
    {bridge ? <>
      {status === 'loading' && <div className="sl-bili-status" role="status">正在载入 B 站原视频…</div>}
      {status === 'failed' && <div className="sl-bili-status" role="alert">
        互动页没能载入，请检查网络后重试。
        <button onClick={() => setAttempt(n => n + 1)}>重新载入</button>
      </div>}
      <div className="sl-bili-guest" ref={host} />
    </> : <iframe src={url} title="B 站原视频互动页" sandbox="allow-scripts allow-same-origin allow-forms"
      referrerPolicy="strict-origin-when-cross-origin" />}
  </dialog>;
}
