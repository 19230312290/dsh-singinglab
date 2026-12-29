/** Endpoint capabilities refer only to manifest assets seen during discovery.
 * No route accepts an arbitrary filename to open, and no project is launched. */
import { execFile } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { opendir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, parse, resolve } from 'node:path';
import { promisify } from 'node:util';
import { directory, exists, imageType, localPath, mediaResponse, MiB, readResource, videoType } from './wallpaperFiles';
import { webDocument } from './wallpaperWeb';

export interface WallpaperProperty {
  key: string; label: string; type: 'bool' | 'slider' | 'color' | 'combo'; value: boolean | number | string;
  min?: number; max?: number; step?: number; options?: { label: string; value: string | number }[];
}
export interface Wallpaper {
  id: string; title: string; type: 'video' | 'scene' | 'web';
  preview?: string; video?: string; pkg?: string; web?: string; project?: string;
  properties: WallpaperProperty[]; error?: string; audio?: boolean;
}
type FileSlot = 'preview' | 'video' | 'pkg' | 'web' | 'project';
type Asset = { name: string; mime: string };
type Entry = { root: string; assets: Map<string, Asset> };
type Route = (path: string, methods: string[], fetch: (r: Request) => Promise<Response>) => void;
const base = '/api/dsh-singinglab/';
const limits = { preview: 16 * MiB, video: 4096 * MiB, pkg: 512 * MiB, web: 16 * MiB, project: 2 * MiB };
const workshop = (lib: string) => join(lib, 'steamapps', 'workshop', 'content', '431960');
const keyOf = (root: string) => process.platform === 'win32' ? root.toLowerCase() : root;
const text = (s: unknown) => typeof s === 'string' ? s.replace(/<[^<>]{0,256}>/g, '').trim().slice(0, 160) : '';
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function property(key: string, p: Record<string, unknown>): WallpaperProperty | undefined {
  if (!key || key.length > 128 || key in Object.prototype || key === 'prototype') return;
  const label = text(p.text) || key;
  const { type, value, min, max } = p;
  if (type === 'bool' && typeof value === 'boolean') return { key, label, type, value };
  if (type === 'slider' && typeof min === 'number' && typeof max === 'number' && typeof value === 'number' &&
    [min, max, value, max - min].every(Number.isFinite) && min < max) {
    const step = typeof p.step === 'number' && p.step > 0 && Number.isFinite(p.step)
      ? p.step : p.fraction || max - min < 1 ? (max - min) / 100 : 1;
    return { key, label, type, min, max, step, value: Math.min(max, Math.max(min, value)) };
  }
  if (type === 'color' && typeof value === 'string') {
    const rgb = value.trim().split(/\s+/).map(Number);
    if (rgb.length !== 3 || !rgb.every(Number.isFinite)) return;
    const color = '#' + rgb.map(c => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('');
    return { key, label, type, value: color };
  }
  if (type === 'combo' && Array.isArray(p.options)) {
    const options: NonNullable<WallpaperProperty['options']> = [];
    for (const x of p.options.slice(0, 128)) {
      const o = object(x);
      if (typeof o.value === 'number' && Number.isFinite(o.value) || typeof o.value === 'string' && o.value.length <= 256)
        options.push({ label: text(o.label) || String(o.value), value: o.value });
    }
    if (options.length) return { key, label, type, options, value: (options.find(x => x.value === value) ?? options[0]).value };
  }
}

async function steamRoots() {
  const home = homedir();
  const candidates = [process.env.STEAM_PATH, join(home, '.local', 'share', 'Steam'), join(home, 'Library', 'Application Support', 'Steam')];
  if (process.platform === 'win32') {
    for (const key of ['ProgramFiles(x86)', 'ProgramFiles']) {
      if (process.env[key]) candidates.push(join(process.env[key], 'Steam'));
    }
    // Only a fixed registry query. No argument comes from a request or project.
    try {
      const exe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
      const out = await promisify(execFile)(exe, ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'],
        { windowsHide: true, timeout: 2500 });
      candidates.push(out.stdout.match(/REG_SZ\s+(.+)/)?.[1].trim());
    } catch { /* Portable and non-Windows installations can still be selected manually. */ }
  }
  return candidates.filter((s): s is string => !!s && localPath(s));
}

export async function steamWorkshops(roots: string[]) {
  const libs = new Set(roots.filter(localPath));
  for (const root of [...libs]) {
    try {
      const vdf = (await readResource(root, 'steamapps/libraryfolders.vdf', 2 * MiB)).toString('utf8');
      for (const match of vdf.matchAll(/"path"\s*"([^"]+)"/gi)) {
        const lib = match[1].replaceAll('\\\\', '\\');
        if (localPath(lib) && libs.size < 64) libs.add(lib);
      }
    } catch { /* A workshop may exist without a library index. */ }
  }
  return [...libs].map(workshop);
}

async function readProject(root: string, entries: Map<string, Entry>, sessionKey: Buffer) {
  const bytes = await readResource(root, 'project.json', limits.project);
  const data = object(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')));
  const type = text(data.type).toLowerCase();
  if (type !== 'video' && type !== 'scene' && type !== 'web') return;
  const id = createHash('sha256').update(keyOf(root)).digest('hex').slice(0, 32);
  const title = text(data.title) || basename(root);
  const general = object(data.general);
  const props = Object.entries(object(general.properties))
    .map(([key, obj]) => ({ key, p: object(obj) }))
    .sort((a, b) => Number(a.p.order ?? 0) - Number(b.p.order ?? 0))
    .map(({ key, p }) => property(key, p)).filter((v): v is WallpaperProperty => !!v).slice(0, 256);
  const wall: Wallpaper = { id, title, type, properties: props, audio: general.supportsaudioprocessing === true };
  const assets = new Map<string, Asset>();
  const token = createHmac('sha256', sessionKey).update(id).update(bytes).digest('hex');
  const add = async (slot: FileSlot, name: string, mime?: string) => {
    if (!mime || !name || !(await exists(root, name, limits[slot]))) return;
    assets.set(slot, { name, mime });
    wall[slot] = base + 'wall-resource?token=' + token + '&part=' + slot;
  };
  const preview = typeof data.preview === 'string' ? data.preview : '';
  const file = typeof data.file === 'string' ? data.file : '';
  await add('preview', preview, imageType(preview));
  if (type === 'video') await add('video', file, videoType(file));
  if (type === 'scene') {
    await add('project', 'project.json', 'application/json');
    await add('pkg', 'scene.pkg', 'application/octet-stream');
  }
  if (type === 'web' && /\.html?$/i.test(file)) await add('web', file, 'text/html');
  if (type !== 'video') {
    const files = await opendir(root);
    let count = 0;
    for await (const item of files) {
      if (++count > 512) break;
      if (item.isFile() && videoType(item.name)) {
        await add('video', item.name, videoType(item.name));
        if (wall.video) break;
      }
    }
  }
  if (!(type === 'video' ? wall.video : type === 'scene' ? wall.pkg : wall.web))
    wall.error = '主文件不存在、过大或格式不支持。';
  entries.set(token, { root, assets });
  return wall;
}

const unavailable = () => Response.json({ ok: false, error: '壁纸资源不可用，请刷新后重试。' }, { status: 404 });

export function registerWallpapers(route: Route, sceneFile: string, roots = steamRoots) {
  const entries = new Map<string, Entry>();
  const sessionKey = randomBytes(32);
  route(base + 'wallpapers', ['POST'], async req => {
    if (req.headers.get('sec-fetch-site') === 'cross-site' || !/^application\/json\b/i.test(req.headers.get('content-type') ?? ''))
      return Response.json({ ok: false, error: '请从场景设置中刷新。' }, { status: 403 });
    const body = object(await req.json().catch(() => null));
    const manual = body.dir === undefined ? '' : typeof body.dir === 'string' ? body.dir.trim() : null;
    if (manual === null || (manual && (!localPath(manual) || resolve(manual) === parse(manual).root)))
      return Response.json({ ok: false, error: '请输入本机文件夹的完整路径。' }, { status: 400 });
    const dirs = await steamWorkshops(await roots());
    const warnings: string[] = [];
    const items: Wallpaper[] = [];
    const seen = new Set<string>();
    const pending = new Map<string, Entry>();
    let bad = 0, inspected = 0, budget = 8 * MiB;
    const inspect = async (root: string) => {
      if (seen.has(keyOf(root))) return;
      seen.add(keyOf(root));
      try {
        const wall = await readProject(root, pending, sessionKey);
        if (wall) {
          budget -= Buffer.byteLength(JSON.stringify(wall));
          if (budget >= 0) items.push(wall);
        }
      } catch { bad++; }
    };
    if (manual) {
      try {
        const dir = await directory(manual);
        if (await exists(dir, 'project.json', limits.project)) await inspect(dir);
        else dirs.unshift(await directory(workshop(dir)).catch(() => dir));
      } catch { warnings.push('无法打开指定目录，请检查路径和权限。'); }
    }
    for (const dir of dirs) {
      if (req.signal.aborted || inspected >= 1024 || budget < 0) break;
      try {
        const dirPath = await directory(dir);
        const listing = await opendir(dirPath);
        for await (const child of listing) {
          if (req.signal.aborted || inspected >= 1024 || budget < 0) break;
          if (!child.isDirectory()) continue;
          inspected++;
          await inspect(join(dirPath, child.name));
        }
      } catch { /* Steam libraries can be on disconnected drives. */ }
    }
    if (inspected >= 1024) warnings.push('项目较多，本次只检查前 1024 个目录。可单独指定项目目录。');
    if (budget < 0) warnings.push('项目属性较多，已限制列表大小。可单独指定项目目录。');
    if (bad) warnings.push(bad + ' 个目录缺少可读取的项目说明。');
    // Keep existing URLs while the other area or an unsaved draft is still in use.
    for (const [key, entry] of pending) {
      entries.delete(key);
      entries.set(key, entry);
    }
    while (entries.size > 4096) entries.delete(entries.keys().next().value!);
    return Response.json({ ok: true, items, warnings }, { headers: { 'cache-control': 'no-store' } });
  });
  route(base + 'wall-resource', ['GET'], async req => {
    const params = new URL(req.url).searchParams;
    const entry = entries.get(params.get('token') ?? '');
    const part = params.get('part') as FileSlot;
    const asset = entry?.assets.get(part);
    if (!entry || !asset) return unavailable();
    try {
      if (part === 'web') {
        const { html, nonce } = await webDocument(entry.root, asset.name);
        return Response.json({ ok: true, html, nonce }, { headers: { 'cache-control': 'no-store' } });
      }
      return await mediaResponse(req, entry.root, asset.name, asset.mime, limits[part]);
    } catch (error) {
      if (part !== 'web') return unavailable();
      const reason = error instanceof Error && error.message.startsWith('网页') ? error.message : '网页资源不可用。';
      return Response.json({ ok: false, error: reason }, { status: 422 });
    }
  });
  route(base + 'wall-scene', ['GET'], async () => {
    try {
      return new Response(await readFile(sceneFile, 'utf8'), {
        headers: { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' },
      });
    } catch { return unavailable(); }
  });
}
