import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Library, versionId } from '../src/library';
import { groupSongs } from '../src/songGroups';
import { saveAsVersion } from '../src/editVersion';

let root: string, dir: string, library: Library;
const bv = 'BV1abc234567';
const voice = { voice: '角色乙', voiceId: 'v2' };
const text = (p: string) => readFile(p, 'utf8');
const json = (p: string, data: unknown) => writeFile(p, JSON.stringify(data));
async function prepare(local = false) {
  await json(join(dir, 'song.json'), { title: '样例', source: local ? '' : bv + '?p=3', voiceId: 'v1', voice: '角色甲' });
  const [first] = await library.list();
  return (await library.detail(first.id))!;
}
async function render(draft: string) {
  expect(draft).not.toBe(dir);
  expect(await text(join(draft, 'edit', 'dry.flac'))).toBe('original dry');
  await writeFile(join(draft, 'mix.mp3'), 'new mix');
  await writeFile(join(draft, 'edit', 'edit.json'), 'new edits');
  await json(join(draft, 'recipe.json'), voice);
  return { sec: 1 };
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'singinglab-edit-version-'));
  dir = join(root, 'original');
  await mkdir(join(dir, 'edit'), { recursive: true });
  await writeFile(join(dir, '原成品.mp3'), 'original mix');
  await writeFile(join(dir, 'edit', 'edit.json'), 'original edits');
  await writeFile(join(dir, 'edit', 'dry.flac'), 'original dry');
  await writeFile(join(dir, 'edit', 'phrase.wav'), 'preview');
  await json(join(dir, 'recipe.json'), { voiceId: 'v1' });
  library = new Library([root]);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('修音换角色另存', () => {
  it('原曲文件不动，新版复用分轨并拥有独立音频与修音', async () => {
    const song = await prepare();
    const saved = await saveAsVersion(library, song, dir, voice, () => false, render);
    expect(saved.id).toBe(versionId(bv, 3, 'v2'));
    const songs = await library.list();
    expect(groupSongs(songs)[0].sources[0].versions).toHaveLength(2);
    const dest = (await library.dirOf(saved.id))!;
    expect(await text((await library.audioPath(saved.id))!)).toBe('new mix');
    expect(await text(join(dest, 'edit', 'edit.json'))).toBe('new edits');
    expect(await readdir(join(dest, 'edit'))).not.toContain('phrase.wav');
    expect(await text(join(dir, '原成品.mp3'))).toBe('original mix');
    expect(await text(join(dir, 'edit', 'edit.json'))).toBe('original edits');
    expect(await library.detail(song.id)).toMatchObject({ voiceId: 'v1', page: 3 });
    const spy = vi.fn(render);
    await expect(saveAsVersion(library, song, dir, voice, () => false, spy)).rejects.toThrow('已有版本');
    expect(spy).not.toHaveBeenCalled();
  });
  it('渲染失败或同一模型已在学时没有半成品', async () => {
    const song = await prepare();
    await expect(saveAsVersion(library, song, dir, voice, () => false, async draft => {
      await render(draft); throw new Error('中止');
    })).rejects.toThrow('中止');
    await expect(saveAsVersion(library, song, dir, voice, () => true, render)).rejects.toThrow('正在学');
    expect(await readdir(root)).toEqual(['original']);
    expect(await text(join(dir, '原成品.mp3'))).toBe('original mix');
  });
  it('本地录音另存后重命名新文件夹仍属同一个来源', async () => {
    const song = await prepare(true);
    const saved = await saveAsVersion(library, song, dir, voice, () => false, render);
    await rename(join(root, saved.id), join(root, '另存'));
    const songs = await library.list();
    expect(groupSongs(songs)[0].sources[0].versions).toHaveLength(2);
    expect(await library.detail(saved.id)).toMatchObject({ voiceId: 'v2', localOrigin: song.id });
  });
});
