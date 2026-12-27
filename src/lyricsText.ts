import type { LyricLine } from './library';

export const LYRICS_BYTES = 256 * 1024;
const MAX_LINES = 2000;
const stamp = /\[(\d{1,4}):([0-5]?\d)(?:[.:](\d{1,3}))?\]/g;
const cue = /^(?:(\d{1,3}):)?([0-5]\d):([0-5]\d)[.,](\d{1,3})\s*-->\s*(?:(\d{1,3}):)?([0-5]\d):([0-5]\d)[.,](\d{1,3})(?:\s.*)?$/;
const shortTime = /^(\d{1,4}:[0-5]?\d(?:\.\d{1,3})?)\s+(.+)$/;
const tooMany = () => new Error('歌词最多支持 2000 句');
const fraction = (s = '0') => Number('0.' + s);

export function decodeLyrics(bytes: Uint8Array) {
  if (bytes.length > LYRICS_BYTES) throw new Error('请选择 256 KB 以内的歌词文件');
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw new Error('无法识别文件编码，请另存为 UTF-8 或直接粘贴歌词'); }
}

/** 只在用户点「按标点分行」时转换，保留句尾标点和引号。 */
export function splitParagraph(text: string) {
  return text.replace(/([，。！？；、!?;…]+[”’」』】）"]*|[,.](?!\d))\s*/g, '$1\n').trim();
}

/** 原歌词只读，取每句起点生成可编辑的副本。 */
export function asLrc(lines: LyricLine[], words = lines.map(l => l.text)) {
  if (words.length !== lines.length) throw new Error('歌词句数和原词不一致');
  return lines.map(({ start }, i) => {
    const ms = Math.max(0, Math.round(start * 1000));
    const min = String(Math.floor(ms / 60000)).padStart(2, '0');
    const sec = (ms % 60000 / 1000).toFixed(3).padStart(6, '0');
    return '[' + min + ':' + sec + ']' + words[i].replace(/[\r\n]+/g, ' / ');
  }).join('\n');
}

function bccRows(text: string) {
  let data;
  try { data = JSON.parse(text.trim()); } catch { /* 下方统一提示 */ }
  if (!Array.isArray(data?.body)) throw new Error('请选择包含字幕的 B 站 BCC 文件');
  return data.body as { from: number; to: number; content: string }[];
}

/** 播放页预览和服务端保存共用同一套解析。shiftSec 为正时让歌词晚出现。 */
export function parseLyrics(text: string, durationSec: number, shiftSec = 0) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('请选择文件或粘贴歌词');
  if (new TextEncoder().encode(text).length > LYRICS_BYTES) throw new Error('歌词不能超过 256 KB');
  if (/[\0\uFFFD]/.test(text)) throw new Error('检测到乱码，请另存为 UTF-8 再导入');
  if (!Number.isFinite(shiftSec) || Math.abs(shiftSec) > 600) throw new Error('校时范围为 -600 到 600 秒');
  const duration = durationSec > 0 && Number.isFinite(durationSec) ? durationSec : Infinity;
  const rows = text.replace(/^\uFEFF/, '').split(/\r\n?|\n/).map(s => s.trim());
  const raw: LyricLine[] = [];
  let format: 'LRC' | 'SRT' | 'VTT' | 'BCC' | 'TXT';
  const put = (start: number, lyric: string, end = Infinity) => {
    if (!lyric) return;
    if (raw.length >= MAX_LINES) throw tooMany();
    if (lyric.length > 2000) throw new Error('单句歌词过长，请分行');
    raw.push({ start, end, text: lyric });
  };
  if (/^\s*\{/.test(text)) {
    format = 'BCC';
    for (const [i, row] of bccRows(text).entries()) {
      if (!Number.isFinite(row?.from) || !Number.isFinite(row.to) || row.from < 0 ||
        row.to <= row.from || typeof row.content !== 'string') throw new Error('第 ' + (i + 1) + ' 句字幕有误');
      put(row.from, row.content.trim().replace(/[\r\n]+/g, ' / '), row.to);
    }
  } else if (rows.some(s => s.includes('-->') || /^WEBVTT\b/.test(s))) {
    format = rows.some(s => /^WEBVTT\b/.test(s)) ? 'VTT' : 'SRT';
    const seconds = (m: RegExpExecArray, k: number) =>
      Number(m[k] || 0) * 3600 + Number(m[k + 1]) * 60 + Number(m[k + 2]) + fraction(m[k + 3]);
    for (let i = 0; i < rows.length; i++) {
      if (!rows[i] || /^\d+$/.test(rows[i])) continue;
      if (format === 'VTT') {
        if (/^(NOTE|STYLE|REGION)\b/.test(rows[i])) {
          while (rows[i + 1]) i++;
          continue;
        }
        if (/^(WEBVTT\b|Kind:|Language:|X-TIMESTAMP-MAP=)/.test(rows[i]) ||
          (!rows[i].includes('-->') && rows[i + 1]?.includes('-->'))) continue;
      }
      const m = cue.exec(rows[i]);
      if (!m || seconds(m, 5) <= seconds(m, 1)) throw new Error('第 ' + (i + 1) + ' 行字幕时间有误');
      const words: string[] = [];
      while (rows[i + 1] && !rows[i + 1].includes('-->') &&
        !(/^\d+$/.test(rows[i + 1]) && rows[i + 2]?.includes('-->'))) words.push(rows[++i]);
      const lyric = words.join(' / ').replace(/<\/?(?:[ibucv](?:[. ][^<>]*)?|\d[\d:.]*)>/gi, '').trim();
      put(seconds(m, 1), lyric, seconds(m, 5));
    }
  } else if (rows.some(s => /^\[\d+:/.test(s)) || rows.every(s => !s || shortTime.test(s))) {
    format = 'LRC';
    // LRC 中正 offset 表示提前，与界面的「延后」方向相反。
    const offset = Number(text.match(/\[offset:\s*([+-]?\d+)\]/i)?.[1] ?? 0) / 1000;
    for (const [i, source] of rows.entries()) {
      if (!source || /^\[[a-z]+:.*\]$/i.test(source)) continue;
      const row = source.replace(shortTime, '[$1]$2');
      const words = row.replace(stamp, '').replace(/<\d+:\d+(?:\.\d+)?>/g, '').trim();
      if (/^\[\d+:/.test(words)) throw new Error('第 ' + (i + 1) + ' 行歌词时间有误');
      for (const m of row.matchAll(stamp)) put(+m[1] * 60 + +m[2] + fraction(m[3]) - offset, words);
    }
  } else {
    format = 'TXT';
    if (!Number.isFinite(duration)) throw new Error('未获取到歌曲时长，请使用带时间轴的歌词');
    const words = rows.filter(s => s && !/^\[[a-z]+:.*\]$/i.test(s));
    const step = duration / words.length;
    words.forEach((s, i) => put(i * step, s, (i + 1) * step));
  }
  if (!raw.length) throw new Error('没有找到有效的歌词内容');
  // 先合并同一时刻的原文和翻译，再按下一句裁剪重叠部分。
  const merged: LyricLine[] = [];
  let size = 0;
  for (const line of raw.sort((a, b) => a.start - b.start)) {
    size += line.text.length;
    if (size > LYRICS_BYTES) throw new Error('重复时间戳过多，请精简歌词');
    const prev = merged.at(-1);
    if (prev && prev.start === line.start) {
      if (prev.text !== line.text) prev.text += ' / ' + line.text;
      prev.end = Math.max(prev.end, line.end);
    } else merged.push(line);
  }
  const lines: LyricLine[] = [];
  for (const [i, line] of merged.entries()) {
    const start = Math.max(0, line.start + shiftSec);
    const next = merged[i + 1]?.start ?? (duration === Infinity ? line.start + 5 : Infinity);
    const end = Math.min(duration, Math.min(next, line.end) + shiftSec);
    if (start < end) lines.push({ start, end, text: line.text });
  }
  if (!lines.length) throw new Error('歌词时间超出了歌曲范围，请检查时间轴或校时');
  return { format, lines };
}
