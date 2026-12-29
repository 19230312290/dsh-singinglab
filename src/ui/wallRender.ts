import type { Wallpaper } from '../wallpaper';
import type { WallSettings, WallStatus } from './wallSettings';

export type WallMode = Exclude<WallStatus['mode'], 'loading' | 'default'>;

export function wallOrder(p: Wallpaper): WallMode[] {
  const modes: WallMode[] = [];
  if (p.type === 'scene' && p.pkg) modes.push('scene');
  if (p.type === 'web' && p.web) modes.push('web');
  if (p.video) modes.push('video');
  if (p.preview) modes.push('preview');
  return modes;
}

export interface SceneControls {
  fit: 'cover' | 'contain' | 'stretch';
  fps: number;
  quality: number;
  paused: boolean;
  muted: boolean;
  mouse: boolean;
  reactive: boolean;
  properties: WallSettings['properties'];
}

// Only send supported, declared properties into the renderer. Never send the
// catalogue, resource URLs, library location or any host objects to the frame.
export function controls(s: WallSettings, active: boolean): SceneControls {
  const properties = Object.create(null) as WallSettings['properties'];
  for (const p of s.project?.properties ?? []) {
    if (['__proto__', 'prototype', 'constructor'].includes(p.key)) continue;
    let value = Object.hasOwn(s.properties, p.key) ? s.properties[p.key] : p.value;
    if (p.type === 'color') {
      const hex = /^#[\da-f]{6}$/i.test(String(value)) ? String(value) : String(p.value);
      if (!/^#[\da-f]{6}$/i.test(hex)) continue;
      value = [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16) / 255).join(' ');
    } else if (p.type === 'combo') {
      if (!p.options?.some(o => o.value === value)) value = p.value;
    } else if (p.type === 'slider') {
      if (typeof value !== 'number' || !Number.isFinite(value)) value = p.value;
      value = Math.max(p.min ?? -Infinity, Math.min(p.max ?? Infinity, Number(value)));
    } else if (typeof value !== 'boolean') value = p.value;
    properties[p.key] = value;
  }
  return { fit: s.fit === 'fill' ? 'stretch' : s.fit, fps: s.fps, quality: s.quality,
    paused: !active || s.paused, muted: !active || s.muted || s.paused, mouse: s.mouse,
    reactive: s.reactive && !!s.project?.audio, properties };
}

export function sceneDocument(script: string): string {
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
  const csp = "default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-" + nonce +
    "'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; media-src data: blob:; connect-src data: blob:";
  return '<!doctype html><meta http-equiv="Content-Security-Policy" content="' + csp +
    '"><style>html,body{margin:0;height:100%;overflow:hidden}canvas{display:block}</style><body><script nonce="' +
    nonce + '">' + script.replace(/<\/script/gi, '<\\/script') + '</script></body>';
}

// Only this plugin's controller runs. The server rebuilds the document from a
// whitelist of markup/styles, rejects page scripts and generates the CSP nonce.
export function webDocument(html: string, nonce: string): string {
  if (!/^[a-zA-Z0-9+/_=-]{16,128}$/.test(nonce) || !html.includes('</body>')) throw Error('网页格式不受支持');
  const code = String.raw`
    window.addEventListener('message', async e => {
      if (e.source !== parent || !e.ports.length) return;
      const port = e.ports[0];
      const assets = [...document.querySelectorAll('img,video')];
      const media = assets.filter(el => el.matches('video'));
      // The sanitizer can remove a missing or inaccessible src. A sized box
      // does not prove that the browser has decoded a single pixel.
      const hasSource = el => el.hasAttribute('src') || !!el.querySelector('source[src]');
      const decoded = el => el.matches('img')
        ? el.complete && el.naturalWidth > 0
        : el.readyState >= 2 && el.videoWidth > 0;
      const waitForFrame = el => {
        const image = el.matches('img');
        if (!hasSource(el) || decoded(el) || (image ? el.complete : el.error)) return;
        return new Promise(resolve => {
          const event = image ? 'load' : 'loadeddata';
          const done = () => {
            clearTimeout(timer);
            el.removeEventListener(event, done);
            el.removeEventListener('error', done);
            resolve();
          };
          const timer = setTimeout(done, 5000);
          el.addEventListener(event, done);
          el.addEventListener('error', done);
          if (!image) el.preload = 'auto';
        });
      };
      const animations = document.getAnimations();
      const running = new Set(animations.filter(a => a.playState === 'running'));
      const sync = ({paused}) => {
        for (const a of running) paused ? a.pause() : a.play();
        for (const v of media) {
          if (!hasSource(v)) continue;
          v.muted = true;
          v.loop = true;
          if (paused) v.pause(); else v.play().catch(() => {});
        }
      };
      port.onmessage = event => sync(event.data);
      sync(e.data.settings);
      await Promise.all(assets.map(waitForFrame));
      const shown = el => el.clientWidth && el.clientHeight && getComputedStyle(el).visibility !== 'hidden';
      const playingVideo = media.some(el => shown(el) && decoded(el));
      const visible = [...document.querySelectorAll('body,body *')].some(el => {
        if (el.matches('script,style') || !shown(el)) return false;
        if (el.matches('img,video')) return decoded(el);
        const css = getComputedStyle(el);
        return css.backgroundImage !== 'none' ||
          (css.backgroundColor !== 'rgba(0, 0, 0, 0)' && (!assets.length || running.size)) ||
          [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
      });
      if (!visible) port.postMessage({error:assets.length ? '网页图片或视频未能加载。' : '网页没有可显示的内容。'});
      else requestAnimationFrame(() => requestAnimationFrame(() =>
        port.postMessage({ready:true, note: running.size || playingVideo ? '' : '当前网页未检测到 CSS 动画或视频。'})));
    }, { once: true });
  `;
  const end = html.lastIndexOf('</body>');
  return html.slice(0, end) + '<script nonce="' + nonce + '">' + code + '</script>' + html.slice(end);
}
