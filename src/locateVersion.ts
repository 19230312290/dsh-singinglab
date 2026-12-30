import { spawn } from 'node:child_process';
import { isAbsolute, join } from 'node:path';
import { validId, type Library } from './library';

type Action = 'reveal' | 'folder' | 'copy';
export type FileResult =
  | { state: 'requested' | 'folder' | 'unavailable' }
  | { state: 'missing'; folder: boolean }
  | { state: 'path'; path: string };

export function showInExplorer(file: string, select: boolean): Promise<boolean> {
  const windows = process.env.SystemRoot;
  if (process.platform !== 'win32' || !windows || !isAbsolute(windows) || !isAbsolute(file)) return Promise.resolve(false);
  return new Promise(resolve => {
    // 直接传参，路径不会被解释为命令。Explorer 启动成功也不能证明资源管理器已高亮文件。
    const child = spawn(join(windows, 'explorer.exe'), select ? ['/select,', file] : [file], {
      shell: false, stdio: 'ignore', windowsHide: false,
    });
    child.once('error', () => resolve(false));
    child.once('spawn', () => { child.unref(); resolve(true); });
  });
}

export async function locateVersion(request: Request, library: Library, open = showInExplorer): Promise<Response> {
  const reject = (status: number) => Response.json({ ok: false, error: '请从歌库的角色版本页重新定位。' }, { status });
  const reply = (value: FileResult) => Response.json({ ok: true, ...value }, { headers: { 'cache-control': 'no-store' } });
  const site = request.headers.get('sec-fetch-site');
  if (request.method !== 'POST' || (site && site !== 'same-origin') ||
      !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) return reject(403);
  const data = await request.json().catch(() => null);
  if (!data || typeof data !== 'object' || Object.keys(data).some(k => !['id', 'source', 'action'].includes(k)) ||
      typeof data.id !== 'string' || !validId(data.id) || typeof data.source !== 'string' ||
      !['reveal', 'folder', 'copy'].includes(data.action)) return reject(400);
  const action: Action = data.action;
  const item = await library.versionFile(data.id, data.source);
  if (!item) return reply({ state: 'missing', folder: false });
  if (action === 'folder') {
    return reply({ state: await open(item.dir, false).catch(() => false) ? 'folder' : 'unavailable' });
  }
  if (!item.audio) return reply({ state: 'missing', folder: true });
  if (action === 'copy') return reply({ state: 'path', path: item.audio });
  return reply({ state: await open(item.audio, true).catch(() => false) ? 'requested' : 'unavailable' });
}
