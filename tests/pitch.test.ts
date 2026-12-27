import { expect, it } from 'vitest';
import { compute, overview, type PitchDoc } from '../src/pitchdesk';

function example(): PitchDoc {
  const raw = new Float32Array(100).fill(440);
  raw.fill(880, 25, 30);
  raw.fill(220, 50, 65);
  return {
    raw,
    plan: new Float32Array(100).fill(440),
    state: { format: 1, key: -2, autoKey: -2, ops: [] },
    song: {
      id: 'test', title: '八度', artist: '', who: '', durationSec: 1, bvid: null,
      hasLyrics: false, keyShift: -2, learnedAt: 0, bpm: null, beats: [], downbeats: [],
      sections: [], lyrics: [], source: '',
    },
  };
}

it('修音报告统计双向八度修正，显示移调后的实际音名', () => {
  const report = overview(example());
  expect(report).toContain('自动修正八度 0.2 秒');
  expect(report).toContain('G4–G4');
});

it('可以单独恢复原测高音，保留其他帧的自动修正', () => {
  const doc = example();
  const { f } = compute(doc, [{ kind: 'source', source: 'raw', a: 25, b: 30 }]);
  expect(f[25]).toBe(880);
  expect(f[50]).toBe(440);
  expect(doc.plan?.[25]).toBe(440);
  expect(doc.raw[50]).toBe(220);
});
