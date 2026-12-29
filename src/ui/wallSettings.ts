import type { Wallpaper } from '../wallpaper';

export type WallArea = 'hero' | 'player';
export type WallStatus = {
  mode: 'loading' | 'video' | 'scene' | 'web' | 'preview' | 'default';
  error?: string;
};
export interface WallSettings {
  project: Wallpaper | null;
  fit: 'cover' | 'contain' | 'fill';
  zoom: number;
  x: number;
  y: number;
  brightness: number;
  contrast: number;
  saturation: number;
  blur: number;
  mask: number;
  paused: boolean;
  muted: boolean;
  fps: number;
  quality: number;
  mouse: boolean;
  parallax: boolean;
  reactive: boolean;
  sensitivity: number;
  properties: Record<string, string | number | boolean>;
}

// Only remember an identifier. Resource URLs and author-provided metadata must
// always come from a fresh catalogue, never from client storage.
export type WallChoice = Omit<WallSettings, 'project'> & { id: string; dir: string };
export type WallPair = Record<WallArea, WallChoice>;
export const areas = ['hero', 'player'] as const;
export const prefsPath = '/api/dsh-singinglab/wall-preferences';

export function defaults(id = '', dir = ''): WallChoice {
  return {
    id, dir, fit: 'cover', zoom: 1, x: 0, y: 0, brightness: 1, contrast: 1,
    saturation: 1, blur: 0, mask: .12, paused: false, muted: true, fps: 30,
    quality: .75, mouse: false, parallax: false, reactive: false, sensitivity: 1, properties: {},
  };
}

export const ranges = {
  zoom: [.5, 3, .01], x: [-100, 100, 1], y: [-100, 100, 1], brightness: [0, 2, .01],
  contrast: [0, 2, .01], saturation: [0, 3, .01], blur: [0, 30, 1], mask: [0, 1, .01],
  sensitivity: [0, 2, .01],
} as const;

function decode(value: unknown): WallChoice {
  const next = defaults();
  if (!value || typeof value !== 'object') return next;
  const v = value as Partial<WallChoice>;
  if (typeof v.id !== 'string' || !v.id || v.id.length > 256) return next;
  next.id = v.id;
  if (typeof v.dir === 'string' && v.dir.length <= 4096) next.dir = v.dir;
  if (v.fit === 'fill' || v.fit === 'contain') next.fit = v.fit;
  for (const k of ['muted', 'paused', 'mouse', 'parallax', 'reactive'] as const) {
    if (typeof v[k] === 'boolean') next[k] = v[k];
  }
  for (const k of Object.keys(ranges) as (keyof typeof ranges)[]) {
    const [min, max] = ranges[k];
    const n = v[k];
    if (typeof n === 'number' && Number.isFinite(n)) next[k] = Math.max(min, Math.min(n, max));
  }
  if (v.fps && [15, 24, 30, 60].includes(v.fps)) next.fps = v.fps;
  if (v.quality && [.5, .75, 1].includes(v.quality)) next.quality = v.quality;
  if (v.properties && typeof v.properties === 'object' && !Array.isArray(v.properties)) {
    next.properties = Object.fromEntries(Object.entries(v.properties).filter(([k, x]) =>
      !['__proto__', 'prototype', 'constructor'].includes(k) &&
      (typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x)) || typeof x === 'string')));
  }
  return next;
}

export function decodeWalls(value: unknown): WallPair {
  const pair = value as Partial<WallPair> | null;
  return { hero: decode(pair?.hero), player: decode(pair?.player) };
}

export async function preferences(pair?: WallPair, revision?: number): Promise<{ pair: WallPair; revision: number }> {
  const res = await fetch(prefsPath, pair ? {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pair, revision }),
  } : { credentials: 'same-origin', cache: 'no-store' });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(data.error || '读写场景设置失败，请稍后重试。');
  return { pair: decodeWalls(data.pair), revision: data.revision };
}

// Sharing a project copies its identity only. Preserve both areas' compositions,
// and discard author-specific options when changing to a different project.
export function pickWall(pair: WallPair, area: WallArea, both: boolean, id: string, dir: string): WallPair {
  const next = { ...pair };
  for (const key of areas) {
    if (key !== area && !both) continue;
    const current = pair[key];
    next[key] = !id ? defaults() : current.id === id ? { ...current, dir }
      : { ...current, id, dir, properties: {}, paused: false, muted: true };
  }
  return next;
}

export type WallCatalogue = { items: Wallpaper[]; warnings: string[] };
export async function scanWalls(dir: string, signal: AbortSignal): Promise<WallCatalogue> {
  const res = await fetch('/api/dsh-singinglab/wallpapers', {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dir }), signal,
  });
  const data = await res.json();
  if (!res.ok || !data.ok || !Array.isArray(data.items)) throw new Error(data.error || '未能读取壁纸，请检查插件版本和目录。');
  return { items: data.items, warnings: Array.isArray(data.warnings) ? data.warnings : [] };
}
