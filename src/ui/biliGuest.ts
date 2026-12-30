import { videoSource, type VideoSource } from '../videoSource';

// 与 DSH NEXT 的 Sidebar Browser 使用相同的隔离页面接口。旧宿主没有该能力。
export interface BrowserBridge {
  acquire(workspace: string): Promise<{ lease: string; partition: string }>;
  release(lease: string): Promise<void>;
}

export function desktopBrowser(): BrowserBridge | undefined {
  const host = (globalThis as typeof globalThis & {
    dshDesktop?: { protocolVersion: number; browser?: BrowserBridge };
  }).dshDesktop;
  const browser = host?.protocolVersion === 1 ? host.browser : undefined;
  if (typeof browser?.acquire === 'function' && typeof browser.release === 'function') return browser;
}

type Guest = HTMLElement & {
  loadURL(url: string): Promise<void>;
  setAudioMuted(muted: boolean): void;
};
export type MVGuest = Guest & {
  getURL(): string;
  executeJavaScript(script: string): Promise<unknown>;
  insertCSS(css: string): Promise<string>;
};
export type GuestState = 'loading' | 'ready' | 'failed';

/** 互动页只使用宿主提供的静音和导航能力，账号操作由用户在原站进行。 */
export function openBiliGuest(
  bridge: BrowserBridge, host: HTMLElement, url: string, status: (s: GuestState) => void,
) {
  return mountGuest(bridge, host, url, status);
}

export function openMVGuest(
  bridge: BrowserBridge, host: HTMLElement, url: string, failed: () => void, onReady: (view: MVGuest) => void,
) {
  return mountGuest(bridge, host, url, state => { if (state === 'failed') failed(); }, onReady);
}

/** 只从地址栏识别视频，不读取网页内容或登录数据，也不为外部页面启用弹窗。 */
export function openSearchGuest(
  bridge: BrowserBridge, host: HTMLElement, url: string, status: (s: GuestState) => void,
  onChange: (source: VideoSource | null) => void,
) {
  let current: (() => VideoSource | null) | undefined;
  const close = mountGuest(bridge, host, url, status, undefined, (view, signal) => {
    current = () => {
      if (signal.aborted) return null;
      try { return videoSource(view.getURL()); } catch { return null; }
    };
    const update = () => onChange(current!());
    view.addEventListener('did-navigate', update, { signal });
    view.addEventListener('did-navigate-in-page', update, { signal });
    update();
  });
  return { close, selected: () => current?.() ?? null };
}

function mountGuest(
  bridge: BrowserBridge, host: HTMLElement, url: string, status: (s: GuestState) => void,
  onPlayer?: (view: MVGuest) => void,
  onSearch?: (view: Pick<MVGuest, 'getURL' | 'addEventListener'>, signal: AbortSignal) => void,
) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let lease: string | undefined;
  let guest: Guest | undefined;
  const release = (id: string) => { void bridge.release(id).catch(() => {}); };
  const dispose = () => {
    if (signal.aborted) return;
    lifetime.abort();
    clearTimeout(timer);
    guest?.remove();
    if (lease) release(lease);
  };
  const fail = () => {
    if (signal.aborted) return;
    dispose();
    status('failed');
  };
  const timer = setTimeout(fail, 25000);
  const start = async () => {
    const target = new URL(url);
    if (target.username || target.password) return fail();
    if (onPlayer) {
      if (target.origin !== 'https://player.bilibili.com' || target.pathname !== '/player.html' ||
          !/^BV[0-9a-zA-Z]{10}$/.test(target.searchParams.get('bvid') ?? '')) return fail();
    } else if (onSearch) {
      if (target.origin !== 'https://search.bilibili.com' || target.pathname !== '/video' ||
          !target.searchParams.get('keyword')?.trim()) return fail();
    } else if (target.origin !== 'https://www.bilibili.com' ||
        !/^\/video\/BV[0-9a-zA-Z]{10}\/$/.test(target.pathname)) return fail();
    const reservation = await bridge.acquire(onPlayer ? 'dsh-singinglab:mv' : onSearch ? 'dsh-singinglab:search' : 'dsh-singinglab:bili');
    if (signal.aborted) return release(reservation.lease);
    lease = reservation.lease;
    const view = guest = document.createElement('webview') as Guest;
    view.setAttribute('aria-label', onPlayer ? 'B 站静音 MV' : onSearch ? 'B 站视频搜索' : 'B 站原视频互动页');
    if (onPlayer) view.tabIndex = -1;
    view.setAttribute('name', lease);
    view.setAttribute('partition', reservation.partition);
    view.setAttribute('src', 'about:blank#' + lease);
    // 等宿主批准并挂载空白页后再导航，不能直接用外站地址初始化 webview。
    let initialized = false;
    const ready = () => {
      if (signal.aborted || initialized) return;
      initialized = true;
      clearTimeout(timer);
      if (onPlayer) onPlayer(view as MVGuest);
      if (onSearch) onSearch(view as MVGuest, signal);
      status('ready');
    };
    view.addEventListener('dom-ready', () => {
      // 不等视频、图片等所有子资源加载完，避免已能互动时还触发超时。
      view.addEventListener('dom-ready', ready, { once: true, signal });
      void Promise.resolve().then(() => {
        if (signal.aborted) return;
        view.setAudioMuted(true);
        return view.loadURL(url);
      }).then(ready).catch(err => { if (err?.code !== 'ERR_ABORTED') fail(); });
    }, { once: true, signal });
    view.addEventListener('did-fail-load', event => {
      const e = event as Event & { isMainFrame: boolean; errorCode: number };
      if (e.isMainFrame && e.errorCode !== -3) fail();
    }, { signal });
    view.addEventListener('render-process-gone', fail, { signal });
    view.addEventListener('destroyed', fail, { signal });
    host.append(view);
  };
  void start().catch(fail);
  return dispose;
}
