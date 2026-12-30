import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LOCAL_CHUNK, localOrigin, type LocalInfo, type LocalTrack } from './localSource';

const expired = '临时文件已失效，请重新选择 MP4';
const corrupt = '文件损坏或不是可读取的 MP4，请检查文件是否完整，或重新导出为 MP4';
const decode = '音轨解码失败，请换一条音轨，或先将音频转为 AAC 再导入';
const lifetime = 30 * 60_000;
const limit = 4 * 1024 ** 3;

interface Upload {
  name: string;
  size: number;
  bytes: number;
  hash: ReturnType<typeof createHash>;
  temp: string;
  timer: NodeJS.Timeout;
  controller: AbortController;
  busy?: boolean;
  info?: LocalInfo;
  selected?: number;
  cacheStamp?: string;
}

// The plugin bundles FFmpeg without ffprobe. Read its input summary only, never metadata values.
export function parseMp4(summary: string): Pick<LocalInfo, 'tracks' | 'durationSec'> {
  const duration = /^  Duration: (\d+):(\d+):([\d.]+)/m.exec(summary);
  const durationSec = duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : 0;
  if (!Number.isFinite(durationSec) || durationSec <= 0 || !/^Input #0, mov,mp4,/m.test(summary)) throw new Error(corrupt);
  const tracks: LocalTrack[] = [];
  for (const line of summary.split(/\r?\n/)) {
    const audio = /^  Stream #0:\d+(?:\[[^\]]+\])?(?:\(([^)]+)\))?: Audio: (.+)$/.exec(line);
    if (!audio) continue;
    const channels = /\b\d+ Hz,\s*([^,]+)/.exec(audio[2])?.[1] ?? '';
    tracks.push({ page: tracks.length + 1, language: audio[1] ?? '', channels });
  }
  if (!tracks.length) throw new Error('这个 MP4 没有音轨，请选择带声音的视频或仅含音频的 MP4');
  return { tracks, durationSec };
}

async function digest(file: string, signal: AbortSignal) {
  const hash = createHash('sha256');
  for await (const part of createReadStream(file, { signal })) hash.update(part);
  return hash.digest('hex');
}

function cacheStamp(file: string) {
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (!st) return '';
  if (!st.isFile()) throw new Error('音轨保存位置不可用，请检查本地音源目录');
  return [st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':');
}

function regular(file: string) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  return !!stat?.isFile() && stat.size > 0;
}

/** Uploaded video and preview files stay in staging. Only a selected lossless track is retained. */
export class LocalAudio {
  private uploads = new Map<string, Upload>();
  private readonly bundled: string;

  constructor(private readonly root: string, bundled: string) {
    this.bundled = bundled;
    // An unavailable import directory must not block playback of the existing library.
    try {
      if (lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) this.sweep();
    } catch { /* Retry cleanup at the next launch. */ }
  }
  private sweep() {
    // A crashed desktop cannot resume a file picker. Never touch retained tracks here.
    for (const name of readdirSync(this.root)) {
      if (/^\.upload-[\da-f-]{36}\.(mp4|wav|flac)$/.test(name)) {
        const path = join(this.root, name);
        if (Date.now() - (lstatSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) > lifetime) this.remove(path);
      }
    }
  }

  private remove(path: string) {
    try { rmSync(path, { force: true }); } catch { /* A running decoder will release its handle on exit. */ }
  }
  private clean(upload: Upload) {
    for (const ext of ['mp4', 'wav', 'flac']) this.remove(upload.temp + '.' + ext);
  }
  release(token: string) {
    const upload = this.uploads.get(token);
    if (!upload) return;
    this.uploads.delete(token);
    clearTimeout(upload.timer);
    upload.controller.abort();
    if (!upload.busy) this.clean(upload);
  }
  close() { for (const token of this.uploads.keys()) this.release(token); }

  begin(name: string, size: number): string {
    if (typeof name !== 'string' || !/\.mp4$/i.test(name) || /[\\/\0]/.test(name) || name.length > 255) throw new Error('请选择一个 MP4 文件');
    if (!Number.isSafeInteger(size) || size < 12) throw new Error(corrupt);
    if (size > limit) throw new Error('文件超过 4 GB，请先截取想学的部分');
    if (this.uploads.size >= 8) throw new Error('正在导入的文件太多，请先关闭其他导入窗口');
    mkdirSync(this.root, { recursive: true });
    if (!lstatSync(this.root).isDirectory()) throw new Error('请检查本地音源目录是否可用');
    const token = randomUUID();
    const temp = join(this.root, '.upload-' + token);
    const timer = setTimeout(() => this.release(token), lifetime).unref();
    this.uploads.set(token, { name, size, bytes: 0, hash: createHash('sha256'), temp, timer, controller: new AbortController() });
    return token;
  }
  private get(token: string) {
    const upload = this.uploads.get(token);
    if (!upload) throw new Error(expired);
    if (upload.busy) throw new Error('正在读取音轨，请稍候');
    upload.timer.refresh();
    return upload;
  }
  // DSH buffers each request. Bound both the renderer and the host to a single chunk at a time.
  append(token: string, offset: number, data: Uint8Array) {
    const u = this.get(token);
    if (u.info || offset !== u.bytes || !data.length || data.length > LOCAL_CHUNK || offset + data.length > u.size) throw new Error('文件传输中断，请重新选择');
    try {
      if (!offset && Buffer.from(data.subarray(4, 8)).toString() !== 'ftyp') throw new Error(corrupt);
      writeFileSync(u.temp + '.mp4', data, { flag: offset ? 'a' : 'wx' });
      u.hash.update(data);
      u.bytes += data.length;
    } catch (err) {
      this.release(token);
      throw err;
    }
  }

  private async run(u: Upload, output: string[]): Promise<string> {
    u.busy = true;
    try {
      return await new Promise<string>((resolve, reject) => {
        const args = ['-nostdin', '-abort_on', 'empty_output', '-hide_banner', '-xerror', '-protocol_whitelist', 'file',
          '-f', 'mov', '-i', u.temp + '.mp4', ...output];
        // The user may have installed FFmpeg since opening this panel.
        // On Windows an AbortSignal rejects execFile before FFmpeg has released its file handles.
        // Ask the child to exit and wait for its normal close callback before deleting the files.
        const child = execFile(existsSync(this.bundled) ? this.bundled : 'ffmpeg', args, {
          windowsHide: true, timeout: 120_000, maxBuffer: 1024 * 1024,
        }, (error, _, stderr) => {
          if (u.controller.signal.aborted) return reject(new Error('已取消导入'));
          if (error?.code === 'ENOENT') return reject(new Error('找不到 FFmpeg，请在学歌设置中准备环境'));
          // Probing with no output intentionally returns 1 and prints the input summary.
          if (error && (output.length || error.code !== 1)) return reject(new Error(output.length ? decode : corrupt));
          resolve(stderr);
        });
        const cancel = () => child.kill();
        u.controller.signal.addEventListener('abort', cancel, { once: true });
        child.once('close', () => u.controller.signal.removeEventListener('abort', cancel));
      });
    } finally {
      u.busy = false;
      if (u.controller.signal.aborted) this.clean(u);
    }
  }
  async probe(token: string): Promise<LocalInfo> {
    const u = this.get(token);
    if (u.info) return u.info;
    try {
      if (u.bytes !== u.size) throw new Error('文件传输不完整，请重新选择');
      const info = parseMp4(await this.run(u, []));
      return u.info = { ...info, name: u.name, bvid: 'local-' + u.hash.digest('hex') };
    } catch (err) {
      this.release(token);
      throw err;
    }
  }

  private track(token: string, page: number) {
    const upload = this.get(token);
    if (!upload.info?.tracks.some(track => track.page === page)) throw new Error('没有这条音轨，请重新选择');
    return { upload, info: upload.info, args: ['-map', '0:a:' + (page - 1), '-vn', '-sn', '-dn', '-map_metadata', '-1', '-ac', '2', '-ar', '44100'] };
  }
  async preview(token: string, page: number) {
    const { upload, args } = this.track(token, page);
    const file = upload.temp + '.wav';
    try {
      await this.run(upload, [...args, '-t', '15', '-c:a', 'pcm_s16le', '-y', file]);
      const audio = await readFile(file);
      if (audio.length < 100) throw new Error(decode);
      return audio;
    } finally { this.remove(file); }
  }

  async select(token: string, page: number, maxSec: number) {
    const { upload, info, args } = this.track(token, page);
    const origin = localOrigin(info.bvid, page);
    if (info.durationSec > maxSec) throw new Error('超过学歌时长上限（' + maxSec + ' 秒），请先截取想学的部分');
    const file = upload.temp + '.flac';
    upload.selected = undefined;
    this.remove(file);
    try {
      const target = join(this.root, origin + '.flac');
      upload.cacheStamp = cacheStamp(target);
      // FLAC cut exactly at a frame boundary can still decode without errors. Compare against
      // the new lossless extraction on explicit reimport. Ordinary relearning needs no MP4.
      await this.run(upload, [...args, '-t', String(maxSec), '-c:a', 'flac', '-sample_fmt', 's32', '-y', file]);
      if (!regular(file)) throw new Error(decode);
      if (upload.cacheStamp && lstatSync(target).size === lstatSync(file).size) {
        upload.busy = true;
        const signal = upload.controller.signal;
        try {
          if (await digest(target, signal) === await digest(file, signal)) this.remove(file);
        } finally {
          upload.busy = false;
          if (signal.aborted) this.clean(upload);
        }
      }
      upload.selected = page;
      this.remove(upload.temp + '.mp4');
    } catch (err) {
      this.remove(file);
      throw err;
    }
  }

  title(token: string) {
    return this.get(token).name;
  }

  /** Called synchronously on admission to the queue. No file path ever comes from the client. */
  claim(bvid: string, page: number, token?: string): string {
    const target = join(this.root, localOrigin(bvid, page) + '.flac');
    const folder = lstatSync(this.root, { throwIfNoEntry: false });
    if (folder && !folder.isDirectory()) throw new Error('请检查本地音源目录是否可用');
    if (!token) {
      if (!regular(target)) throw new Error('找不到已保存的音源，请重新选择原 MP4');
      return target;
    }
    const u = this.get(token);
    if (u.info?.bvid !== bvid || u.selected !== page) throw new Error('音源已变化，请重新确认音轨');
    if (cacheStamp(target) !== u.cacheStamp) throw new Error('已保存的音轨刚刚发生变化，请重新选择文件');
    if (regular(u.temp + '.flac')) renameSync(u.temp + '.flac', target);
    else if (!regular(target)) throw new Error(expired);
    this.release(token);
    return target;
  }
}
