import { FPS, type Range } from '../pitch';
import type { LyricLine } from '../library';

export interface Phrase extends Range { text: string }

/** 句子始终根据未编辑的轨道划分。先按歌词起止分区，漏标的人声也能单独选到。 */
export function phrasesOf(lines: LyricLine[], pitch: Float32Array, duration: number): Phrase[] {
  const end = Math.min(pitch.length, Math.round(duration * FPS));
  const cues = lines.filter(l => Number.isFinite(l.start) && l.start < duration && l.text?.trim())
    .map(l => ({ a: Math.max(0, Math.round(l.start * FPS)), b: Math.round(l.end * FPS), text: l.text.trim() }))
    .sort((x, y) => x.a - y.a)
    .filter((l, i, all) => !i || l.a !== all[i - 1].a);
  const out: Phrase[] = [];
  const add = (a: number, b: number, text = '') => {
    // 长句和无词部分按最长 8 秒拆分，优先在换气处断开。
    while (a < b) {
      while (a < b && !(pitch[a] > 0)) a++;
      if (a >= b) break;
      let cut = Math.min(b, a + 8 * FPS);
      let last = a;
      for (let i = a; i < cut; i++) {
        if (pitch[i] > 0) last = i;
        else if (i - last >= (text ? 1.5 : .6) * FPS) { cut = i; break; }
      }
      if (cut < b && cut - a === 8 * FPS) {
        for (let i = cut - 1; i >= a + 5 * FPS; i--) {
          if (!(pitch[i] > 0)) { cut = i + 1; break; }
        }
      }
      let stop = cut;
      while (stop > a && !(pitch[stop - 1] > 0)) stop--;
      if (stop - a >= 4) out.push({ a, b: stop, text });
      a = cut;
    }
  };
  add(0, cues[0]?.a ?? end);
  cues.forEach((cue, i) => {
    const next = Math.min(end, cues[i + 1]?.a ?? end);
    const stop = cue.b > cue.a ? Math.min(next, cue.b) : next;
    add(cue.a, stop, cue.text);
    add(stop, next);
  });
  return out;
}

/** 从播放页进来，默认对准正在唱的那句。间奏中优先选下一句。 */
export function phraseAt(phrases: Phrase[], frame: number) {
  const i = phrases.findIndex(p => p.b > frame);
  return i < 0 ? phrases.length - 1 : i;
}
