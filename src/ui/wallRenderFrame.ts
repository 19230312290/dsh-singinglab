import { controls, sceneDocument, webDocument } from './wallRender';
import type { WallSettings } from './wallSettings';

export interface WallFrame {
  port: MessagePort;
  dispose: () => void;
}

async function load(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal, credentials: 'same-origin', redirect: 'error' });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw Error(error?.error || '壁纸资源加载失败，请刷新后重试。');
  }
  return response;
}

// Neither the documents nor the packages are evaluated in the app's origin.
// All script text for Scene comes from one fixed, plugin-owned build asset.
export async function createWallFrame(
  host: HTMLElement, mode: 'web' | 'scene', settings: () => WallSettings, active: () => boolean,
  signal: AbortSignal, ready: (note?: string) => void, fail: (reason: string) => void,
): Promise<WallFrame> {
  const p = settings().project!;
  let source: string;
  let pkg: ArrayBuffer | undefined;
  let meta: unknown;
  if (mode === 'scene') {
    const [code, bytes, project] = await Promise.all([
      load('/api/dsh-singinglab/wall-scene', signal).then(r => r.text()),
      load(p.pkg!, signal).then(r => r.arrayBuffer()),
      p.project ? load(p.project, signal).then(r => r.json()) : null,
    ]);
    source = sceneDocument(code);
    pkg = bytes;
    meta = project;
  } else {
    const reply = await (await load(p.web!, signal)).json();
    if (!reply.ok) throw Error(reply.error || '网页安全检查失败');
    source = webDocument(reply.html, reply.nonce);
  }
  signal.throwIfAborted();
  const frame = document.createElement('iframe');
  frame.sandbox.add('allow-scripts');
  frame.allow = "camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; " +
    "clipboard-read 'none'; clipboard-write 'none'; fullscreen 'none'; payment 'none'; usb 'none'";
  frame.title = mode === 'scene' ? '实时场景' : '隔离网页壁纸';
  frame.tabIndex = -1;
  frame.referrerPolicy = 'no-referrer';
  frame.style.cssText = 'width:100%;height:100%;border:0;display:block;pointer-events:none';
  const { port1: port, port2 } = new MessageChannel();
  port.onmessage = ({ data }) => {
    if (signal.aborted) return;
    if (data.error) fail(String(data.error));
    else if (data.ready) ready(data.note);
  };
  frame.addEventListener('load', () => {
    if (signal.aborted) return;
    frame.contentWindow?.postMessage({ settings: controls(settings(), active()), pkg, meta }, '*',
      pkg ? [port2, pkg] : [port2]);
  }, { once: true });
  const dispose = () => {
    port.close();
    port2.close();
    frame.remove();
  };
  signal.addEventListener('abort', dispose, { once: true });
  frame.srcdoc = source;
  host.replaceChildren(frame);
  return { port, dispose };
}
