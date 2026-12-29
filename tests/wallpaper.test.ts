import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { link, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { registerWallpapers, type Wallpaper } from '../src/wallpaper';

const origin = 'http://localhost';
const base = '/api/dsh-singinglab/';
let temp: string;
const write = async (path: string, value: string | object) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value));
};
const manifest = (dir: string, data: object) => write(join(dir, 'project.json'), data);

function endpoints(roots: string[] = []) {
  const routes = new Map<string, (r: Request) => Promise<Response>>();
  registerWallpapers((path, _methods, f) => { routes.set(path, f); }, join(temp, 'wall-scene.js'), async () => roots);
  const request = (path: string, init?: RequestInit) => {
    const url = new URL(path, origin);
    return routes.get(url.pathname)!(new Request(url, init));
  };
  const scan = async (dir = '') => {
    const res = await request(base + 'wallpapers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dir }) });
    return res.json() as Promise<{ ok: boolean; items: Wallpaper[]; warnings: string[]; error?: string }>;
  };
  return { request, scan };
}

beforeEach(async () => { temp = await mkdtemp(join(await realpath(tmpdir()), 'singinglab-test-')); });
afterEach(async () => { await rm(temp, { recursive: true, force: true }); });

describe('local wallpaper discovery', () => {
  it('works without Steam and reads both libraries, with deduplication and stable IDs', async () => {
    const primary = join(temp, 'steam');
    const other = join(temp, '游戏 库');
    const sub = join('steamapps', 'workshop', 'content', '431960');
    const scene = join(other, sub, '001');
    const video = join(primary, sub, '002');
    const { scan, request } = endpoints([primary]);
    expect((await scan()).items).toEqual([]);
    await write(join(primary, 'steamapps', 'libraryfolders.vdf'), '"libraryfolders" { "0" {"path" ' +
      JSON.stringify(primary) + '} "1" {"path" ' + JSON.stringify(other) + '} }');
    await manifest(scene, { type: 'Scene', file: 'scene.json', title: '夜', general: {
      supportsaudioprocessing: true, properties: {
        a: { type: 'bool', text: '<b>星光</b>', value: true, order: 2 },
        b: { type: 'slider', min: 0, max: 1, fraction: true, value: .6, order: 1 },
        c: { type: 'color', value: '0 0.5 1', order: 3 },
        d: { type: 'combo', options: [{ label: '蓝', value: 1 }, { label: '绿', value: '2' }], value: 1, order: 4 },
        ignored: { type: 'file', value: 'not-provided' }, constructor: { type: 'bool', value: false },
      } } });
    await write(join(scene, 'scene.pkg'), 'pkg');
    await manifest(video, { type: 'video', file: 'clip.MP4', title: '夜', preview: 'thumb.jpg' });
    await write(join(video, 'clip.MP4'), 'video');
    await write(join(video, 'thumb.jpg'), 'preview');
    await manifest(join(primary, sub, '003'), { type: 'application', file: 'app.exe' });
    await write(join(primary, sub, '004', 'project.json'), '{bad');
    const a = await scan(other);
    expect(a.items).toHaveLength(2);
    expect(a.warnings).toHaveLength(1);
    expect(JSON.stringify(a)).not.toContain('not-provided');
    const s = a.items.find(i => i.type === 'scene')!;
    expect(s.audio).toBe(true);
    expect(s.properties).toMatchObject([
      { key: 'b', step: .01, value: .6 }, { label: '星光', value: true },
      { type: 'color', value: '#0080ff' }, { type: 'combo', value: 1 },
    ]);
    expect(await (await request(s.pkg!)).text()).toBe('pkg');
    expect((await (await request(s.project!)).json()).title).toBe('夜');
    const b = await endpoints([primary]).scan();
    expect(a.items.map(x => x.id).sort()).toEqual(b.items.map(x => x.id).sort());
    expect(new Set(a.items.map(i => i.id)).size).toBe(2);
    expect((await request(b.items.find(x => x.type === 'scene')!.pkg!)).status).toBe(404);
    expect((await scan(scene)).items).toHaveLength(2);
    expect((await scan(join(other, sub))).items).toHaveLength(2);
  });

  it('limits Range requests to a registered media file and keeps the other area working after refresh', async () => {
    const { scan, request } = endpoints();
    const dir = join(temp, 'manual');
    await manifest(dir, { type: 'video', file: './movie.webm' });
    await write(join(dir, 'movie.webm'), '123456');
    const [{ video }] = (await scan(dir)).items;
    await scan(join(temp, 'missing'));
    const range = (value: string) => request(video!, { headers: { Range: value } });
    const partial = await range('bytes=1-3');
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe('bytes 1-3/6');
    expect(partial.headers.get('content-type')).toBe('video/webm');
    expect(await partial.text()).toBe('234');
    expect(await (await range('bytes=-2')).text()).toBe('56');
    expect(await (await range('bytes=3-')).text()).toBe('456');
    for (const value of ['bytes=6-', 'bytes=2-1', 'bytes=0-1,3-4', 'bytes=-0']) expect((await range(value)).status).toBe(416);
    expect((await request(video!.replace('part=video', 'part=web'))).status).toBe(404);
    expect((await request(video!.replace('part=video', 'part=__proto__'))).status).toBe(404);
    await rename(join(dir, 'movie.webm'), join(dir, 'removed.webm'));
    expect((await request(video!)).status).toBe(404);
    expect((await scan(dir)).items[0]).toMatchObject({ error: expect.any(String) });
  });

  it('cancels an unfinished video range and handles a subsequent request', async () => {
    const { scan, request } = endpoints();
    await manifest(temp, { type: 'video', file: 'clip.mp4' });
    await write(join(temp, 'clip.mp4'), 'a'.repeat(4 * 1024 * 1024));
    const [{ video }] = (await scan(temp)).items;
    const ctrl = new AbortController();
    const init = { signal: ctrl.signal, headers: { Range: 'bytes=1-' } };
    const first = await request(video!, init);
    const reader = first.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    ctrl.abort();
    await expect(reader.closed).rejects.toThrow();
    expect((await request(video!, init)).status).toBe(408);
    const second = await request(video!);
    await second.body!.cancel();
    expect(await (await request(video!, { headers: { Range: 'bytes=3-4' } })).text()).toBe('aa');
  });

  it('blocks non-local, escaping, linked, executable, malformed and oversized inputs', async () => {
    const { scan, request } = endpoints();
    for (const name of ['..', '\\\\server\\folder', 'https://example.invalid']) expect((await scan(name)).ok).toBe(false);
    for (const headers of [{ 'content-type': 'text/plain' }, { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }]) {
      expect((await request(base + 'wallpapers', { method: 'POST', headers, body: '{}' })).status).toBe(403);
    }
    const dir = join(temp, 'one');
    const outside = join(temp, 'outside');
    await write(join(outside, 'media.mp4'), 'private');
    await mkdir(dir);
    await symlink(outside, join(dir, 'linked'), 'junction');
    await link(join(outside, 'media.mp4'), join(dir, 'hardlink.mp4'));
    await write(join(dir, 'app.exe'), 'no');
    await write(join(dir, 'wide.json'), 'x');
    for (const file of ['..\\outside\\media.mp4', '../outside/media.mp4', 'linked/media.mp4',
      'hardlink.mp4', 'app.exe', 'wide.json', 'C:\\bad.mp4', 'file.mp4:extra.mp4']) {
      await manifest(dir, { type: 'video', file });
      expect((await scan(dir)).items[0]?.video).toBeUndefined();
    }
    await write(join(dir, 'project.json'), ' '.repeat(2 * 1024 * 1024 + 1));
    expect((await scan(dir)).items).toEqual([]);
  });

  it('rechecks directory links after discovery and never substitutes request paths into the player bundle', async () => {
    const { scan, request } = endpoints();
    await manifest(temp, { type: 'video', file: 'assets/movie.mp4' });
    await write(join(temp, 'assets/movie.mp4'), 'one');
    const [{ video }] = (await scan(temp)).items;
    await rename(join(temp, 'assets'), join(temp, 'old'));
    await symlink(join(temp, 'old'), join(temp, 'assets'), 'junction');
    expect((await request(video!)).status).toBe(404);
    expect((await request(base + 'wall-scene')).status).toBe(404);
    await write(join(temp, 'wall-scene.js'), 'fixed');
    expect(await (await request(base + 'wall-scene?file=project.json')).text()).toBe('fixed');
  });
});

describe('isolated web wallpaper', () => {
  it('preserves local CSS animation and media, strips navigation, frames and event handlers', async () => {
    const { scan, request } = endpoints();
    await manifest(temp, { type: 'Web', file: 'www/index.html' });
    await write(join(temp, 'www/index.html'), [
      '<meta http-equiv="refresh" content="0;url=https://example.invalid"><link rel="stylesheet" href="css/main.css">',
      '<body onload="bad()"><iframe src="file:///"></iframe><form><button>Go</button></form>',
      '<div class="cloud" onclick="bad()" style="background:url(https://example.invalid/asset.png)">One &amp; Two</div>',
      '<a href="https://example.invalid/">no links</a><video src="clip.webm"></video><img src="../outside.jpg">',
    ].join(''));
    await write(join(temp, 'www/css/main.css'), '.cloud{background-image:url("../sky.png");animation: drift 1s infinite}@keyframes drift{to{opacity:.5}}');
    await write(join(temp, 'www/sky.png'), 'image');
    await write(join(temp, 'www/clip.webm'), 'clip');
    const [{ web }] = (await scan(temp)).items;
    const { ok, html, nonce } = await (await request(web!)).json();
    expect(ok).toBe(true);
    expect(html).toContain("script-src 'nonce-" + nonce + "'");
    expect(html).toContain("default-src 'none'");
    expect(html).toContain('data:image/png;base64,');
    expect(html).toContain('data:video/webm;base64,');
    expect(html).toContain('@keyframes drift');
    expect(html).not.toMatch(/iframe|<script|onload|onclick|<form|refresh|bad\(\)|file:|https?:/i);
    expect((await (await request(web!)).json()).nonce).not.toBe(nonce);
  });

  it('declines project scripts and keeps video and image fallbacks independently addressable', async () => {
    await manifest(temp, { type: 'web', file: 'index.html', preview: 'thumb.jpg' });
    await write(join(temp, 'index.html'), '<div>safe?</div><script src="app.js"></script>');
    await write(join(temp, 'thumb.jpg'), 'image');
    await write(join(temp, 'pv.webm'), 'fallback');
    const { scan, request } = endpoints();
    const [item] = (await scan(temp)).items;
    const reply = await request(item.web!);
    expect(reply.status).toBe(422);
    expect((await reply.json()).error).toMatch(/脚本/);
    expect(await (await request(item.video!)).text()).toBe('fallback');
    expect(await (await request(item.preview!)).text()).toBe('image');
  });
});
