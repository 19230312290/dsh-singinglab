import React, { useEffect, useRef, useState } from 'react';
import { desktopBrowser, openBiliGuest, type GuestState } from './biliGuest';
import { Icon } from './icons';

export function BiliInteraction({ url, close }: { url: string; close: () => void }) {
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
      <strong>B 站互动</strong>
      <span>{bridge ? '请在下方登录 B 站后点赞、发弹幕。这里和系统浏览器分开登录。'
        : '请在下方登录 B 站。若页面受限，可自行在浏览器打开。'}</span>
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
