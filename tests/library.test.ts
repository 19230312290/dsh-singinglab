import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Learner, type Job } from '../src/learner';
import type { Bili } from '../src/bili';
import { Library, validId } from '../src/library';
import { matchesSong } from '../src/search';

let root: string;
const id = 'BV1etaSzFEA7-p2';
const source = 'https://www.bilibili.com/video/BV1etaSzFEA7?p=2';
async function song(name: string, url = source, audio = 'mix.mp3') {
  const dir = join(root, name);
  await mkdir(dir);
  await writeFile(join(dir, 'song.json'), JSON.stringify({ title: '妄想感傷代償連盟', source: url, sourceTitle: '【花谱】妄想感傷代償連盟' }));
  await writeFile(join(dir, audio), 'audio');
  return dir;
}

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'singinglab-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('song discovery', () => {
  it('keeps a queued BV and page playable when both filenames change mid-session', async () => {
    const old = await song(id);
    const lib = new Library([root]);
    expect((await lib.list())[0].id).toBe(id);
    const dir = join(root, '我的收藏（花譜）');
    await rename(old, dir);
    const file = join(dir, '如月 結那.MP3');
    await rename(join(dir, 'mix.mp3'), file);
    expect(await lib.audioPath(id)).toBe(file);
    expect(await lib.dirOf(id)).toBe(dir);
    const loaded = await new Library([root]).detail(id);
    for (const q of ['我的收藏', '如月 结那', '花谱 妄想感伤代偿联盟', id]) expect(matchesSong(loaded!, q)).toBe(true);
    expect(await lib.detail('../' + id)).toBeNull();
  });

  it('skips work folders, hidden drafts, links and ambiguous MP3s', async () => {
    await song('.relearn-' + id);
    const dir = await song('正式版', source, '成品.mp3');
    await writeFile(join(dir, '原声.mp3'), 'other');
    await mkdir(join(root, 'work'));
    await symlink(dir, join(root, 'link'), 'junction');
    const lib = new Library([root]);
    expect(await lib.list()).toEqual([]);
    await writeFile(join(dir, 'mix.mp3'), 'master');
    expect(await lib.list()).toHaveLength(1);
    expect(await lib.audioPath(id)).toBe(join(dir, 'mix.mp3'));
  });

  it('relearns into the renamed folder and leaves the saved audio intact on failure', async () => {
    const dir = await song('中文改名', source, '保留名字.mp3');
    const bili = {
      info: async () => ({ up: '测试', cover: '', title: '测试', parts: [{ page: 2, cid: 1, durationSec: 15 }] }),
      audio: async () => ({ url: 'data:text/plain,test', headers: {} }),
    } as unknown as Bili;
    let fail = false;
    const learner = new Learner(bili, {
      songsDir: root, stateFile: join(root, 'jobs.json'), check: async () => null, maxSec: () => 20,
      script: 'unused', onChange() {},
      plan: async (out) => {
        if (fail) throw new Error('test failure');
        await writeFile(join(out, 'song.json'), JSON.stringify({ source, title: 'updated' }));
        await writeFile(join(out, 'mix.mp3'), 'updated');
        return { python: process.execPath, config: '', key: null, remote: '', recipe: 'test', env: {} };
      },
    });
    const run = () => new Promise<Job>((done) => {
      const finished = (job: Job) => { learner.ended.delete(finished); done(job); };
      learner.ended.add(finished);
      learner.learn({ bvid: 'BV1etaSzFEA7', page: 2, title: 'test', relearn: true });
    });
    Object.assign(learner, { runPrepare: async () => {} });
    expect((await run()).state).toBe('done');
    fail = true;
    expect((await run()).state).toBe('failed');
    expect(await readFile(join(dir, '保留名字.mp3'), 'utf8')).toBe('updated');
    expect((await readdir(root)).sort()).toEqual(['jobs.json', '中文改名']);
    expect((await new Library([root]).list())[0].title).toBe('updated');
  });

  it('keeps same-source copies separate and local names URL-safe', async () => {
    await song('副本');
    const canonical = await song(id);
    await song('本地歌 · 壱', '');
    const lib = new Library([root]);
    const all = await lib.list();
    expect(new Set(all.map((s) => s.id)).size).toBe(3);
    expect(all.every((s) => validId(s.id))).toBe(true);
    expect(await lib.dirOf(id)).toBe(canonical);
    for (const s of all) expect((await lib.detail(s.id))?.id).toBe(s.id);
  });
});
