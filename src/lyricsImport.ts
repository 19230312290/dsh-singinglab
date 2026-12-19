import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validId, type Library } from './library';
import { parseLyrics } from './lyricsText';

type Route = (path: string, methods: string[], fetch: (request: Request) => Promise<Response>) => void;
type Import = { text: string; shiftSec: number };
const reply = (body: object, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** 导入内容单独存放，重学、修音不会覆盖它；移除导入即可恢复歌曲自带的歌词。 */
export function registerLyricsImport(route: Route, dataDir: string, library: Library) {
  const dir = join(dataDir, 'lyrics');
  const name = (id: string) => 'song-' + id + '.json';
  const load = async (id: string): Promise<Import | null> => {
    try {
      const { text, shiftSec } = JSON.parse(await readFile(join(dir, name(id)), 'utf8'));
      return typeof text === 'string' && Number.isFinite(shiftSec) ? { text, shiftSec } : null;
    } catch {
      return null;
    }
  };
  async function imported(id: string, duration: number) {
    const data = await load(id);
    if (!data) return null;
    try { return parseLyrics(data.text, duration, data.shiftSec).lines; }
    catch { return null; } // 损坏或歌曲时长发生变化时仍能打开原歌。
  }
  route('/api/dsh-singinglab/lyrics', ['GET', 'POST'], async request => {
    const id = new URL(request.url).searchParams.get('id');
    if (!validId(id)) return reply({ ok: false, error: '无效歌曲' }, 400);
    const song = await library.detail(id);
    if (!song) return reply({ ok: false, error: '歌库里没有这首歌' }, 404);
    if (request.method === 'GET') return reply({ ok: true, imported: await load(id) });
    const body = await request.json().catch(() => null);
    const file = join(dir, name(id));
    if (body?.clear === true) {
      await rm(file, { force: true });
      return reply({ ok: true });
    }
    const text = body?.text;
    const shiftSec = body?.shiftSec ?? 0;
    try { parseLyrics(text, song.durationSec, shiftSec); }
    catch (e) { return reply({ ok: false, error: (e as Error).message }, 400); }
    await mkdir(dir, { recursive: true });
    const tmp = join(dir, randomUUID() + '.tmp');
    try {
      await writeFile(tmp, JSON.stringify({ text, shiftSec }), 'utf8');
      await rename(tmp, file);
    } finally { await rm(tmp, { force: true }); }
    return reply({ ok: true });
  });
  return {
    async detail(id: string) {
      const song = await library.detail(id);
      if (!song) return null;
      const lyrics = await imported(id, song.durationSec);
      return lyrics ? { ...song, hasLyrics: true, lyrics } : song;
    },
    async list() {
      const songs = await library.list();
      const files = new Set(await readdir(dir).catch(() => []));
      return Promise.all(songs.map(async song => {
        if (song.hasLyrics || !files.has(name(song.id))) return song;
        return await imported(song.id, song.durationSec) ? { ...song, hasLyrics: true } : song;
      }));
    },
  };
}
