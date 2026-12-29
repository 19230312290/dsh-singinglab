import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { decodeWalls, prefsPath } from './ui/wallSettings';

type Route = (path: string, methods: string[], fetch: (request: Request) => Promise<Response>) => void;

// Keep these preferences separate from settings.json, which also controls voices and learning.
export function registerWallPrefs(route: Route, dir: string) {
  const path = join(dir, 'wallpapers.json');
  const read = async () => {
    let text: string;
    try { text = await readFile(path, 'utf8'); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { revision: 0, pair: decodeWalls(null) };
      throw e;
    }
    const data = JSON.parse(text);
    if (!Number.isSafeInteger(data?.revision) || !data.pair?.hero || !data.pair?.player) throw new Error('invalid preferences');
    return { revision: data.revision as number, pair: decodeWalls(data.pair) };
  };
  let saving = false;
  const fail = (error: string, status: number) => Response.json({ ok: false, error }, { status });
  route(prefsPath, ['GET', 'POST'], async request => {
    const writing = request.method === 'POST';
    if (writing && (request.headers.get('sec-fetch-site') === 'cross-site' ||
      !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')))
      return fail('请从场景设置保存。', 403);
    if (writing && saving) return fail('正在保存，请稍后再试。', 409);
    if (writing) saving = true;
    try {
      const saved = await read();
      if (!writing) return Response.json({ ok: true, ...saved }, { headers: { 'Cache-Control': 'no-store' } });
      const raw = await request.text();
      if (Buffer.byteLength(raw) > 128 * 1024) return fail('设置太大，请重置参数。', 413);
      let data;
      try { data = JSON.parse(raw); } catch { return fail('场景设置格式错误。', 400); }
      if (data?.revision !== saved.revision) return fail('另一窗口已修改场景，请重新打开唱歌页面。', 409);
      if (typeof data.pair?.hero?.id !== 'string' || typeof data.pair?.player?.id !== 'string') return fail('场景设置不完整。', 400);
      const next = { revision: saved.revision + 1, pair: decodeWalls(data.pair) };
      await mkdir(dir, { recursive: true });
      const tmp = path + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(tmp, JSON.stringify(next), { flag: 'wx', flush: true });
        await rename(tmp, path);
      } finally { await rm(tmp, { force: true }).catch(() => {}); }
      return Response.json({ ok: true, ...next });
    } catch {
      return fail('无法读写 wallpapers.json，已保留原文件。请检查文件和目录权限。', 500);
    } finally { if (writing) saving = false; }
  });
}
