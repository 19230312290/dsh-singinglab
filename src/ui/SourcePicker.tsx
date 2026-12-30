import React, { useEffect, useRef, useState } from 'react';
import { invalidSource, looksLikeSource, searchUrl, videoSource, videoUrl, type VideoSource } from '../videoSource';
import { api, type Hit } from './api';
import { desktopBrowser, openSearchGuest, type GuestState } from './biliGuest';

/** 个别输入法会先结束组词，再派发用于选词的那次 Enter。 */
export function useSearchKeys(submit: () => void) {
  const composing = useRef(false);
  const end = useRef(-Infinity);
  return {
    onCompositionStart: () => { composing.current = true; },
    onCompositionEnd: (event: React.CompositionEvent) => { composing.current = false; end.current = event.timeStamp; },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key !== 'Enter' || event.repeat || composing.current || event.nativeEvent.isComposing ||
          event.nativeEvent.keyCode === 229 || event.timeStamp - end.current < 35) return;
      event.preventDefault();
      submit();
    },
  };
}

export type SourceChoice = { kind: 'keyword' | 'link'; text: string; preview?: boolean };

function useDialog() {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return ref;
}

export function SourceDialog({ choice, close, search, select, onLocal }: {
  choice: SourceChoice; close: () => void; search: (text: string) => void; select: (hit: Hit) => void; onLocal?: () => void;
}) {
  const ref = useDialog();
  const [kind, setKind] = useState(choice.kind);
  const [link, setLink] = useState(choice.kind === 'link' ? choice.text : '');
  const [keyword, setKeyword] = useState(choice.kind === 'keyword' ? choice.text : '');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const input = kind === 'link' ? link : keyword;
  const reset = () => { request.current++; setLoading(false); setError(''); };
  const submit = async () => {
    const text = input.trim();
    if (!text || loading) return;
    if (kind === 'keyword' && !looksLikeSource(text)) return search(text);
    if (kind === 'keyword') { setKind('link'); setLink(text); }
    const source = videoSource(text);
    if (!source) return setError(invalidSource);
    const id = ++request.current;
    setLoading(true);
    setError('');
    try {
      const { hits } = await api.search(videoUrl(source));
      if (request.current !== id) return;
      if (!hits[0]?.parts?.length || hits[0].bvid !== source.bvid || hits[0].page !== (source.page ?? 1)) {
        throw new Error('读不到分 P 信息，请检查插件服务是否已更新。');
      }
      select(hits[0]);
    } catch (err) {
      if (request.current === id) setError((err as Error).message);
    } finally {
      if (request.current === id) setLoading(false);
    }
  };
  useEffect(() => {
    if (choice.preview) void submit();
    return () => { request.current++; };
  }, []);
  const keys = useSearchKeys(() => void submit());
  return <dialog ref={ref} className="sl-modal-card sl-source-dialog" aria-label="学新歌"
    onCancel={e => { e.preventDefault(); close(); }} onKeyDown={e => e.stopPropagation()}>
    <div className="sl-modal-title">学新歌</div>
    <div className="sl-seg sl-source-kinds">
      <button aria-pressed={kind === 'keyword'} className={kind === 'keyword' ? 'is-on' : ''}
        onClick={() => { reset(); setKind('keyword'); }}>B 站找歌</button>
      <button aria-pressed={kind === 'link'} className={kind === 'link' ? 'is-on' : ''}
        onClick={() => { reset(); setKind('link'); }}>粘贴链接</button>
      {onLocal && <button onClick={onLocal}>本地 MP4</button>}
    </div>
    <label className="sl-field">
      <input key={kind} aria-label={kind === 'link' ? '视频链接或 BV 号' : 'B 站关键词'} autoFocus value={input}
        placeholder={kind === 'link' ? '粘贴完整视频网址或 BV 号' : '输入歌名、歌词或 UP 主'} {...keys}
        onChange={e => { reset(); (kind === 'link' ? setLink : setKeyword)(e.target.value); }} />
    </label>
    <div className="sl-modal-sub">{kind === 'link' ? '多 P 视频可以在下一步选集。' : '找到视频后，再选角色和学歌参数。'}</div>
    {error && <div className="sl-save-error" role="alert">{error}</div>}
    <div className="sl-modal-actions">
      <button className="sl-btn" onClick={close}>取消</button>
      <button className="sl-btn sl-btn-primary" disabled={!input.trim() || loading} onClick={() => void submit()}>
        {loading ? '正在读取…' : error ? '重试' : kind === 'link' ? '预览视频' : '搜索'}
      </button>
    </div>
  </dialog>;
}

export function WebSearch({ query, paste }: { query: string; paste: (text?: string) => void }) {
  const url = searchUrl(query);
  const [bridge] = useState(desktopBrowser);
  const [open, setOpen] = useState(false);
  if (!bridge) return <a className="sl-btn" href={url} target="_blank" rel="noopener noreferrer">去 B 站网页搜 ↗</a>;
  return <>
    <button className="sl-btn" onClick={() => setOpen(true)}>去 B 站网页搜</button>
    {open && <SearchBrowser bridge={bridge} url={url} close={() => setOpen(false)}
      paste={text => { setOpen(false); paste(text); }} />}
  </>;
}

function SearchBrowser({ bridge, url, close, paste }: {
  bridge: NonNullable<ReturnType<typeof desktopBrowser>>; url: string; close: () => void; paste: (text?: string) => void;
}) {
  const ref = useDialog();
  const host = useRef<HTMLDivElement>(null);
  const guest = useRef<ReturnType<typeof openSearchGuest>>();
  const [state, setState] = useState<GuestState>('loading');
  const [source, setSource] = useState<VideoSource | null>(null);
  useEffect(() => {
    guest.current = openSearchGuest(bridge, host.current!, url, setState, setSource);
    return guest.current.close;
  }, [bridge, url]);
  return <dialog className="sl-bili-dialog" ref={ref} aria-label="B 站网页找歌"
    onCancel={e => { e.preventDefault(); close(); }} onKeyDown={e => e.stopPropagation()}>
    <header>
      <strong>网页找歌</strong>
      <span>{state === 'failed' ? '网页加载失败，请用浏览器打开并粘贴视频链接。'
        : source ? source.bvid + ' · P' + (source.page ?? 1)
        : '请先打开视频详情。若点不开，请用浏览器打开并粘贴链接。'}</span>
      <a href={url} target="_blank" rel="noopener noreferrer">用浏览器打开 ↗</a>
      <button onClick={() => paste()}>粘贴链接</button>
      <button disabled={!source || state !== 'ready'} onClick={() => {
        const selected = guest.current?.selected();
        if (selected) paste(videoUrl(selected));
        else setSource(null);
      }}>学习当前视频</button>
      <button onClick={close}>返回</button>
    </header>
    <div ref={host} className="sl-bili-guest" />
  </dialog>;
}
