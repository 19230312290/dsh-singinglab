// 与 DSH NEXT 的 Sidebar Browser 使用相同的隔离页面接口。旧宿主没有该能力。
interface BrowserBridge {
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

type Guest = HTMLElement & { loadURL(url: string): Promise<void> };
export type GuestState = 'loading' | 'ready' | 'failed';

/** 单独的会话分区。由宿主管理登录，插件不接触 Cookie，不为网页开放弹窗或脚本接口。 */
export function openBiliGuest(
  bridge: BrowserBridge, host: HTMLElement, url: string, status: (s: GuestState) => void,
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
    if (target.origin !== 'https://www.bilibili.com' || target.username || target.password ||
        !/^\/video\/BV[0-9a-zA-Z]{10}\/$/.test(target.pathname)) return fail();
    const reservation = await bridge.acquire('dsh-singinglab:bili');
    if (signal.aborted) return release(reservation.lease);
    lease = reservation.lease;
    const view = guest = document.createElement('webview') as Guest;
    view.setAttribute('aria-label', 'B 站原视频互动页');
    view.setAttribute('name', lease);
    view.setAttribute('partition', reservation.partition);
    view.setAttribute('src', 'about:blank#' + lease);
    // 等宿主批准并挂载空白页后再导航，不能直接用外站地址初始化 webview。
    const ready = () => {
      if (signal.aborted) return;
      clearTimeout(timer);
      status('ready');
    };
    view.addEventListener('dom-ready', () => {
      // 不等视频、图片等所有子资源加载完，避免已能互动时还触发超时。
      view.addEventListener('dom-ready', ready, { once: true, signal });
      void Promise.resolve().then(() => {
        if (!signal.aborted) return view.loadURL(url);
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
