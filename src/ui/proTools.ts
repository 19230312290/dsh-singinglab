import { FPS, type Range } from '../pitch';
import { LYRICS_BYTES, parseLyrics } from '../lyricsText';
import { phrasesOf, type Phrase } from './phrases';
import type { EditData, EditOp, LyricLine, VocalEdit } from './api';

export type Voice = EditData['voices'][number];
export type Shape = Omit<VocalEdit, 'kind' | 'a' | 'b'>;
export const shortVoice = (s: string) => s.replace(/\s*·\s*唱歌版.*$/, '').trim();
export const timecode = (frame: number) => Math.floor(frame / 6000) + ':' + (Math.floor(frame / 100) % 60).toString().padStart(2, '0') + '.' + String(frame % 100).padStart(2, '0');
const colors = ['#94c9ff','#dabaff','#b3e693','#ffa7a4','#91acff','#f8a4d8','#a6afe6','#ffca85','#84cbd4',
  '#9be6ca','#efd9b3','#b4c6fa','#f6d68e','#78dfde','#cbb6ff','#cde7a9','#e0b7cf','#f6b68d'];
export const colorFor = (id: string) => colors[[...id].reduce((v, c) => (v * 33 + c.charCodeAt(0)) >>> 0, 0) % colors.length];

export function cueLines(ops: EditOp[], initial: LyricLine[]) {
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i];
    if (op.kind === 'cues') return op.lines.length ? op.lines : initial;
  }
  return initial;
}

/** 专业页保留字幕给出的辅音、气声和句尾。无字幕区域仍可按干声基频选句。 */
export function timeline(lines: LyricLine[], f: Float32Array, seconds: number): Phrase[] {
  const end = Math.min(f.length, Math.round(seconds * FPS));
  const tagged = lines.filter(l => Number.isFinite(l.start) && l.text?.trim() && l.start < seconds)
    .map(l => ({ a: Math.max(0, Math.round(l.start * FPS)), b: Math.round(l.end * FPS), text: l.text.trim() }))
    .sort((x, y) => x.a - y.a).filter((l, i, all) => !i || l.a !== all[i - 1].a);
  if (!tagged.length) return phrasesOf([], f, seconds);
  const gaps = phrasesOf(lines, f, seconds).filter(l => !l.text && l.b - l.a >= 20);
  const cues = tagged.map((l, i) => {
    const next = Math.min(end, tagged[i + 1]?.a ?? end);
    return { ...l, b: l.b > l.a ? Math.min(next, l.b) : next };
  }).filter(l => l.b > l.a);
  return [...cues, ...gaps].sort((x, y) => x.a - y.a);
}

export function partsIn(range: Range, edits: VocalEdit[]): VocalEdit[] {
  const out: VocalEdit[] = [];
  let pos = range.a;
  for (const e of edits) {
    if (e.b <= range.a || e.a >= range.b) continue;
    if (pos < e.a) out.push({ kind: 'vocal', a: pos, b: e.a });
    pos = Math.min(e.b, range.b);
    out.push({ ...e, a: Math.max(e.a, range.a), b: pos });
  }
  if (pos < range.b) out.push({ kind: 'vocal', a: pos, b: range.b });
  return out;
}

/** 只改用户动过的参数。例如跨两位角色抬高电平时，不会把两人合并成同一人。 */
export function patchRange(range: Range, edits: VocalEdit[], patch: Shape): VocalEdit[] {
  const out: VocalEdit[] = [];
  for (const p of partsIn(range, edits)) {
    const op = { ...p, ...patch };
    if (Object.keys(patch).some(k => p[k as keyof Shape] !== op[k as keyof Shape])) out.push(op);
  }
  return out;
}

export function summarize(range: Range, edits: VocalEdit[], voices: Voice[], global: string, name: string) {
  const parts = partsIn(range, edits);
  const ids = Array.from(new Set(parts.map(e => e.voiceId || global)));
  const text = ids.map(id => shortVoice(voices.find(v => v.id === id)?.name || (id && id !== global ? '角色已移除' : name || '原角色'))).join(' → ');
  return { text, id: ids[0] ?? global, mixed: ids.length > 1, edited: parts.some(p => !!p.voiceId || p.gainDb || p.clarity || p.level || p.deEss || p.indexRate !== undefined) };
}

function parseCSV(body: string) {
  const rows: string[][] = [];
  let cell = '', quoted = false, row: string[] = [];
  for (let i = 0; i <= body.length; i++) {
    const c = body[i] ?? '\n';
    if (c === '"') {
      if (quoted && body[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted;
    } else if (!quoted && (c === ',' || c === '\n')) {
      row.push(cell.trim()); cell = '';
      if (c === '\n') { if (row.some(Boolean)) rows.push(row); row = []; }
    } else if (c !== '\r') cell += c;
  }
  if (quoted) throw new Error('CSV 内有未闭合的引号');
  return rows;
}
export function importCues(text: string, offset: number, seconds: number, voices: Voice[], automatic: Phrase[]) {
  const clean = text.replace(/^\uFEFF/, '').trim();
  if (!Number.isFinite(offset) || Math.abs(offset) > 600) throw new Error('校时应在 ±600 秒内');
  const casts: { start: number; end: number; voiceId: string; settings?: Shape }[] = [];
  const missing = new Set<string>();
  let duets = 0;
  if (!/^开始时间,结束时间,/.test(clean)) {
    const result = parseLyrics(clean, seconds, offset);
    const natural = clean.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (result.format === 'TXT' && natural.length === automatic.length && !offset) {
      return { format: '按人声逐行匹配', lines: automatic.map(({ a, b }, i) => ({ start: a / FPS, end: b / FPS, text: natural[i] })), casts, missing, duets };
    }
    return { ...result, casts, missing, duets };
  }
  if (new TextEncoder().encode(clean).length > LYRICS_BYTES) throw new Error('分唱表不能超过 256 KB');
  const [header, ...rows] = parseCSV(clean);
  const idx = (s: string) => header.indexOf(s);
  const lines: LyricLine[] = [];
  if (!rows.length || rows.length > 2000) throw new Error('分唱表应有 1–2000 句');
  for (const [i, r] of rows.entries()) {
    const a = Number(r[0]) + offset, b = Number(r[1]) + offset;
    const words = r[idx('日文')] || r[idx('台词')] || r[idx('中文')];
    if (!words || !r[0] || !r[1] || !Number.isFinite(a) || !Number.isFinite(b) || !(b > a) || words.length > 2000)
      throw new Error('分唱表第 ' + (i + 2) + ' 行缺少有效的秒数或台词');
    if (b <= 0 || a >= seconds) continue;
    const start = Math.max(0, a), end = Math.min(b, seconds);
    if (start < (lines.at(-1)?.end ?? 0)) throw new Error('第 ' + (i + 2) + ' 行时间重叠，请按起点排列主唱');
    lines.push({ start, end, text: words });
    const singer = r[idx('主唱')];
    if (r[idx('同唱或回应')]) duets++;
    if (!singer) continue;
    const found = voices.filter(v => v.id === singer || v.name === singer || shortVoice(v.name) === singer);
    if (found.length !== 1) { missing.add(singer); continue; }
    // 数值列全部可选。检索率 0 表示关闭，空单元格则沿用角色默认值。
    const settings: Shape = {};
    for (const [column, key] of [['增益dB','gainDb'],['检索率%','indexRate'],['弱字%','level'],['清晰度%','clarity'],['去齿音%','deEss']] as const) {
      const cell = r[idx(column)];
      if (!cell) continue;
      const v = Number(cell);
      if (!Number.isFinite(v) || (key === 'gainDb' ? v < -12 || v > 12 : v < 0 || v > 100))
        throw new Error('第 ' + (i+2) + ' 行的' + column + '超出范围');
      if (key === 'indexRate' && v > 0 && !found[0].index) throw new Error('第 ' + (i+2) + ' 行的角色没有可用索引');
      settings[key] = key === 'gainDb' ? v : v / 100;
    }
    casts.push({ start, end, voiceId: found[0].id, ...(Object.keys(settings).length ? { settings } : {}) });
  }
  if (!lines.length) throw new Error('没有落在本曲范围内的台词');
  return { format: '分唱 CSV', lines, casts, missing, duets };
}

/** 取真实分轨的多声道峰值。限制分辨率，不在 React 状态内保存 PCM。 */
export function waveform(buf: Pick<AudioBuffer, 'length' | 'numberOfChannels' | 'getChannelData'>, bins: number) {
  const size = Math.min(buf.length, Math.max(1, Math.round(bins)));
  const peaks = new Array<number>(size).fill(0);
  let max = 0;
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const pcm = buf.getChannelData(ch);
    for (let k = 0; k < size; k++) {
      const end = Math.floor((k + 1) * pcm.length / size);
      let peak = peaks[k];
      for (let i = Math.floor(k * pcm.length / size); i < end; i++) peak = Math.max(peak, Math.abs(pcm[i]));
      peaks[k] = peak; max = Math.max(max, peak);
    }
  }
  return max ? peaks.map(p => Math.sqrt(p / max)) : peaks;
}
