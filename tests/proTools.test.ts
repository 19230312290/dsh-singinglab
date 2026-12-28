import { describe, expect, it } from 'vitest';
import type { EditOp, VocalEdit } from '../src/editor';
import { compose, hzOf, midiOf, scaleDegrees, snapMidi } from '../src/pitch';
import { checkEditOps, EditInputError, resolveVocalEdits } from '../src/vocalEdits';
import { cueLines, importCues, partsIn, patchRange, summarize, timeline, waveform } from '../src/ui/proTools';

const voices = [
  { id: 'a', name: '甲 · 唱歌版（默认）', index: true },
  { id: 'b', name: '乙', index: false },
];
const vocal = (a: number, b: number, settings: Partial<VocalEdit> = {}): VocalEdit => ({ kind: 'vocal', a, b, ...settings });
const header = '开始时间,结束时间,台词,主唱,同唱或回应\r\n';

describe('台词与人声对齐', () => {
  it('分唱表保留引号和逗号，校时后同时裁剪台词与主唱，回应不覆盖主唱', () => {
    const csv = '\uFEFF' + header + '0,1,"一, ""二""",甲,乙\r\n1,2,三,b,\r\n2,5,四,待补,\r\n5,6,尾,乙,';
    const result = importCues(csv, -.25, 3, voices, []);
    expect(result.lines).toEqual([
      { start: 0, end: .75, text: '一, "二"' },
      { start: .75, end: 1.75, text: '三' },
      { start: 1.75, end: 3, text: '四' },
    ]);
    expect(result.casts).toEqual([
      { start: 0, end: .75, voiceId: 'a' },
      { start: .75, end: 1.75, voiceId: 'b' },
    ]);
    expect([...result.missing]).toEqual(['待补']);
    expect(result.duets).toBe(1);
  });

  it('分唱 CSV 可附逐句处理，空值沿用模型，关闭检索的 0 保留，拒绝越界值与无索引角色', () => {
    const prefix = '开始时间,结束时间,台词,主唱,检索率%,增益dB,弱字%,清晰度%,去齿音%\n';
    const parse = (row: string) => importCues(prefix + row, 0, 3, voices, []);
    expect(parse('0,1,句,甲,36,-1.5,38,72,32').casts[0].settings).toEqual({
      indexRate: .36, gainDb: -1.5, level: .38, clarity: .72, deEss: .32,
    });
    expect(parse('0,1,句,乙,0,,,,').casts[0].settings).toEqual({ indexRate: 0 });
    expect(() => parse('0,1,句,乙,33')).toThrow(/索引/);
    expect(() => parse('0,1,句,甲,,-14')).toThrow(/超出/);
  });

  it('角色简称重名时保留文字，不擅自选中某一模型', () => {
    const duplicate = { ...voices[0], id: 'c', name: '甲 · 唱歌版 2' };
    const result = importCues(header + '0,1,测试,甲,', 0, 5, [...voices, duplicate], []);
    expect(result.lines).toHaveLength(1);
    expect(result.casts).toEqual([]);
    expect(result.missing.has('甲')).toBe(true);
  });

  it.each(['0,1,句,甲,\n0.9,2,句,乙,', '2,1,句,甲,', '0,1,"句,甲,', '6,7,句,甲,'])(
    '拒绝重叠、倒序、引号不闭合或全在曲外的分唱表 %s',
    body => expect(() => importCues(header + body, 0, 5, voices, [])).toThrow(),
  );

  it('没有时间戳的等行数台词按真实有声区间对齐，带时间戳时保留字幕时长', () => {
    const f = new Float32Array(400).fill(220, 30, 80).fill(220, 250, 310);
    const automatic = timeline([], f, 4);
    const txt = importCues('甲\n\n乙', 0, 4, voices, automatic);
    expect(txt.lines).toEqual([{ start: .3, end: .8, text: '甲' }, { start: 2.5, end: 3.1, text: '乙' }]);
    const srt = importCues('1\n00:00:00,100 --> 00:00:01,000\n甲', 0, 4, voices, automatic);
    expect(timeline(srt.lines, f, 4)).toEqual([{ a: 10, b: 100, text: '甲' }, { a: 250, b: 310, text: '' }]);
  });

  it('取最新台词快照，清空后恢复原词；台词和人声操作均不改变音高', () => {
    const initial = [{ start: 0, end: .5, text: '原' }];
    const lines = [{ ...initial[0], text: '改' }];
    const ops: EditOp[] = [{ kind: 'cues', a: 0, b: 50, lines }, vocal(10, 30, { voiceId: 'b', clarity: .7 })];
    const raw = new Float32Array(50).fill(220, 10, 40);
    expect(cueLines(ops, initial)).toEqual(lines);
    expect(cueLines([...ops, { kind: 'cues', a: 0, b: 50, lines: [] }], initial)).toEqual(initial);
    expect(compose(raw, null, ops)).toEqual(raw);
  });

  it('显示所有声道的真实峰值，静音轨不产生 NaN', () => {
    const channels = [Float32Array.of(.25, 0, 0, 0), Float32Array.of(0, 0, 0, -1)];
    const buffer = { length: 4, numberOfChannels: 2, getChannelData: (ch: number) => channels[ch] };
    expect(waveform(buffer, 2)).toEqual([.5, 1]);
    channels.forEach(c => c.fill(0));
    expect(waveform(buffer, 2)).toEqual([0, 0]);
  });
});

describe('局部人声调整', () => {
  it('跨两位角色与空隙调增益，不改变各自的检索率、角色和选区外声音', () => {
    const edits = [vocal(0, 30, { voiceId: 'a', indexRate: 0 }), vocal(40, 80, { voiceId: 'b', deEss: .3 })];
    const range = { a: 20, b: 60 };
    expect(partsIn(range, edits)).toEqual([{ ...edits[0], a: 20 }, vocal(30, 40), { ...edits[1], b: 60 }]);
    const delta = patchRange(range, edits, { gainDb: 3 });
    const result = resolveVocalEdits([...edits, ...delta], 100);
    expect(result).toEqual([
      { ...edits[0], b: 20 }, { ...edits[0], a: 20, gainDb: 3 },
      vocal(30, 40, { gainDb: 3 }), { ...edits[1], b: 60, gainDb: 3 }, { ...edits[1], a: 60 },
    ]);
    expect(patchRange(range, result, { gainDb: 3 })).toEqual([]);
    expect(summarize(range, result, voices, 'a', '甲')).toMatchObject({ text: '甲 → 乙', mixed: true, edited: true });
  });

  it('最后一次快照覆盖原区间，空设置还原，显式关闭检索保留，连续相同设置合并', () => {
    const ops = [
      vocal(-5, 75, { voiceId: 'a' }), vocal(20, 40, { voiceId: 'b' }),
      vocal(30, 60), vocal(60, 90, { indexRate: 0 }), vocal(90, 110, { indexRate: 0 }),
    ];
    expect(resolveVocalEdits(ops, 100)).toEqual([
      vocal(0, 20, { voiceId: 'a' }), vocal(20, 30, { voiceId: 'b' }), vocal(60, 100, { indexRate: 0 }),
    ]);
    expect(resolveVocalEdits(ops.slice(0, 1), 100)).toEqual([vocal(0, 75, { voiceId: 'a' })]);
  });

  it('拒绝路径、额外模型字段、非法区间和非有限或越界参数，允许边界值和 0 检索率', () => {
    const bad: EditOp[] = [
      vocal(1, 3, { voiceId: '../other' }), vocal(1, 3, { voiceId: 'C:\\other' }),
      { ...vocal(1, 3), rvcModel: 'trap.pth' } as VocalEdit,
      vocal(-1, 10), vocal(0, 11), vocal(.5, 4), vocal(2, 2), vocal(1, 2, { gainDb: -13 }),
      vocal(1, 2, { clarity: NaN }), vocal(1, 2, { level: Infinity }), vocal(1, 2, { indexRate: 1.01 }),
      { kind: 'cues', a: 0, b: 10, lines: [{ start: 1, end: .5, text: '倒序' }] },
      { kind: 'cues', a: 0, b: 10, lines: Array(2001).fill({ start: 0, end: .1, text: '句' }) },
      { kind: 'cues', a: 0, b: 10, lines: [{ start: 0, end: .1, text: '字'.repeat(2001) }] },
      { kind: 'tune', a: 0, b: 10, center: NaN, flatten: 0 },
      { kind: 'tune', a: 0, b: 10, center: 0, flatten: 2 },
      { kind: 'tune', a: 0, b: 10, center: 1, flatten: 0, drift: -1 },
      { kind: 'tune', a: 0, b: 10, center: 1, flatten: 0, scale: [0, 12] },
    ];
    for (const op of bad) expect(() => checkEditOps([op], 10)).toThrow(EditInputError);
    const good = vocal(0, 10, { voiceId: '甲', indexRate: 0, gainDb: 12, level: 1, deEss: 0 });
    expect(() => checkEditOps(Array(2000).fill(good), 10)).not.toThrow();
    expect(() => checkEditOps(Array(2001).fill(good), 10)).toThrow(/2000/);
  });
});

describe('音高校正宏', () => {
  const tune = (f: Float32Array, drift: number, flatten: number) =>
    compose(f, null, [{ kind: 'tune', a: 0, b: f.length, center: 0, drift, flatten }]);
  const excursion = (f: Float32Array) => {
    const midi = Array.from(f, midiOf);
    return Math.max(...midi) - Math.min(...midi);
  };

  it('缓慢的线性滑音只受漂移校正影响，单独压颤音不抹平滑音', () => {
    const f = Float32Array.from({ length: 101 }, (_, i) => hzOf(68.5 + i / 100));
    expect(excursion(tune(f, 1, 0))).toBeLessThan(.001);
    expect(excursion(tune(f, 0, 1))).toBeCloseTo(1, 4);
  });

  it('颤音压缩独立于漂移，合并跨停顿的两段也不会给静音填音高', () => {
    const f = Float32Array.from({ length: 151 }, (_, i) => hzOf(69 + .25 * Math.sin(2 * Math.PI * i / 15)));
    expect(excursion(tune(f, 0, 1).slice(20, -20))).toBeLessThan(.08);
    expect(excursion(tune(f, 1, 0).slice(20, -20))).toBeGreaterThan(.4);
    f.fill(0, 70, 80);
    const joined = compose(f, null, [
      { kind: 'join', a: 0, b: f.length },
      { kind: 'tune', a: 0, b: f.length, center: 1, drift: .7, flatten: .2 },
    ]);
    expect(joined.slice(70, 80)).toEqual(new Float32Array(10));
    expect(joined.every(Number.isFinite)).toBe(true);
  });

  it('音阶按听到的整曲移调反算，吸附处理跨八度和半音等距位置', () => {
    const scale = scaleDegrees(0, 'major', 2);
    expect(scale).toEqual([10, 0, 2, 3, 5, 7, 9]);
    expect(scaleDegrees(9, 'minor', -3)).toEqual([0, 2, 3, 5, 7, 8, 10]);
    expect(scaleDegrees(2, 'chromatic', 0)).toBeUndefined();
    expect(snapMidi(59.9, [0])).toBe(60);
    expect(snapMidi(61, scale)).toBe(62);
    const f = new Float32Array(40).fill(hzOf(60.8));
    const corrected = compose(f, null, [{ kind: 'tune', a: 0, b: f.length, center: 1, flatten: 0, drift: 0, scale }]);
    expect(midiOf(corrected[0])).toBeCloseTo(60, 4);
    expect(midiOf(f[0])).toBeCloseTo(60.8, 4);
  });
});
