import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bili } from '../src/bili';
import { Learner, type Job } from '../src/learner';
import { Library } from '../src/library';
import { applyLibrary, organizeNewSong, planLibrary, undoLibrary } from '../src/organize';

let root: string;
const bvid = 'BV1etaSzFEA7';
const id = bvid + '-p2';
const title = '妄想感傷代償連盟';
const sourceTitle = '【花谱】妄想感傷代償連盟(DECO*27)-cover by 花谱';
const label = title + ' - 花谱 - P2';
const guide = '歌曲与分轨说明.txt';
const src = (page: number) => 'https://www.bilibili.com/video/' + bvid + '?p=' + page;
const audio = (name: string) => name + ' - 翻唱成品.mp3';
const read = (dir: string, file: string) => readFileSync(join(dir, file), 'utf8');

function create(folder = id, page = 2, name = 'mix.mp3', extra: Record<string, string> = {}) {
  const dir = join(root, folder);
  mkdirSync(dir);
  writeFileSync(join(dir, 'song.json'), JSON.stringify({ title, source: src(page), who: 'UP', ...extra }));
  writeFileSync(join(dir, name), 'track ' + page);
  return dir;
}

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'singinglab-organize-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe('song folder names', () => {
  it.each([
    [title, sourceTitle, '花谱'],
    [title, '【初音ミク】妄想感傷代償連盟【DECO*27】', '初音ミク'],
    [title + ' coverd by Payton尚未', '【中文字幕】妄想感傷代償連盟 coverd by Payton尚未 (本人MV)', 'Payton尚未'],
    ['Digital Life Hacker', 'をとは - Digital Life Hacker (Prod. Neko Hacker)', 'をとは'],
    ['雨爱', '【𝐇𝐢-𝐑𝐞𝐬无损音质】｜《雨爱》- 杨丞琳 -‘我相信我将会看到 彩虹的美丽’', '杨丞琳'],
  ])('distinguishes the source of %s from the uploader for %s', (local, original, singer) => {
    create(bvid + '-p1', 1, 'mix.mp3', { title: local, sourceTitle: original });
    expect(planLibrary(root).changes[0].newFolder).toBe(local.split(' coverd by')[0] + ' - ' + singer);
  });

  it('organizes new songs only once, cleans Windows names and avoids collisions', () => {
    create(id, 2, 'mix.mp3', { title: '  妄想*?  感傷/代償 : 連盟. ', sourceTitle });
    const base = '妄想 感傷 代償 連盟 - 花谱 - P2';
    mkdirSync(join(root, base));
    organizeNewSong(root, id);
    organizeNewSong(root, id);
    const folder = base + ' (2)';
    const dir = join(root, folder);
    expect(readdirSync(join(root, base))).toEqual([]);
    expect(read(dir, audio(folder))).toBe('track 2');
    expect(read(dir, guide)).toContain('lead.mp3');
    expect(read(dir, guide)).toContain('干声');
    expect(planLibrary(root).changes).toEqual([]);
  });

  it('avoids reserved device names and keeps differently named songs with the same title', () => {
    create(id, 2, 'mix.mp3', { title: 'con.txt' });
    create(bvid + '-p1', 1, 'mix.mp3', { title: 'con.txt' });
    applyLibrary(root, planLibrary(root));
    expect(readdirSync(root).sort()).toEqual(['_con.txt - UP', '_con.txt - UP - P2']);
  });

  it('keeps the queue ID and all data through preview, repeat apply and repeat undo', async () => {
    const old = create();
    const metadata = read(old, 'song.json');
    mkdirSync(join(old, 'edit'));
    writeFileSync(join(old, 'edit', 'dry.flac'), 'dry');
    const lib = new Library([root]);
    expect(await lib.audioPath(id)).toBe(join(old, 'mix.mp3'));
    const plan = planLibrary(root, { [id]: sourceTitle });
    expect(readdirSync(old).sort()).toEqual(['edit', 'mix.mp3', 'song.json']);
    expect(plan.changes).toHaveLength(1);
    applyLibrary(root, plan);
    applyLibrary(root, plan);
    const dir = join(root, label);
    expect(await lib.dirOf(id)).toBe(dir);
    expect(await lib.audioPath(id)).toBe(join(dir, audio(label)));
    expect((await lib.list()).map((s) => s.id)).toEqual([id]);
    expect(read(dir, 'song.json')).toBe(metadata);
    expect(read(join(dir, 'edit'), 'dry.flac')).toBe('dry');
    expect(planLibrary(root).changes).toEqual([]);
    undoLibrary(root, plan);
    undoLibrary(root, plan);
    expect(await lib.audioPath(id)).toBe(join(old, 'mix.mp3'));
    expect(readdirSync(old).sort()).toEqual(['edit', 'mix.mp3', 'song.json']);
    expect(read(old, 'song.json')).toBe(metadata);
    expect(read(old, 'mix.mp3')).toBe('track 2');
    expect(read(join(old, 'edit'), 'dry.flac')).toBe('dry');
  });

  it('respects custom names and never overwrites or removes a user note', () => {
    const custom = create('我的收藏', 2, '喜欢这首.MP3');
    const noted = create('旧歌', 3);
    writeFileSync(join(noted, guide), '笔记');
    const plan = planLibrary(root);
    applyLibrary(root, plan);
    expect(read(custom, '喜欢这首.MP3')).toBe('track 2');
    expect(read(noted, audio('旧歌'))).toBe('track 3');
    expect(read(noted, guide)).toBe('笔记');
    writeFileSync(join(custom, guide), '已改');
    undoLibrary(root, plan);
    expect(read(custom, guide)).toBe('已改');
    expect(read(noted, guide)).toBe('笔记');
    expect(read(noted, 'mix.mp3')).toBe('track 3');
  });

  it('skips incomplete work, duplicate sources, links, malformed metadata and ambiguous audio', () => {
    create();
    const copy = create('副本');
    writeFileSync(join(copy, '额外.mp3'), 'copy');
    const many = create('多首', 3);
    writeFileSync(join(many, '额外.mp3'), 'other');
    const hidden = create('.relearn', 4);
    symlinkSync(hidden, join(root, '链接'), 'junction');
    const broken = create('错误', 5);
    writeFileSync(join(broken, 'song.json'), '???');
    const work = join(root, 'working');
    mkdirSync(work);
    writeFileSync(join(work, 'song.json'), JSON.stringify({ source: src(6) }));
    expect(planLibrary(root).changes).toEqual([]);
  });

  it('rolls back the complete batch if a target becomes occupied after preview', () => {
    const dirs = [create(), create(bvid + '-p3', 3)];
    const plan = planLibrary(root);
    const conflict = join(root, plan.changes[1].newFolder);
    mkdirSync(conflict);
    expect(() => applyLibrary(root, plan)).toThrow(/目标已存在/);
    expect(readdirSync(conflict)).toEqual([]);
    for (const dir of dirs) expect(readdirSync(dir).sort()).toEqual(['mix.mp3', 'song.json']);
    expect(read(dirs[0], 'mix.mp3')).toBe('track 2');
    expect(read(dirs[1], 'mix.mp3')).toBe('track 3');
  });

  it('rejects a manifest from a different root or with a parent path', () => {
    const dir = create();
    const plan = planLibrary(root);
    expect(() => applyLibrary(dir, plan)).toThrow(/路径不符/);
    plan.changes[0].newFolder = '../outside';
    expect(() => applyLibrary(root, plan)).toThrow(/无效路径/);
    expect(read(dir, 'mix.mp3')).toBe('track 2');
  });

  it('keeps failed downloads resumable and preserves organized names when relearning', async () => {
    const bili = {
      info: async () => ({ up: 'UP', cover: '', title: sourceTitle, parts: [{ page: 2, cid: 1, durationSec: 15 }] }),
      audio: async () => ({ url: 'data:text/plain,test', headers: {} }),
    } as unknown as Bili;
    let attempt = 0;
    const learner = new Learner(bili, {
      songsDir: root, stateFile: join(root, 'jobs.json'), check: async () => null, maxSec: () => 20,
      script: 'unused', onChange() {},
      plan: async (out) => {
        attempt += 1;
        if (attempt === 1) throw new Error('test failure');
        writeFileSync(join(out, 'song.json'), JSON.stringify({ title, source: src(2), sourceTitle }));
        writeFileSync(join(out, 'mix.mp3'), 'version ' + attempt);
        return { python: process.execPath, config: '', key: null, remote: '', recipe: 'test', env: {} };
      },
    });
    Object.assign(learner, { runPrepare: async () => {} });
    const run = (relearn = false) => new Promise<Job>((done) => {
      const finished = (job: Job) => { learner.ended.delete(finished); done(job); };
      learner.ended.add(finished);
      learner.learn({ bvid, page: 2, title, relearn });
    });
    expect((await run()).state).toBe('failed');
    expect(existsSync(join(root, id, 'source.m4a'))).toBe(true);
    expect((await run()).state).toBe('done');
    const dir = join(root, label);
    expect(read(dir, audio(label))).toBe('version 2');
    expect((await run(true)).state).toBe('done');
    expect(read(dir, audio(label))).toBe('version 3');
    expect(existsSync(join(dir, guide))).toBe(true);
    expect(readdirSync(root).sort()).toEqual(['jobs.json', label]);
  });
});
