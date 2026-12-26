import { describe, expect, it } from 'vitest';
import { phraseAt, phrasesOf } from '../src/ui/phrases';
import { compose } from '../src/pitch';

describe('简单修音的选句', () => {
  const first = { start: 1, end: 2, text: '海风' };
  const second = { start: 3, end: 5, text: '来信' };
  const voice = () => new Float32Array(600).fill(220, 100, 200).fill(330, 300, 480);
  it('按时间整理歌词，去掉没有音高的头尾和重复时间', () => {
    const lines = phrasesOf([second, first, first], voice(), 6);
    expect(lines).toEqual([{ text: '海风', a: 100, b: 200 }, { text: '来信', a: 300, b: 480 }]);
    expect([0, 100, 199, 200, 310, 600].map(f => phraseAt(lines, f))).toEqual([0, 0, 0, 1, 1, 1]);
  });
  it('没有歌词时按人声停顿分句，静音不生成选项', () => {
    expect(phrasesOf([], voice(), 6)).toEqual([{ text: '', a: 100, b: 200 }, { text: '', a: 300, b: 480 }]);
    expect(phrasesOf([first], new Float32Array(600), 6)).toEqual([]);
    expect(phraseAt([], 0)).toBe(-1);
  });
  it('缺失部分歌词仍能选择之前和之后的人声', () => {
    expect(phrasesOf([first], voice(), 6).map(s => s.text)).toEqual(['海风', '']);
    expect(phrasesOf([second], voice(), 6).map(s => s.text)).toEqual(['', '来信']);
  });
  it('截断重叠时间，长句不越过音频或 8 秒', () => {
    const p = new Float32Array(2600).fill(220);
    const lines = phrasesOf([{ ...first, start: 0, end: 24 }, { ...second, end: 45 }], p, 24);
    expect(lines.map(s => [s.a, s.b])).toEqual([[0, 300], [300, 1100], [1100, 1900], [1900, 2400]]);
  });
  it('漏标结束时间、异常时间或无效空行不会卡住分段', () => {
    const lines = phrasesOf([{ ...first, end: NaN }, { ...first, start: Infinity }, { ...second, text: '  ' }], voice(), 6);
    expect(lines[0].a).toBe(100);
    expect(lines.at(-1)?.b).toBe(480);
  });
  it('调整只改变选中片段的有声帧', () => {
    const f0 = voice();
    f0.fill(0, 360, 370);
    const { a, b } = phrasesOf([first, second], f0, 6)[1];
    const after = compose(f0, null, [{ a, b, kind: 'shift', semitones: -1 }]);
    expect(after[110]).toBe(220);
    expect(after[325]).toBeCloseTo(330 * 2 ** (-1 / 12));
    expect(after[365]).toBe(0);
  });
});
