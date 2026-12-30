/**
 * 学歌：一次学一首（显卡只有一块），其余排队。
 * 一首 = 从 B 站取音频或读取所选本地音轨 → 跑 assets/sing/prepare.py（分离、拆主唱、去混响、对歌词、修音高、定调、质检、转成她的声音、混音）
 * → 下载和断点续学沿用 BV 目录，学成后用歌名和音源命名目录及 MP3。
 * prepare.py 每做完一步吐一行 JSON，进度和这一步的名字原样转给页面。学崩了（质检没过）prepare.py 会说原因，原样给人看。
 *
 * 默认在本机学；设置里填了 remote（user@host:port）就把音频传过去在那台机器上学，再把歌曲包取回来。
 */

import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { constants, setPriority } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Library, localVersionId, validId, versionId, type SongSummary } from './library';
import { organizeNewSong } from './organize';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseVideoRef, type Bili } from './bili';
import type { LocalAudio } from './localAudio';
import { isLocalSource, localOrigin } from './localSource';
import type { SourceMode, Take } from './studio';

export type JobState = 'queued' | 'running' | 'done' | 'failed';

export interface Job {
  sourceTitle?: string;
  maxSec?: number;
  manualId?: string;
  take?: Take;
  sourceMode?: SourceMode;
  vocalRoute?: 'lead' | 'vocals' | 'acapella';
  preciseSeparation?: boolean;
  id: string;
  bvid: string;
  page: number;
  title: string;
  artist: string;
  who: string;
  cover: string;
  state: JobState;
  /** 正在做的那一步（给人看的名字） */
  label: string;
  /** 0..1 */
  progress: number;
  reason?: string;
  /** 学会了就直接放 */
  autoplay: boolean;
  /** 哪个 DSH 会话让学的：学完（或没学成）告诉那个会话里的她 */
  session?: string;
  /** 已经会唱也重学一遍（修音页要的分轨以前没留） */
  relearn?: boolean;
  targetId?: string;
  queuedAt: number;
  startedAt?: number;
  endedAt?: number;
}

export interface LearnRequest {
  localToken?: string;
  sourceTitle?: string;
  take?: Take;
  sourceMode?: SourceMode;
  bvid: string;
  page?: number;
  title: string;
  artist?: string;
  autoplay?: boolean;
  session?: string;
  relearn?: boolean;
  /** 明确选择重学的版本。换角色时不要传。 */
  targetId?: string;
}

function learningId(req: LearnRequest, page: number): string {
  const local = isLocalSource(req.bvid);
  if ((!local && !/^BV[0-9A-Za-z]{10}$/.test(req.bvid)) || !Number.isSafeInteger(page) || page < 1) throw new Error('视频编号或分 P 无效');
  if (req.take && !req.take.voice) throw new Error('请选择演唱角色');
  const base = local ? localOrigin(req.bvid, page) : versionId(req.bvid, page);
  const id = local && req.take ? localVersionId(base, req.take.voice) : versionId(req.bvid, page, req.take?.voice);
  if (!req.relearn) {
    if (req.targetId !== undefined) throw new Error('新学不能指定要替换的版本');
    return id;
  }
  // 手动模式保留早期的 base 编号。受管模型必须给出精确目标，稍后再核对磁盘上的声线。
  if (!req.take && req.targetId === undefined) return base;
  if (req.targetId !== base && req.targetId !== id) throw new Error('请重新选择同一音源和角色的版本，换角色请开始新学');
  return req.targetId;
}

function sameSource(song: SongSummary, job: Job) {
  return isLocalSource(job.bvid)
    ? !song.bvid && song.localOrigin === localOrigin(job.bvid, job.page)
    : song.bvid === job.bvid && song.page === job.page;
}

// Do not persist executable paths or environment variables in job history.
function manualId(plan?: Plan) {
  if (!plan) return;
  const hash = createHash('sha256').update(JSON.stringify([plan.python, plan.config, plan.remote]));
  // Editing the same sing.json in place can change the voice without changing the path.
  if (!plan.remote && existsSync(plan.config)) hash.update(readFileSync(plan.config));
  return hash.digest('hex');
}

function savedStamp(audio: string): string {
  const dir = dirname(audio);
  return [audio, join(dir, 'song.json'), join(dir, 'recipe.json'), join(dir, 'edit', 'edit.json')].map(path => {
    const st = lstatSync(path, { throwIfNoEntry: false });
    return st ? [st.ino, st.mtimeMs, st.size].join(':') : '';
  }).join('|');
}

export interface LearnerOptions {
  local?: LocalAudio;
  assertWritable?: (id: string, queued?: boolean) => void;
  /** 学好的歌放这里（歌库目录） */
  songsDir: string;
  /** 记最近的学歌记录 */
  stateFile: string;
  /** assets/sing/prepare.py */
  script: string;
  maxSec(): number;
  manualPlan?(): Plan | undefined;
  /** 学歌还缺什么（环境没装、模型没下、没有声音……）；null = 能学 */
  check(take?: Take): Promise<string | null>;
  /** 学这一首用什么跑：配方模式现生成配置写进 out；手动模式用设置里填的 Python 和 sing.json */
  plan(out: string, take?: Take): Promise<Plan>;
  onChange(): void;
}

export interface Plan {
  python: string;
  config: string;
  /** null = 自动定调 */
  key: number | null;
  /** 在另一台机器上学：user@host:port；空 = 本机 */
  remote: string;
  env: NodeJS.ProcessEnv;
  /** 用的哪个配方（记进学歌记录） */
  recipe: string;
}

/** 每一步的名字和占的进度（按实测耗时：分离 15、拆主唱 30、去混响 13、歌词 36、修音高 30、转声音 13、分析 2、混音 6 秒） */
const STEPS: Array<{ step: string; label: string; weight: number }> = [
  { step: 'download', label: '去 B 站取这首歌', weight: 3 },
  { step: 'separate', label: '把人声和伴奏分开', weight: 11 },
  { step: 'karaoke', label: '找出主唱', weight: 21 },
  { step: 'dereverb', label: '擦干净人声', weight: 9 },
  { step: 'gate', label: '确认是一首歌', weight: 1 },
  { step: 'lyrics', label: '对歌词', weight: 24 },
  { step: 'pitch', label: '听准每个音', weight: 20 },
  { step: 'key', label: '找适合她的调', weight: 1 },
  { step: 'quality', label: '检查学得好不好', weight: 1 },
  { step: 'rvc', label: '换成她的声音', weight: 9 },
  { step: 'analyze', label: '找节拍', weight: 1 },
  { step: 'mix', label: '混音', weight: 4 },
];
const TOTAL = STEPS.reduce((s, x) => s + x.weight, 0);
const LEARN_TIMEOUT_MS = 25 * 60_000;
const KEEP_FINISHED = 30;

/** prepare.py 的一行 → 总进度和下一步的名字；不认识的行返回 null */
export function stepProgress(line: { step?: string; state?: string }): { progress: number; label: string } | null {
  const at = STEPS.findIndex((s) => s.step === line.step);
  if (at < 0 || !line.state) return null;
  const passed = STEPS.slice(0, at).reduce((sum, s) => sum + s.weight, 0);
  const finished = line.state === 'done' || line.state === 'cached' || line.state === 'skipped' || line.state === 'report';
  return {
    progress: (passed + (finished ? STEPS[at].weight : STEPS[at].weight * 0.15)) / TOTAL,
    label: finished ? STEPS[at + 1]?.label ?? '收尾' : STEPS[at].label,
  };
}

function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let tail = '';
    child.stderr.setEncoding('utf8').on('data', (c: string) => { tail = (tail + c).slice(-300); });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${command} 失败（${code}）：${tail.trim().slice(-200)}`))));
  });
}

export class Learner {
  jobs: Job[] = [];
  /** 一首学完或没学成时通知（AI 工具用它告诉让学的那个会话） */
  readonly ended = new Set<(job: Job) => void>();
  private stopRunning: (() => void) | null = null;
  private busy = false;
  private readonly shutdown = new AbortController();
  private readonly manualPlans = new WeakMap<Job, Plan>();

  constructor(private readonly bili: Bili, private readonly options: LearnerOptions) {
    mkdirSync(options.songsDir, { recursive: true });
    try {
      const saved = JSON.parse(readFileSync(options.stateFile, 'utf8')) as Job[];
      // 上次没学完的（DSH 关了）重新排上
      this.jobs = saved.map((j) => {
        if (j.state === 'running') j = { ...j, state: 'queued', label: '排队中', progress: 0 };
        // 旧队列的普通学歌可以迁移到角色专属编号。没有明确目标的旧重学任务不可自动替换。
        if (j.state === 'queued' && !isLocalSource(j.bvid) && !j.relearn && j.take?.voice && j.id === versionId(j.bvid, j.page)) {
          j.id = versionId(j.bvid, j.page, j.take.voice);
        }
        return j;
      });
    } catch { /* 第一次用 */ }
    void this.next();
  }


  private save(): void {
    try { writeFileSync(this.options.stateFile, JSON.stringify(this.jobs, null, 1)); } catch { /* 存不了不影响学 */ }
    this.options.onChange();
  }

  private patch(job: Job, p: Partial<Job>): void {
    if (this.shutdown.signal.aborted) return;
    Object.assign(job, p);
    this.save();
  }

  retry(id: string): Job {
    const job = this.jobs.find(j => j.id === id);
    if (!job) throw new Error('找不到这次学歌记录，请重新选歌');
    if (job.state === 'running' || job.state === 'queued') return job;
    if (job.state !== 'failed') throw new Error('已经学会了，请去歌库播放');
    if (job.id !== learningId(job, job.page)) throw new Error('原记录已变化，请重新选歌');
    if (!job.take && this.options.manualPlan) {
      const current = this.options.manualPlan();
      if (!job.manualId || !current || manualId(current) !== job.manualId)
        throw new Error('手动配置已变化或原记录不完整，请重新选择音源和角色。原版已保留');
    }
    return this.learn(job);
  }

  learn(req: LearnRequest): Job {
    this.shutdown.signal.throwIfAborted();
    const page = Math.max(1, Math.floor(req.page ?? 1));
    const id = learningId(req, page);
    this.options.assertWritable?.(id);
    const active = this.jobs.find((j) => (j.state === 'queued' || j.state === 'running') &&
      (j.id === id || (j.bvid === req.bvid && j.page === page && j.take?.voice === req.take?.voice)));
    if (active) {
      if (active.id !== id || !!req.relearn !== !!active.relearn || req.take?.voice !== active.take?.voice || req.sourceMode !== active.sourceMode) {
        throw new Error('这首正在用其他设置学唱，请先在学歌记录里取消或等它唱完');
      }
      if (req.autoplay) active.autoplay = true;
      if (req.session) active.session = req.session;
      return active;
    }
    const manual = req.take ? undefined : this.options.manualPlan?.();
    let sourceTitle = req.sourceTitle;
    if (isLocalSource(req.bvid)) {
      if (!this.options.local) throw new Error('本地音源服务尚未准备好');
      if (req.localToken) sourceTitle = this.options.local.title(req.localToken);
      this.options.local.claim(req.bvid, page, req.localToken);
    }
    this.jobs = this.jobs.filter((j) => j.id !== id);
    const job: Job = {
      manualId: manualId(manual), take: req.take && structuredClone(req.take), maxSec: this.options.maxSec(), sourceTitle, sourceMode: req.sourceMode, targetId: req.targetId,
      id, bvid: req.bvid, page, title: req.title.trim().slice(0, 60) || req.bvid, artist: (req.artist ?? '').trim().slice(0, 40), who: '', cover: '',
      state: 'queued', label: '排队中', progress: 0, autoplay: req.autoplay ?? true, ...(req.session ? { session: req.session } : {}), ...(req.relearn ? { relearn: true } : {}), queuedAt: Date.now(),
    };
    if (manual) this.manualPlans.set(job, manual);
    this.jobs.push(job);
    const finished = this.jobs.filter((j) => j.state === 'done' || j.state === 'failed');
    if (finished.length > KEEP_FINISHED) {
      const drop = new Set(finished.slice(0, finished.length - KEEP_FINISHED));
      this.jobs = this.jobs.filter((j) => !drop.has(j));
    }
    this.save();
    void this.next();
    return job;
  }

  /** 取消：排队的直接拿掉，正在学的停掉 */
  cancel(id: string): boolean {
    if (this.shutdown.signal.aborted) return false;
    const job = this.jobs.find((j) => j.id === id);
    if (!job) return false;
    if (job.state === 'queued') {
      if (isLocalSource(job.bvid)) {
        this.patch(job, { state: 'failed', label: '已取消', reason: '取消了', endedAt: Date.now() });
        return true;
      }
      this.jobs = this.jobs.filter((j) => j !== job);
      this.save();
      return true;
    }
    if (job.state === 'running') {
      this.patch(job, { reason: '取消了' });
      this.stopRunning?.();
      return true;
    }
    this.jobs = this.jobs.filter((j) => j !== job);
    this.save();
    return true;
  }

  close(): void {
    // Leave the running record intact. The next instance restores it to the queue.
    this.shutdown.abort(new Error('学歌服务已关闭，请重新打开'));
    this.stopRunning?.();
  }

  private async next(): Promise<void> {
    if (this.busy || this.shutdown.signal.aborted) return;
    const job = this.jobs.find((j) => j.state === 'queued');
    if (!job) return;
    this.busy = true;
    this.patch(job, { state: 'running', startedAt: Date.now(), label: isLocalSource(job.bvid) ? '读取本地音轨' : STEPS[0].label, progress: 0, reason: undefined });
    try {
      await this.work(job);
      this.patch(job, { state: 'done', progress: 1, label: '学会了', endedAt: Date.now() });
    } catch (err) {
      this.patch(job, { state: 'failed', reason: job.reason === '取消了' ? '取消了' : (err as Error).message, endedAt: Date.now() });
    } finally {
      this.busy = false;
      this.stopRunning = null;
      if (!this.shutdown.signal.aborted) {
        for (const listener of this.ended) {
          try { listener(job); } catch { /* 通知失败不影响学下一首 */ }
        }
        void this.next();
      }
    }
  }

  private async work(job: Job): Promise<void> {
    // 重启恢复的持久化队列也要检查，不能把任意 ID 当成目标路径。
    if (!validId(job.id) || job.id !== learningId(job, job.page)) throw new Error('学歌版本已变化，请重新选择角色学唱');
    if (!job.take && this.options.manualPlan) {
      const manual = this.manualPlans.get(job) ?? this.options.manualPlan();
      if (!manual || !job.manualId || manualId(manual) !== job.manualId)
        throw new Error('手动配置已变化或原记录不完整，请重新选择音源和角色。原版已保留');
      this.manualPlans.set(job, manual);
    }
    const lack = this.manualPlans.has(job) ? null : await this.options.check(job.take);
    this.ensureActive(job);
    if (lack) throw new Error(lack);
    this.options.assertWritable?.(job.id, true);
    const library = new Library([this.options.songsDir]);
    const songs = await library.list();
    if (!job.relearn && job.take && songs.some(s => sameSource(s, job) && s.voiceId === job.take?.voice)) {
      throw new Error('该角色已学过这个版本，请直接播放或在对应角色下选择重学');
    }
    const previous = await library.audioPath(job.id);
    const learned = !!previous;
    const final = previous ? dirname(previous) : join(this.options.songsDir, job.id);
    if (lstatSync(final, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('歌曲目录不能是链接');
    if (!learned && existsSync(join(final, 'song.json'))) throw new Error('已有同名目录，请确认成品名为 mix.mp3 或只保留一个 MP3');
    if (learned && !job.relearn) {
      if (job.take || job.sourceMode) throw new Error('歌库已有这个版本，请选择其他角色开始新学，或明确选择重学');
      return;
    }
    if (job.relearn) {
      const song = await library.detail(job.id);
      if (!previous || !song || !sameSource(song, job) ||
          (!isLocalSource(job.bvid) && parseVideoRef(song.source)?.bvid !== job.bvid)) throw new Error('原版本已变化，请重新选择要重学的版本');
      if (song.voiceId !== job.take?.voice || (!job.take && existsSync(join(final, 'recipe.json')))) {
        throw new Error('原角色与所选角色不同或无法确认，已保留原版，请开始新学');
      }
    }
    this.ensureActive(job);
    const stamp = previous && savedStamp(previous);
    // 新角色先在隐藏目录中生成，防止 prepare.py 刚写出的 song.json 暂时占用旧版编号。
    // 未学完保留该角色专属的下载和进度，下次重试复用。
    const draft = job.take && !learned ? join(this.options.songsDir, '.learning-' + job.id) : final;
    if (lstatSync(draft, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('歌曲目录不能是链接');
    // 重学：先学到旁边的 .relearn-<id>（歌库不列点开头的目录），学成了再换掉旧的；没学成旧的还在
    const local = isLocalSource(job.bvid);
    const out = learned || local ? mkdtempSync(join(this.options.songsDir, `.relearn-${job.id}-`)) : draft;
    try {
      await this.learnInto(job, out);
      this.ensureActive(job);
      if (!previous) {
        if (out !== final) {
          if (existsSync(final) || (await library.list()).some(s => sameSource(s, job) && s.voiceId === job.take?.voice)) {
            throw new Error('学歌期间已有相同角色版本或同名目录，已保留原版');
          }
          this.ensureActive(job);
          renameSync(out, final);
        }
        if (local) return;
        try {
          organizeNewSong(this.options.songsDir, job.id);
        } catch (err) {
          // 成品已可播放，改名受阻（例如资源管理器占用）时保留原路径。
          console.warn('歌曲已学成，整理文件名失败', err);
        }
        return;
      }
      if (await library.audioPath(job.id) !== previous || savedStamp(previous) !== stamp) throw new Error('重学期间原版有变动，旧歌已保留');
      this.ensureActive(job);
      this.replaceSong(out, previous);
    } finally {
      if (learned || local) rmSync(out, { recursive: true, force: true });
    }
  }

  private ensureActive(job: Job) {
    this.shutdown.signal.throwIfAborted();
    if (job.reason === '取消了') throw new Error(job.reason);
  }

  private async download(job: Job, out: string, maxSec: number) {
    const info = await this.bili.info(job.bvid);
    this.ensureActive(job);
    if (!info) throw new Error('B 站上找不到这个视频（可能删了或者要登录才能看）');
    const part = info.parts.find((p) => p.page === job.page);
    if (!part) throw new Error('这个视频没有可以播放的分 P');
    this.patch(job, { who: info.up, cover: info.cover });
    if (part.durationSec > maxSec) throw new Error(`这首有 ${Math.round(part.durationSec / 60)} 分钟，太长了（最长 ${Math.round(maxSec / 60)} 分钟）`);

    mkdirSync(out, { recursive: true });
    const audio = join(out, 'source.m4a');
    if (!existsSync(audio)) {
      const src = await this.bili.audio(job.bvid, part.cid);
      this.ensureActive(job);
      if (!src) throw new Error('B 站没给这个视频的音频');
      const res = await fetch(src.url, { headers: src.headers, signal: AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(120_000)]) });
      if (!res.ok || !res.body) throw new Error(`音频下载失败（${res.status}）`);
      await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), createWriteStream(`${audio}.part`));
      this.ensureActive(job);
      renameSync(`${audio}.part`, audio);
    }
    return { audio, source: 'https://www.bilibili.com/video/' + job.bvid + '?p=' + part.page, title: info.title };
  }

  private async learnInto(job: Job, out: string): Promise<void> {
    this.ensureActive(job);
    const maxSec = job.maxSec ?? this.options.maxSec();
    const origin = isLocalSource(job.bvid) ? localOrigin(job.bvid, job.page) : undefined;
    const { audio, source, title } = origin
      ? { audio: this.options.local!.claim(job.bvid, job.page), source: 'singinglab:' + origin, title: job.sourceTitle || job.title }
      : await this.download(job, out, maxSec);
    this.ensureActive(job);
    this.patch(job, { progress: 3 / TOTAL, label: job.sourceMode === 'acapella' ? '准备清唱人声' : STEPS[1].label });
    const meta = { title: job.title, artist: job.artist, source, who: job.who };
    const plan = this.manualPlans.get(job) ?? await this.options.plan(out, job.take);
    this.ensureActive(job);
    if (job.manualId && manualId(plan) !== job.manualId) throw new Error('手动配置在学歌期间有变动，请重新选歌。原版已保留');
    if (origin && plan.remote) throw new Error('本地 MP4 仅在本机处理，请切换到本机学歌后重试');
    if (plan.remote) await this.prepareRemote(job, out, audio, { ...meta, source_title: title, source_mode: job.sourceMode }, plan, maxSec);
    else {
      await this.runPrepare(job, plan.python, [this.options.script, '--config', plan.config, '--audio', audio, '--out', out,
        `--title=${meta.title}`, `--artist=${meta.artist}`, `--source=${meta.source}`, `--source-title=${title}`, `--who=${meta.who}`, '--max-sec', String(maxSec),
        ...(origin ? ['--offline'] : []),
        ...(!job.take && job.sourceMode ? [`--source-mode=${job.sourceMode}`] : []),
        ...(plan.key !== null ? ['--key', String(plan.key)] : [])], plan.env);
    }
    this.ensureActive(job);
    if (!origin) rmSync(audio, { force: true });
    if (!existsSync(join(out, 'song.json')) || !existsSync(join(out, 'mix.mp3'))) throw new Error('学完了却没有生成歌曲文件');
    if (job.take || origin) {
      const file = join(out, 'song.json');
      const metadata = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      const ref = parseVideoRef(String(metadata.source ?? ''));
      if (origin ? metadata.source !== source : ref?.bvid !== job.bvid || (ref.page ?? 1) !== job.page) throw new Error('成品音源与学歌任务不符，未替换原版');
      if (origin) metadata.localOrigin = origin;
      if (job.take) Object.assign(metadata, { versionId: job.id, voiceId: job.take.voice, voice: job.take.voiceName || metadata.voice || job.take.voice });
      writeFileSync(file, JSON.stringify(metadata));
    }
  }

  private replaceSong(out: string, previous: string): void {
    const final = dirname(previous);
    if (basename(previous) !== 'mix.mp3') renameSync(join(out, 'mix.mp3'), join(out, basename(previous)));
    // 只替换这次生成的文件。Windows 正在播放的 MP3 可能被占用，失败时退回旧版本。
    const backup = mkdtempSync(join(this.options.songsDir, '.previous-'));
    const installed: string[] = [];
    try {
      for (const name of readdirSync(out)) {
        const target = join(final, name);
        if (existsSync(target)) renameSync(target, join(backup, name));
        renameSync(join(out, name), target);
        installed.push(name);
      }
    } catch (err) {
      for (const name of installed.reverse()) renameSync(join(final, name), join(out, name));
      for (const name of readdirSync(backup)) renameSync(join(backup, name), join(final, name));
      throw err;
    }
    rmSync(backup, { recursive: true, force: true });
  }

  /** 传音频过去，在那台机器上跑 prepare.py（那台机器的 sing.json 旁边要有同一套 prepare.py），把歌曲包取回来 */
  private async prepareRemote(job: Job, out: string, audio: string, meta: object, s: Plan, maxSec: number): Promise<void> {
    const at = s.remote.lastIndexOf(':');
    const host = at > 0 ? s.remote.slice(0, at) : s.remote, port = at > 0 ? s.remote.slice(at + 1) : '22';
    const ssh = ['-p', port, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', host];
    const scp = ['-P', port, '-q', '-o', 'BatchMode=yes'];
    const dir = s.config.slice(0, s.config.lastIndexOf('/'));
    const root = `${dir}/jobs/singinglab-${job.id}`;
    writeFileSync(join(out, 'meta.json'), JSON.stringify(meta));
    await run('ssh', [...ssh, `mkdir -p ${root}`]);
    await run('scp', [...scp, audio, join(out, 'meta.json'), `${host}:${root}/`]);
    this.ensureActive(job);
    await this.runPrepare(job, 'ssh', [...ssh,
      `${s.python} ${dir}/prepare.py --config ${s.config} --audio ${root}/source.m4a --out ${root}/out --meta ${root}/meta.json --max-sec ${maxSec}${s.key !== null ? ` --key ${s.key}` : ''}`], s.env);
    this.ensureActive(job);
    await run('scp', [...scp, `${host}:${root}/out/song.json`, `${host}:${root}/out/mix.mp3`, out]);
    rmSync(join(out, 'meta.json'), { force: true });
    await run('ssh', [...ssh, `rm -rf ${root}`]).catch(() => {});
  }

  private runPrepare(job: Job, command: string, args: string[], env: NodeJS.ProcessEnv): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env });
      // 低优先级：别抢前台（播放、DSH 本身）
      try { if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* 改不了就算了 */ }
      const timer = setTimeout(() => child.kill(), LEARN_TIMEOUT_MS);
      this.stopRunning = () => child.kill();
      let reason = '', tail = '', buffer = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        buffer += chunk;
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const raw of lines) {
          try {
            const line = JSON.parse(raw) as { step?: string; state?: string; reason?: string; vocalRoute?: Job['vocalRoute']; preciseSeparation?: boolean };
            if (line.step === 'source' && line.state === 'done') {
              this.patch(job, { vocalRoute: line.vocalRoute, preciseSeparation: line.preciseSeparation });
            }
            if (line.state === 'failed') reason = line.reason ?? '';
            const p = stepProgress(line);
            if (p) this.patch(job, p);
          } catch { /* 不是进度行 */ }
        }
      });
      child.stderr.setEncoding('utf8').on('data', (c: string) => { tail = (tail + c).slice(-500); });
      child.on('error', (err) => { clearTimeout(timer); reject(err); });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) return resolve();
        reject(new Error(reason || (code === null ? '学得太久，停了' : `学歌程序出错（${code}）：${tail.trim().slice(-200)}`)));
      });
    });
  }
}
