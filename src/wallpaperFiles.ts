import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';

export const MiB = 1024 * 1024;
const images: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
};
const videos: Record<string, string> = {
  '.webm': 'video/webm', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.ogv': 'video/ogg',
};
const fonts: Record<string, string> = { '.woff': 'font/woff', '.woff2': 'font/woff2', '.otf': 'font/otf', '.ttf': 'font/ttf' };
export const imageType = (name: string) => images[extname(name).toLowerCase()];
export const videoType = (name: string) => videos[extname(name).toLowerCase()];
export const fontType = (name: string) => fonts[extname(name).toLowerCase()];

const invalid = () => new Error('目录或文件不可用');
export function localPath(name: string) {
  if (!name || name.length > 4096 || !isAbsolute(name) || /^[\\/]{2}/.test(name) || name.includes('\0')) return false;
  if (process.platform === 'win32' && (!/^[a-z]:[\\/]/i.test(name) || name.slice(2).includes(':'))) return false;
  return true;
}

/** Check each component before descending. Never follow a junction in a workshop project. */
export async function directory(path: string) {
  if (!localPath(path)) throw invalid();
  const normalized = resolve(path);
  const root = parse(normalized).root;
  let cursor = root;
  for (const part of normalized.slice(root.length).split(sep).filter(Boolean)) {
    cursor = join(cursor, part);
    if (!(await lstat(cursor)).isDirectory()) throw invalid();
  }
  return normalized;
}

export function childName(name: string) {
  if (!name || name.length > 1024 || /^[\\/]/.test(name) || /[:*?"<>|\x00-\x1f]/.test(name)) throw invalid();
  const parts = name.replaceAll('\\', '/').split('/').filter(x => x !== '.');
  if (!parts.length || parts.length > 32 || parts.some(p => !p || /[. ]$/.test(p) ||
    /^(?:com\d|lpt\d|con|aux|nul|prn)(?:\.|$)/i.test(p))) throw invalid();
  return parts.join(sep);
}

async function inspect(root: string, name: string, limit: number) {
  const path = join(root, childName(name));
  await directory(parse(path).dir);
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.size < 1 || info.size > limit ||
    relative(path, await realpath(path)) !== '') throw invalid();
  return { path, info };
}

export async function exists(root: string, name: string, limit: number) {
  try { await inspect(root, name, limit); return true; } catch { return false; }
}

async function checkedFile(root: string, name: string, limit: number) {
  const { path, info } = await inspect(root, name, limit);
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const after = await handle.stat();
    if (!after.isFile() || after.dev !== info.dev || after.ino !== info.ino || after.nlink !== 1 || after.size !== info.size ||
      relative(path, await realpath(path)) !== '') throw invalid();
    return { handle, size: info.size };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function readResource(root: string, name: string, limit: number) {
  const { handle, size } = await checkedFile(root, name, limit);
  try {
    const bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await handle.read(bytes, offset, size - offset);
      if (!bytesRead) throw invalid();
      offset += bytesRead;
    }
    return bytes;
  } finally { await handle.close(); }
}

/** Stream the already checked handle, rather than reopening an untrusted path after validation. */
export async function mediaResponse(request: Request, root: string, name: string, type: string, limit: number) {
  const { handle, size } = await checkedFile(root, name, limit);
  const range = request.headers.get('range');
  const match = range?.match(/^bytes=(\d*)-(\d*)$/);
  const start = match?.[1] ? Number(match[1]) : match?.[2] ? Math.max(0, size - Number(match[2])) : 0;
  const end = match?.[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (range && (!match || (!match[1] && !match[2]) || start > end)) {
    await handle.close();
    return new Response(null, { status: 416, headers: { 'content-range': 'bytes */' + size } });
  }
  const headers: Record<string, string> = {
    'content-type': type, 'content-length': String(end - start + 1), 'accept-ranges': 'bytes',
    'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox", 'cross-origin-resource-policy': 'same-origin',
  };
  if (match) headers['content-range'] = 'bytes ' + start + '-' + end + '/' + size;
  if (request.signal.aborted) {
    await handle.close();
    return new Response(null, { status: 408 });
  }
  // Chromium routinely abandons a range when seeking. Abort closes the file
  // even if the host has stopped pulling the body without calling cancel().
  const stream = handle.createReadStream({ start, end, autoClose: true, signal: request.signal });
  const body = Readable.toWeb(stream, {
    strategy: { highWaterMark: 256 * 1024, size: chunk => (chunk as Uint8Array).byteLength },
  });
  return new Response(body as ReadableStream, { status: match ? 206 : 200, headers });
}
