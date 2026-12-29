import { describe, expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import type { Wallpaper } from '../src/wallpaper';
import { controls, sceneDocument, wallOrder, webDocument } from '../src/ui/wallRender';
import { defaults } from '../src/ui/wallSettings';

const scene: Wallpaper = {
  id: 'scene-1', type: 'scene', title: 'Scene', pkg: '/local/pkg', project: '/local/project', audio: true,
  properties: [
    { key: 'tint', label: 'Color', type: 'color', value: '#ff0000' },
    { key: 'amount', label: 'Amount', type: 'slider', value: 2, min: 0, max: 5 },
    { key: 'wind', label: 'Wind', type: 'bool', value: false },
    { key: 'mode', label: 'Mode', type: 'combo', value: 'day', options: [{ value: 'day', label: 'Day' }] },
  ],
};

describe('wallpaper rendering', () => {
  it('uses only declared candidates and does not call a still preview live', () => {
    const full = { ...scene, preview: '/preview', video: '/video', web: '/web' };
    expect(wallOrder(full)).toEqual(['scene', 'video', 'preview']);
    expect(wallOrder({ ...full, type: 'web' })).toEqual(['web', 'video', 'preview']);
    expect(wallOrder({ ...full, type: 'video' })).toEqual(['video', 'preview']);
    expect(wallOrder({ ...full, pkg: undefined, video: undefined })).toEqual(['preview']);
    expect(wallOrder({ ...scene, pkg: undefined })).toEqual([]);
  });

  it('forwards safe controls without catalogue data and keeps the audio off when hidden or paused', () => {
    const settings = { ...defaults('secret', 'private-library'), project: scene, muted: false, reactive: true,
      properties: { tint: '#00ff00', wind: true, mode: 'missing', amount: 200, other: 'untrusted' } };
    const out = controls(settings, true);
    expect(out.properties).toEqual({ tint: '0 1 0', amount: 5, wind: true, mode: 'day' });
    expect(out).toMatchObject({ paused: false, muted: false, reactive: true });
    expect(JSON.stringify(out)).not.toMatch(/secret|private-library|local\/pkg|untrusted/);
    expect(controls(settings, false)).toMatchObject({ paused: true, muted: true });
    expect(controls({ ...settings, paused: true }, true)).toMatchObject({ paused: true, muted: true });
    expect(controls({ ...settings, project: { ...scene, audio: false } }, true).reactive).toBe(false);
  });

  it('returns author defaults on reset and maps the fill option to WebWallGL stretch', () => {
    const current = controls({ ...defaults(), project: scene, fit: 'fill' }, true);
    expect(current.properties).toEqual({ tint: '1 0 0', amount: 2, wind: false, mode: 'day' });
    expect(current).toMatchObject({ fit: 'stretch', muted: true, fps: 30 });
  });

  it('uses an isolated, non-eval script policy and a unique nonce per scene', () => {
    const doc = sceneDocument('const x = "</script><i>";');
    expect(doc).toContain("default-src 'none'");
    expect(doc).not.toMatch(/unsafe-eval|allow-same-origin|https?:/);
    const nonce = doc.match(/script-src 'nonce-([a-f0-9]+)'/)?.[1];
    expect(nonce).toHaveLength(32);
    expect(doc).toContain('nonce="' + nonce + '"');
    expect(doc.match(/<\/script>/g)).toHaveLength(1);
    expect(sceneDocument('')).not.toContain(nonce!);
  });

  it('inserts the trusted playback hook only with a well-formed server nonce', () => {
    const html = '<html><body>Local</body></html>';
    const nonce = 'xd9eMD8/Euc+MlkSrZni1QsG';
    expect(webDocument(html, nonce)).toContain('Local<script nonce="' + nonce + '">');
    expect(() => webDocument(html, '"><img src=x>')).toThrow();
    expect(() => webDocument('<p>missing body', nonce)).toThrow();
  });

  it('requires a decoded image or first video frame on a media-only page', async () => {
    // Execute only the plugin's own controller, with a fixed, empty HTML fixture.
    const doc = webDocument('<html><body></body></html>', '0123456789abcdef');
    const code = doc.match(/<script nonce="[^"]+">([\s\S]+)<\/script>/)![1];
    const check = async (tag: string, props: object, source = true) => {
      const node = {
        matches: (selector: string) => selector.split(',').includes(tag),
        hasAttribute: () => source, querySelector: () => null,
        clientWidth: 640, clientHeight: 360, pause() {}, ...props,
      };
      const parent = {};
      let receive!: (e: unknown) => Promise<void>;
      let result!: { ready?: boolean; error?: string; note?: string };
      const paints: Array<() => void> = [];
      runInNewContext(code, {
        requestAnimationFrame: (fn: () => void) => paints.push(fn),
        parent, window: { addEventListener: (_: string, fn: typeof receive) => { receive = fn; } },
        document: { querySelectorAll: () => [node], getAnimations: () => [] },
        getComputedStyle: () => ({ visibility: 'visible' }), clearTimeout, setTimeout,
      });
      await receive({ source: parent, ports: [{ postMessage: (v: typeof result) => { result = v; } }],
        data: { settings: { paused: true } } });
      if (paints.length) {
        expect(result).toBeUndefined();
        paints.shift()!();
        expect(result).toBeUndefined();
        paints.shift()!();
      }
      return result;
    };
    expect((await check('video', {}, false)).error).toMatch(/未能加载/);
    expect((await check('video', { error: {} })).ready).toBeUndefined();
    expect((await check('img', { complete: true, naturalWidth: 0 })).ready).toBeUndefined();
    expect(await check('img', { complete: true, naturalWidth: 32 })).toMatchObject({ ready: true, note: expect.any(String) });
    expect(await check('video', { readyState: 2, videoWidth: 640 })).toMatchObject({ ready: true, note: '' });
    expect(await check('video', {
      readyState: 1, videoWidth: 0,
      addEventListener(name: string, fn: () => void) {
        if (name === 'loadeddata') queueMicrotask(() => { Object.assign(this, { readyState: 2, videoWidth: 80 }); fn(); });
      },
      removeEventListener() {},
    })).toMatchObject({ ready: true, note: '' });
  });
});
