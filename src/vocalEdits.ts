import type { EditOp } from './editor';

/** 每次提交完整的选区快照。省略角色即跟随整首；显式的 0 检索率表示关闭检索。 */
export interface VocalEdit {
  kind: 'vocal';
  a: number;
  b: number;
  voiceId?: string;
  gainDb?: number;
  clarity?: number;
  deEss?: number;
  level?: number;
  indexRate?: number;
}

const fields = ['gainDb', 'clarity', 'deEss', 'level', 'indexRate'] as const;
const keys = new Set<string>(['kind', 'a', 'b', 'voiceId', ...fields]);

export class EditInputError extends Error {}

function inRange(n: unknown, min: number, max: number): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max;
}

/** 客户端只能指定声音库中的 ID。模型路径及参数由宿主从本机清单解析。 */
export function checkVoiceId(id: unknown) {
  if (id === undefined || id === '') return;
  if (typeof id !== 'string' || !id.trim() || id.length > 255 || id === '.' || id === '..' || /[\\/:\u0000-\u001f]/u.test(id))
    throw new EditInputError('请选择声音库里的角色，不能传入文件路径');
}

/** 宿主在试听和写盘前校验。旧的音高操作仍按原格式使用，不丢弃任何历史步骤。 */
export function checkEditOps(ops: EditOp[], frames: number): void {
  if (!Array.isArray(ops)) throw new EditInputError('修音记录格式不正确');
  if (ops.length > 2000) throw new EditInputError('超过 2000 步修音记录，未能保存全部改动，请先撤销部分操作');
  for (const op of ops) {
    if (!op || typeof op.kind !== 'string') throw new EditInputError('修音记录格式不正确');
    if (!Number.isSafeInteger(op.a) || !Number.isSafeInteger(op.b) || op.a < 0 || op.b <= op.a || op.b > frames)
      throw new EditInputError('选段超出音轨或长度为零，请重新框选');
    if (op.kind === 'vocal') {
      if (Object.keys(op).some(k => !keys.has(k))) throw new EditInputError('人声设置含有不支持的字段');
      checkVoiceId(op.voiceId);
      for (const k of fields) {
        if (op[k] !== undefined && !inRange(op[k], k === 'gainDb' ? -12 : 0, k === 'gainDb' ? 12 : 1))
          throw new EditInputError('人声参数超出范围，请检查增益和处理强度');
      }
    } else if (op.kind === 'cues') {
      if (!Array.isArray(op.lines) || op.lines.length > 2000 || op.lines.some(l => !l || typeof l.text !== 'string' ||
          !l.text.trim() || l.text.length > 2000 || !Number.isFinite(l.start) ||
          !Number.isFinite(l.end) || l.start < 0 || l.end <= l.start))
        throw new EditInputError('台词需要文字和有效的起止时间');
    } else if (op.kind === 'tune') {
      if (!inRange(op.center, 0, 1) || !inRange(op.flatten, 0, 1)) throw new EditInputError('音高校正强度超出范围');
      if (op.drift !== undefined && !inRange(op.drift, 0, 1)) throw new EditInputError('漂移校正强度超出范围');
      if (op.scale !== undefined && (!Array.isArray(op.scale) || op.scale.length > 12 || op.scale.some(n => !Number.isInteger(n) || n < 0 || n > 11)))
        throw new EditInputError('音阶设置不正确');
    } else if (op.kind === 'shift') {
      // 自由拖动可超过快捷键的两八度。拒绝超出整个 MIDI 音域的移调。
      if (!inRange(op.semitones, -127, 127)) throw new EditInputError('移调幅度无效');
    } else if (op.kind === 'source') {
      if (op.source !== 'raw' && op.source !== 'plan') throw new EditInputError('音高来源无效');
    } else if (op.kind === 'draw') {
      if (!Array.isArray(op.hz) || op.hz.length !== op.b - op.a || op.hz.some(hz => !inRange(hz, 0, 20000)))
        throw new EditInputError('手画音高线缺失或数值无效');
    } else if (op.kind !== 'snap' && op.kind !== 'cut' && op.kind !== 'join') {
      throw new EditInputError('含有当前版本不支持的修音操作');
    }
  }
}

function same(x: VocalEdit, y: VocalEdit) {
  return x.voiceId === y.voiceId && fields.every(k => x[k] === y[k]);
}

/** 保留可撤销的原始记录，按最后一次设置覆盖前面的区间。只传最终不相交的有处理段落给引擎。 */
export function resolveVocalEdits(ops: readonly EditOp[], frames: number): VocalEdit[] {
  const out: VocalEdit[] = [];
  if (!(frames > 0)) return out;
  for (const op of ops) {
    if (op.kind !== 'vocal') continue;
    const a = Math.max(0, op.a), b = Math.min(frames, op.b);
    if (!(a < b)) continue;
    const edit: VocalEdit = { kind: 'vocal', a, b };
    if (op.voiceId) edit.voiceId = op.voiceId;
    for (const k of fields) {
      const v = op[k];
      if (v !== undefined && (v !== 0 || k === 'indexRate')) edit[k] = v;
    }
    let i = 0, high = out.length;
    while (i < high) {
      const m = (i + high) >>> 1;
      if (out[m].b <= a) i = m + 1;
      else high = m;
    }
    let j = i;
    while (j < out.length && out[j].a < b) j++;
    const pieces: VocalEdit[] = [];
    if (i < j && out[i].a < a) pieces.push({ ...out[i], b: a });
    if (edit.voiceId || fields.some(k => edit[k] !== undefined)) pieces.push(edit);
    if (i < j && out[j - 1].b > b) pieces.push({ ...out[j - 1], a: b });
    out.splice(i, j - i, ...pieces);
  }
  const merged: VocalEdit[] = [];
  for (const edit of out) {
    const prev = merged.at(-1);
    if (prev && prev.b === edit.a && same(prev, edit)) prev.b = edit.b;
    else merged.push(edit);
  }
  return merged;
}
