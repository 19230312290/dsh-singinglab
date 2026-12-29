/**
 * 修音页的宿主端：管着 assets/sing/edit_worker.py 这个常驻进程（声音模型只加载一次，渲染一句不到一秒）。
 * 第一次用时启动，5 分钟没人用就关掉（放掉显存）。一次只办一件事，按顺序排。
 *
 * 一首歌能不能修，看它目录里有没有 edit/（学歌时留下的干声、原人声、和声、伴奏、音高）。
 * 以前学的歌没有，要重学一遍。
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { compose } from './pitch';
import { checkEditOps, EditInputError, type VocalEdit } from './vocalEdits';
export type { VocalEdit } from './vocalEdits';

const IDLE_MS = 5 * 60_000;
const CALL_TIMEOUT_MS = 5 * 60_000;

export interface WorkerRuntime { python: string; env: NodeJS.ProcessEnv }

interface Pending { resolve(v: any): void; reject(e: Error): void; timer: NodeJS.Timeout }

export class EditWorker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private python = '';
  private disposed = false;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private idle: NodeJS.Timeout | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly script: string) {}

  /** 在队列内取走结果，防止下一条命令覆盖同名的临时文件。 */
  call<T = any>(rt: WorkerRuntime, msg: Record<string, unknown>, consume?: (reply: any) => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const reply = await this.send<T>(rt, msg);
      return consume ? consume(reply) : reply;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  close(): void {
    this.disposed = true;
    this.stopChild();
  }

  private stopChild(): void {
    const child = this.child;
    if (child) {
      this.failed(child, new Error('修音进程已关闭'));
      child.kill();
    }
    if (this.idle) clearTimeout(this.idle);
  }

  private failed(child: ChildProcessWithoutNullStreams, error: Error): void {
    // 切换解释器或超时后，上一进程的退出消息可能晚于下一次启动。
    if (this.child !== child) return;
    this.child = null;
    for (const [id, p] of this.pending) {
      this.pending.delete(id);
      clearTimeout(p.timer);
      p.reject(error);
    }
  }

  private start(rt: WorkerRuntime): ChildProcessWithoutNullStreams {
    if (this.disposed) throw new Error('修音进程已关闭');
    if (this.child && this.python === rt.python) return this.child;
    this.stopChild();
    const child = spawn(rt.python, [this.script], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...rt.env, PYTHONUNBUFFERED: '1' } });
    this.child = child;
    this.python = rt.python;
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (c: string) => { stderr = (stderr + c).slice(-2000); });
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (this.child !== child) return;
      let reply: any;
      try { reply = JSON.parse(line); } catch { return; }
      if (!reply || typeof reply !== 'object') return;
      const p = this.pending.get(reply.id);
      if (!p) return;
      this.pending.delete(reply.id);
      clearTimeout(p.timer);
      if (reply.ok) p.resolve(reply);
      else p.reject(new Error(reply.error ?? '修音进程出错了'));
    });
    child.on('exit', (code) => {
      const tail = stderr.trim().split('\n').slice(-3).join(' ');
      this.failed(child, new Error(`修音进程退出了（${code}）${tail ? `：${tail.slice(-300)}` : ''}`));
    });
    // 找不到解释器时 Node 只保证发出 error，不一定会发出 exit。
    child.on('error', () => this.failed(child, new Error('修音进程无法启动，请检查引擎安装和 Python 路径')));
    child.stdin.on('error', () => {
      if (this.child !== child) return;
      this.failed(child, new Error('无法连接修音进程，请重新试听'));
      child.kill();
    });
    return child;
  }

  private send<T>(rt: WorkerRuntime, msg: Record<string, unknown>): Promise<T> {
    const child = this.start(rt);
    if (this.idle) clearTimeout(this.idle);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('修音进程太久没回话'));
        this.stopChild();
      }, CALL_TIMEOUT_MS);
      this.pending.set(id, {
        resolve: (v) => { this.armIdle(); resolve(v); },
        reject: (e) => { this.armIdle(); reject(e); },
        timer,
      });
      child.stdin.write(`${JSON.stringify({ ...msg, id })}\n`);
    });
  }

  private armIdle(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stopChild(), IDLE_MS);
    this.idle.unref?.();
  }
}

/** 修音页存的东西：整首升几个半音、做过哪些改动（重新打开时接着改） */
export interface EditState {
  format: 1;
  autoKey: number;
  key: number;
  voiceFocus?: boolean;
  keyScores?: Record<string, number>;
  ops: EditOp[];
}

/** 一次改动：一段时间（10 ms 一帧）里的音高怎么处理 */
export type EditOp =
  | VocalEdit
  | { kind: 'cues'; a: number; b: number; lines: Array<{ start: number; end: number; text: string }> }
  | { a: number; b: number; kind: 'shift'; semitones: number }
  | { a: number; b: number; kind: 'source'; source: 'raw' | 'plan' }
  /** 手画的音高线：从第 a 帧起每帧的音高（Hz，取整到 0.1）；只改原来有声音的帧 */
  | { a: number; b: number; kind: 'draw'; hz: number[] }
  /** 对准：这一段里每个音整体挪到最近的半音（颤音、滑音都留着） */
  | { a: number; b: number; kind: 'snap' }
  /** 像 Melodyne 的音高校正：每个音的中心往最近的半音挪 center（0–1），音里的起伏（颤音、漂移）压平 flatten（0–1） */
  | { a: number; b: number; kind: 'tune'; center: number; flatten: number; drift?: number; scale?: number[] }
  /** 剪刀：在第 a 帧把音符剪成两个（b = a + 1）。不改音高，只改「哪些帧算一个音」 */
  | { a: number; b: number; kind: 'cut' }
  /** 合并：这一段里碰到的音符并成一个（拖、对准都当一个音） */
  | { a: number; b: number; kind: 'join' };

export const editDir = (songDir: string) => join(songDir, 'edit');

export async function hasEdit(songDir: string): Promise<boolean> {
  return stat(join(editDir(songDir), 'dry.flac')).then((s) => s.isFile(), () => false);
}

function readKey(value: unknown): number {
  const key = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (typeof key !== 'number' || !Number.isFinite(key) || Math.abs(key) > 24)
    throw new EditInputError('升降调数值无效');
  return key;
}

export async function readEditState(songDir: string, frames = Number.MAX_SAFE_INTEGER): Promise<EditState> {
  const text = await readFile(join(editDir(songDir), 'edit.json'), 'utf8');
  try {
    const raw = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new EditInputError('文件格式有误');
    if (raw.format !== undefined && raw.format !== 1) throw new EditInputError('版本不兼容，请用保存它的版本打开');
    if (raw.ops === undefined && ((raw.key === undefined && raw.autoKey === undefined) ||
        Object.keys(raw).some(k => !['format', 'key', 'autoKey', 'keyScores', 'voiceFocus'].includes(k))))
      throw new EditInputError('找不到可识别的修音步骤');
    if (raw.voiceFocus !== undefined && typeof raw.voiceFocus !== 'boolean')
      throw new EditInputError('角色声线设置无效');
    const autoKey = raw.autoKey === undefined ? 0 : readKey(raw.autoKey);
    const key = raw.key === undefined ? autoKey : readKey(raw.key);
    const ops = raw.ops === undefined ? [] : raw.ops;
    checkEditOps(ops, frames);
    return { format: 1, autoKey, key, keyScores: raw.keyScores, voiceFocus: raw.voiceFocus === true, ops };
  } catch (err) {
    const reason = err instanceof EditInputError ? err.message : '文件内容不完整';
    throw new EditInputError(`修音记录无法打开（${reason}）。原文件已保留，如有损坏可从备份恢复 edit.json。`);
  }
}

export function checkPitch(pitch: Float32Array): Float32Array {
  if (!pitch.length || pitch.some(hz => !Number.isFinite(hz) || hz < 0))
    throw new EditInputError('修音记录含有无效音高，原文件已保留。请撤销异常改动或从备份恢复。');
  return pitch;
}

export async function readEditTracks(dir: string) {
  const edit = editDir(dir);
  const [raw, plan] = await Promise.all([readNpy(join(edit, 'raw.npy')), readNpy(join(edit, 'plan.npy'))]);
  if (!raw) throw new EditInputError('这首的音高读不到');
  const state = await readEditState(dir, (plan ?? raw).length);
  // 单次移调可能合法，叠加后仍可能溢出。避免把无效音高送入编辑器。
  checkPitch(state.ops.length ? compose(raw, plan, state.ops) : plan ?? raw);
  return { raw, plan, state };
}

/** 读 numpy 的 .npy（一维 float32/float64），转成 float32 */
export async function readNpy(file: string): Promise<Float32Array | null> {
  const buf = await readFile(file).catch(() => null);
  if (!buf || buf.toString('latin1', 1, 6) !== 'NUMPY') return null;
  const major = buf[6];
  const headerLen = major === 1 ? buf.readUInt16LE(8) : buf.readUInt32LE(8);
  const start = (major === 1 ? 10 : 12) + headerLen;
  const header = buf.toString('latin1', major === 1 ? 10 : 12, start);
  const descr = /'descr':\s*'([<>|]?)(f4|f8)'/.exec(header)?.[2];
  const body = buf.subarray(start);
  if (descr === 'f4') return new Float32Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength));
  if (descr === 'f8') {
    const f64 = new Float64Array(body.buffer.slice(body.byteOffset, body.byteOffset + (body.byteLength - (body.byteLength % 8))));
    return Float32Array.from(f64);
  }
  return null;
}

export const b64 = (a: Float32Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');
