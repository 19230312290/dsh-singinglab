import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkPitch, readEditState, type EditOp } from '../src/editor';
import { compose } from '../src/pitch';
import { checkEditOps, EditInputError } from '../src/vocalEdits';

describe('打开历史修音记录', () => {
  let dir: string, file: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sing-edit-'));
    await mkdir(join(dir, 'edit'));
    file = join(dir, 'edit', 'edit.json');
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('兼容 BOM、缺少版本号、字符串调号，以及手画音高中的空白帧', async () => {
    const ops = [{ kind: 'draw', a: 0, b: 2, hz: [0, 220.5] }, { kind: 'shift', a: 1, b: 2, semitones: -.25 }];
    const content = '\ufeff' + JSON.stringify({ autoKey: '-2', key: '0', ops });
    await writeFile(file, content);
    expect(await readEditState(dir, 2)).toMatchObject({ format: 1, autoKey: -2, key: 0, voiceFocus: false, ops });
    expect(await readFile(file, 'utf8')).toBe(content);
    await writeFile(file, '{"autoKey":"2"}');
    expect(await readEditState(dir)).toMatchObject({ autoKey: 2, key: 2, ops: [] });
  });

  it('遇到未知版本或损坏的记录会保留原件并说明如何恢复', async () => {
    for (const content of ['{', '{}', 'null', '[]', '"bad"', '{"format":9001}', '{"key":"9e999"}',
      '{"format":1,"key":0,"steps":[{}]}', '{"ops":[],"voiceFocus":"false"}',
      '{"key":true}', '{"ops":{}}', '{"ops":null}', '{"ops":[{"a":0,"b":3,"kind":"snap"}]}',
      '{"ops":[{"a":0,"b":1,"kind":"future"}]}']) {
      await writeFile(file, content);
      await expect(readEditState(dir, 2)).rejects.toThrow(/修音记录.*保留.*备份/);
      expect(await readFile(file, 'utf8')).toBe(content);
    }
  });

  it('每步合法时也检查叠加后的音高', () => {
    const ops = Array(61).fill({ kind: 'shift', a: 0, b: 1, semitones: 24 });
    checkEditOps(ops, 1);
    expect(() => checkPitch(compose(Float32Array.of(220), null, ops))).toThrow(EditInputError);
    expect(checkPitch(Float32Array.of(0, 220))).toEqual(Float32Array.of(0, 220));
  });

  it('试听和写盘前拒绝异常音高、未知操作与无效选区', () => {
    const bad = [
      { kind: 'future' }, { kind: 'shift' }, { kind: 'shift', semitones: NaN },
      { kind: 'shift', semitones: 5000 }, { kind: 'source', source: 'other' },
      { kind: 'draw' }, { kind: 'draw', hz: [220] }, { kind: 'draw', hz: [-1, 220] },
      { kind: 'draw', hz: [Infinity, 220] }, { kind: 'snap', a: .5 },
      { kind: 'join', a: 2 }, { kind: 'cut', b: 4 }, { kind: 'tune', a: -1, center: 1, flatten: 0 },
    ];
    for (const op of bad) {
      expect(() => checkEditOps([{ a: 0, b: 2, ...op } as EditOp], 2)).toThrow(EditInputError);
    }
  });
});
