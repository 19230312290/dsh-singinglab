/** Optional local bridge. Neither an executable, a model path nor an export path comes from HTTP. */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { validId, type Library, type SongDetail } from './library';

const pattern = /^SingingLab-\d{8}-\d{6}-[a-f0-9]{8}$/;
const projectId = /^[a-f0-9]{32}$/;
const fingerprint = /^[a-f0-9]{64}$/;
const home = join(homedir(), '.dsh', 'dsh-singinglab');
type Sources = Record<string, string>;
type Song = { id: string; title: string; directory: string; folder: string; sources: Sources };
type Binding = { project: string; media: Sources };
type Result = { name: string; hash: string; dry: boolean; seconds: number };
type FetchFile = (req: Request, path: string, type: string, cache: string) => Promise<Response>;
const same = (a: Sources, b: Sources) => !!b && Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([k, v]) => v === b[k]);

const info = async (p: string) => lstat(p).catch((e: NodeJS.ErrnoException) => {
  if (e.code !== 'ENOENT') throw e;
  return null;
});
async function file(p: string) {
  const st = await info(p);
  if (!st?.isFile() || await realpath(p) !== resolve(p)) throw new Error('文件缺失或位置已改变，请还原工程副本。');
  return st;
}
async function json(p: string, limit = 8 * 1024 * 1024) {
  if ((await file(p)).size > limit) throw new Error('工程记录过大，未读取。');
  return JSON.parse(await readFile(p, 'utf8'));
}
async function sha(p: string): Promise<string> {
  await file(p);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(p)) hash.update(chunk);
  return hash.digest('hex');
}

export async function describeSong(id: string, title: string, dir: string, base: string): Promise<Song> {
  if (!validId(id)) throw new Error('请从歌库重新选择一个版本。');
  const directory = await realpath(dir);
  const folder = join(base, createHash('sha256').update(id).digest('hex'));
  const sources: Sources = {};
  for (const [kind, names] of Object.entries({voice: ['dry.flac', 'dry.wav'],
    backing: ['inst.mp3', 'inst.wav', 'inst.flac'], reference: ['orig.mp3', 'orig.wav', 'orig.flac']})) {
    for (const name of names) {
      const path = join(directory, 'edit', name);
      if (await info(path)) { sources[kind] = await sha(path); break; }
    }
    if (kind !== 'reference' && !sources[kind]) throw new Error('这版缺少独立人声或伴奏，请选择保留修音分轨的版本。');
  }
  return { id, title, directory, folder, sources };
}

async function binding(song: Song): Promise<Binding | null> {
  if (!await info(song.folder)) return null;
  const row = await json(join(song.folder, 'binding.json'), 4096);
  if (row.song !== song.id || !projectId.test(row.project) || !same(song.sources, row.sources))
    throw new Error('歌曲分轨与原工程不匹配。请恢复原来的分轨或完整工程，已有内容未被覆盖。');
  const doc = await json(join(song.folder, 'project.json'), 32 * 1024 * 1024);
  if (doc.id !== row.project) throw new Error('工程编号与歌曲不匹配，请恢复完整工程。');
  const media: Sources = {};
  for (const key of Object.keys(song.sources)) {
    const value = doc.media?.[key]?.sha256;
    if (!fingerprint.test(value)) throw new Error('分轨记录损坏，请恢复完整工程。');
    media[key] = value;
  }
  const identity = join(song.folder, 'identity');
  if (!same(media, row.media) || !fingerprint.test(row.identity) || (await file(identity)).size !== 64 ||
      await readFile(identity, 'ascii') !== row.identity)
    throw new Error('工程分轨绑定已损坏，未关联任何成品。请还原完整副本。');
  return { project: row.project, media };
}

async function choice(song: Song, doc: Binding, name: string): Promise<Result> {
  if (!pattern.test(name)) throw new Error('请从导出列表选择成品。');
  const folder = join(song.folder, 'exports', name);
  const report = await json(join(folder, 'manifest.json'), 32 * 1024 * 1024);
  const hash = report.sha256?.['mix.wav'];
  if (report.project_id !== doc.project || !same(doc.media, report.source_sha256) || report.mix !== 'mix.wav'
      || !fingerprint.test(hash) || !Number.isFinite(report.frames / report.rate) || !(report.frames / report.rate > 0))
    throw new Error('成品不属于当前工程或清单损坏。');
  await file(join(folder, 'mix.wav'));
  return { name, hash, dry: report.dry === true, seconds: report.frames / report.rate };
}

export async function outputs(song: Song) {
  const doc = await binding(song);
  const results: Result[] = [];
  const parent = join(song.folder, 'exports');
  let skipped = 0, linked = '';
  if (doc && await info(parent)) {
    if (await realpath(parent) !== resolve(parent)) throw new Error('导出目录指向其他位置。');
    for (const name of (await readdir(parent)).filter(n => pattern.test(n)).sort().reverse()) {
      try { results.push(await choice(song, doc, name)); } catch { skipped++; }
    }
    const link = join(song.folder, 'selected.json');
    if (await info(link)) {
      try {
        const saved = await json(link, 4096);
        if (results.some(r => r.name === saved.name && r.hash === saved.hash && saved.project === doc.project) &&
            await sha(join(parent, saved.name, 'mix.wav')) === saved.hash)
          linked = saved.name;
        else skipped++;
      } catch { skipped++; }
    }
  }
  return { exists: !!doc, results, linked, skipped };
}

export async function verifyOutput(song: Song, name: string, hash: string, select = false) {
  const doc = await binding(song);
  if (!doc || !(typeof name === 'string' && typeof hash === 'string')) throw new Error('请先生成并导出。');
  const result = await choice(song, doc, name);
  const path = join(song.folder, 'exports', name, 'mix.wav');
  if (hash !== result.hash || await sha(path) !== hash) throw new Error('成品内容已改变，请重新导出。');
  if (select) {
    const tmp = join(song.folder, randomUUID() + '.tmp');
    try {
      await writeFile(tmp, JSON.stringify({ name, hash, project: doc.project }), { flag: 'wx' });
      await rename(tmp, join(song.folder, 'selected.json'));
    } finally { await rm(tmp, { force: true }); }
  }
  return path;
}

export class Ensemble {
  private child?: ChildProcess;
  private message = '';
  private current = '';
  private opening = false;
  private disposed = false;
  get active() { return this.opening || !!this.child; }
  constructor(private root: string, private script: string, private library: Pick<Library, 'dirOf'>,
    private detail: (id: string) => Promise<SongDetail | null>, private serve: FetchFile) {}

  private async resolveSong(id: string) {
    if (!validId(id)) throw new Error('版本编号不正确。');
    const directory = await this.library.dirOf(id), song = await this.detail(id);
    if (!directory || !song) throw new Error('没有找到这版歌曲，请刷新歌库。');
    return { ...(await describeSong(id, song.title, directory, this.root)), lines: song.lyrics };
  }

  private async start(id: string) {
    if (this.active || this.disposed) throw new Error('已有工作室在运行，请先返回歌库。');
    this.opening = true;
    try {
      const song = await this.resolveSong(id);
      const python = join(home, 'engine/venv/Scripts/python.exe');
      if (!(await info(python))?.isFile()) throw new Error('缺少本地 Python 引擎，请先在单人版「学歌设置」完成一键准备，再重试。');
      await mkdir(this.root, { recursive: true });
      if (await realpath(this.root) !== resolve(this.root)) throw new Error('工作室目录指向其他位置。');
      if (this.disposed) throw new Error('宿主已关闭。');
      const child = spawn(python, ['-I', '-B', '-X', 'utf8', this.script], { windowsHide: true, stdio: ['pipe','ignore','pipe'],
        cwd: this.root, env: { ...process.env, PYTHONUTF8: '1', HF_HUB_OFFLINE: '1',
          PATH: join(home, 'engine/bin') + ';' + process.env.PATH } });
      this.child = child;
      this.current = id;
      this.message = '';
      let error = '';
      child.stderr.setEncoding('utf8').on('data', s => { error = (error + s).slice(-800); });
      child.on('error', e => { error = e.message; });
      child.stdin.on('error', () => { /* exit reports the failure */ });
      child.once('close', code => {
        this.child = undefined;
        this.message = code === 0 ? '' : error.trim().split('\n').pop() || '工作室意外关闭，已保存工程可重开。';
      });
      child.stdin.write(JSON.stringify(song) + '\n');
    } finally { this.opening = false; }
  }

  close() { this.disposed = true; this.child?.stdin?.end(); }

  async handle(request: Request) {
    const site = request.headers.get('sec-fetch-site');
    if (request.method !== 'POST' || (site && site !== 'same-origin') ||
        !/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || ''))
      return Response.json({ ok: false, error: '请从本机歌库操作。' }, { status: 403 });
    try {
      const { id, op, name, hash } = await request.json() as Record<string, string>;
      if (typeof id !== 'string' || !validId(id)) throw new Error('请选择一个歌曲版本。');
      if (op === 'open') await this.start(id);
      if (op === 'running' || op === 'open') return Response.json({ ok: true, running: this.active,
        current: this.current, error: this.current === id ? this.message : '' });
      if (this.active && op !== 'list') throw new Error('请先从工作室返回歌库。');
      const song = await this.resolveSong(id);
      if (op === 'preview') return this.serve(request, await verifyOutput(song, name, hash), 'audio/wav', 'no-store');
      if (op === 'link') await verifyOutput(song, name, hash, true);
      else if (op !== 'list') throw new Error('未知的工作室操作。');
      return Response.json({ ok: true, running: this.active, ...await outputs(song) });
    } catch (e) {
      return Response.json({ ok: false, error: (e as Error).message }, { status: 409 });
    }
  }
}
