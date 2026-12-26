import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { validId, type Library } from './library';
import { decodeLyrics, LYRICS_BYTES, parseLyrics } from './lyricsText';

type Route = (path: string, methods: string[], fetch: (request: Request) => Promise<Response>) => void;
type Import = { text: string; shiftSec: number };
const reply = (body: object, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** 只找本曲音频的同名歌词。文件路径由歌库决定，点击导入才读取正文。 */
async function sidecar(library: Library, id: string) {
  const audio = await library.audioPath(id);
  if (!audio) return null;
  const stem = basename(audio, extname(audio));
  const dir = dirname(audio);
  if (!(await lstat(dir)).isDirectory()) return null;
  const files = await readdir(dir, { withFileTypes: true });
  for (const ext of ['.lrc', '.srt', '.vtt', '.bcc', '.txt']) {
    const file = files.find(f => f.isFile() && basename(f.name, extname(f.name)) === stem &&
      extname(f.name).toLowerCase() === ext);
    if (!file) continue;
    const path = join(dir, file.name);
    const info = await lstat(path);
    if (info.isFile() && info.size > 0 && info.size <= LYRICS_BYTES) return { name: file.name, path, info };
  }
  return null;
}

async function readSidecar(file: NonNullable<Awaited<ReturnType<typeof sidecar>>>) {
  const handle = await open(file.path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.dev !== file.info.dev || info.ino !== file.info.ino || info.size > LYRICS_BYTES)
      throw new Error('文件已变更');
    const bytes = Buffer.alloc(info.size + 1);
    const { bytesRead } = await handle.read(bytes);
    if (bytesRead !== info.size) throw new Error('文件已变更');
    return decodeLyrics(bytes.subarray(0, bytesRead));
  } finally { await handle.close(); }
}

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
    const query = new URL(request.url).searchParams;
    const id = query.get('id');
    if (!validId(id)) return reply({ ok: false, error: '无效歌曲' }, 400);
    const song = await library.detail(id);
    if (!song) return reply({ ok: false, error: '歌库里没有这首歌' }, 404);
    if (request.method === 'GET') {
      if (query.has('sidecar')) {
        const file = await sidecar(library, id).catch(() => null);
        if (!file || file.name !== query.get('sidecar')) return reply({ ok: false, error: '同名歌词已变更，请重新选择文件' }, 404);
        try { return reply({ ok: true, text: await readSidecar(file) }); }
        catch { return reply({ ok: false, error: '无法读取同名歌词，请选择 UTF-8 或 UTF-16 歌词文件' }, 400); }
      }
      const imported = await load(id);
      if (query.has('sources')) {
        const file = await sidecar(library, id).catch(() => null);
        return reply({ ok: true, imported, original: song.lyrics, sidecar: file?.name });
      }
      return reply({ ok: true, imported });
    }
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
