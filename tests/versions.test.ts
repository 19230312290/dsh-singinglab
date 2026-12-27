import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bili } from '../src/bili';
import { Learner, type Job, type LearnRequest } from '../src/learner';
import { Library, validId, versionId } from '../src/library';
import { planLibrary } from '../src/organize';
import type { Take } from '../src/studio';

let root: string;
const bvid = 'BV1etaSzFEA7';
const source = (page: number) => 'https://www.bilibili.com/video/' + bvid + '?p=' + page;
const base = versionId(bvid, 2);
const title = '测试曲';
const take = (voice: string): Take => ({
  sourceMode: 'auto', voice, voiceName: '角色 ' + voice, voiceFocus: true, focusRate: .7,
  preciseSeparation: true, recipe: { id: 'fast' },
});
const req = (voice: string, patch: Partial<LearnRequest> = {}): LearnRequest =>
  ({ bvid, page: 2, title, take: take(voice), ...patch });
const read = (file: string) => readFileSync(file, 'utf8');
const json = (file: string, data: unknown) => writeFileSync(file, JSON.stringify(data));
function legacy(folder: string, data: object = {}, recipe?: object) {
  const dir = join(root, folder);
  mkdirSync(join(dir, 'edit'), { recursive: true });
  json(join(dir, 'song.json'), { title, source: source(2), ...data });
  if (recipe) json(join(dir, 'recipe.json'), recipe);
  writeFileSync(join(dir, 'mix.mp3'), 'old');
  writeFileSync(join(dir, 'edit', 'edit.json'), 'old edits');
  return dir;
}
function setup(beforeRender?: (out: string, voice?: string) => void) {
  let count = 0;
  const bili = {
    info: async () => ({ up: 'UP', cover: '', title, parts: [1, 2].map(page => ({ page, cid: page, durationSec: 5 })) }),
    audio: async () => ({ url: 'data:text/plain,test', headers: {} }),
  } as unknown as Bili;
  const learner = new Learner(bili, {
    songsDir: root, stateFile: join(root, 'jobs.json'), script: 'unused',
    check: async () => null, maxSec: () => 30, onChange() {},
    plan: async (out, voice) => {
      beforeRender?.(out, voice?.voice);
      return { python: '', config: '', key: null, remote: '', recipe: 'test', env: {} };
    },
  });
  Object.assign(learner, { runPrepare: async (job: Job, _: string, args: string[]) => {
    const out = args[args.indexOf('--out') + 1];
    json(join(out, 'song.json'), { source: source(job.page), title: job.title, who: 'UP' });
    writeFileSync(join(out, 'mix.mp3'), job.take?.voice + '-' + ++count);
  } });
  return learner;
}
function finish(learner: Learner, request: LearnRequest): Promise<Job> {
  const job = learner.learn(request);
  return new Promise(resolve => {
    const done = (other: Job) => {
      if (job !== other) return;
      learner.ended.delete(done);
      resolve(job);
    };
    learner.ended.add(done);
  });
}

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'singinglab-versions-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe('independent voice versions', () => {
  it('queues two roles for one page, deduplicates repeat clicks and cancels only the selected role', async () => {
    const learner = setup();
    const first = finish(learner, req('甲'));
    const again = learner.learn(req('甲'));
    expect(again).toBe(learner.jobs[0]);
    const second = finish(learner, req('乙'));
    const extra = learner.learn(req('丙'));
    expect(learner.cancel(extra.id)).toBe(true);
    const jobs = await Promise.all([first, second]);
    expect(jobs.map(j => j.state)).toEqual(['done', 'done']);
    expect(jobs.map(j => j.id)).toEqual(['甲', '乙'].map(v => versionId(bvid, 2, v)));
    expect(jobs.every(j => j.id !== base && validId(j.id))).toBe(true);
    const lib = new Library([root]);
    expect((await lib.list()).map(s => s.voiceId).sort()).toEqual(['乙', '甲']);
    for (const job of jobs) {
      const dir = (await lib.dirOf(job.id))!;
      expect(dir).toContain('P2 - ' + job.take!.voiceName);
      const detail = await lib.detail(job.id);
      expect(detail).toMatchObject({ page: 2, voice: job.take!.voiceName, voiceId: job.take!.voice, id: job.id });
      expect(JSON.parse(read(join(dir, 'song.json')))).toMatchObject({ versionId: job.id, voiceId: job.take!.voice });
      expect(read((await lib.audioPath(job.id))!)).toContain(job.take!.voice);
    }
    expect(planLibrary(root).changes).toEqual([]);
    const renamed = join(root, '随意改名');
    renameSync((await lib.dirOf(jobs[0].id))!, renamed);
    expect(await new Library([root]).dirOf(jobs[0].id)).toBe(renamed);
    expect((await finish(learner, req('甲'))).state).toBe('failed');
    expect(read((await lib.audioPath(jobs[0].id))!)).toBe('甲-1');
    expect((await finish(learner, req('甲', { page: 1 }))).state).toBe('done');
    expect(await lib.list()).toHaveLength(3);
  });

  it('leaves the original track and edits intact when creating or replacing another model', async () => {
    const dir = legacy('旧主版', {}, { voice: '甲', voiceId: 'a' });
    const learner = setup();
    const lib = new Library([root]);
    expect(await lib.detail(base)).toMatchObject({ id: base, page: 2, voice: '甲', voiceId: 'a' });
    expect((await finish(learner, req('a'))).state).toBe('failed');
    const b = await finish(learner, req('b'));
    expect(b.state).toBe('done');
    const bFile = (await lib.audioPath(b.id))!;
    expect(read(bFile)).toBe('b-1');
    const replaced = await finish(learner, req('b', { relearn: true, targetId: b.id }));
    expect(replaced).toMatchObject({ state: 'done', id: b.id, targetId: b.id });
    expect(read(bFile)).toBe('b-2');
    expect(read(join(dir, 'mix.mp3'))).toBe('old');
    expect(read(join(dir, 'edit', 'edit.json'))).toBe('old edits');
    const original = await finish(learner, req('a', { relearn: true, targetId: base }));
    expect(original).toMatchObject({ state: 'done', id: base });
    expect(read(join(dir, 'mix.mp3'))).toBe('a-3');
    expect(read(bFile)).toBe('b-2');
    expect(await new Library([root]).list()).toHaveLength(2);
  });

  it('rejects missing, ambiguous, stale, unrelated and cross-model targets', async () => {
    const dir = legacy('旧版', { voice: '同名角色' }, { rvcModel: 'unrelated/model.pth' });
    const learner = setup();
    for (const bad of [undefined, '../outside', 'copy-fake', versionId(bvid, 1, 'a'), versionId(bvid, 2, 'b')]) {
      expect(() => learner.learn(req('a', { relearn: true, targetId: bad }))).toThrow();
    }
    expect(() => learner.learn(req('a', { targetId: base }))).toThrow();
    expect((await finish(learner, req('a', { relearn: true, targetId: versionId(bvid, 2, 'a') }))).state).toBe('failed');
    expect((await finish(learner, req('a', { relearn: true, targetId: base }))).state).toBe('failed');
    json(join(dir, 'recipe.json'), { voiceId: 'b' });
    expect((await finish(learner, req('a', { relearn: true, targetId: base }))).state).toBe('failed');
    expect((await finish(learner, { bvid, page: 2, title, relearn: true })).state).toBe('failed');
    expect(read(join(dir, 'mix.mp3'))).toBe('old');
    expect(read(join(dir, 'edit', 'edit.json'))).toBe('old edits');
  });

  it('preserves edits made during a long render and refuses to overwrite a song that appeared meanwhile', async () => {
    const dir = legacy('原版', { voiceId: 'a' });
    const learner = setup((_, role) => {
      if (role === 'a') writeFileSync(join(dir, 'edit', 'edit.json'), 'newly saved edits');
      if (role === 'b') legacy('刚另存的版本', { voiceId: 'b', versionId: versionId(bvid, 2, 'b') });
    });
    expect((await finish(learner, req('a', { relearn: true, targetId: base }))).state).toBe('failed');
    expect(read(join(dir, 'mix.mp3'))).toBe('old');
    expect(read(join(dir, 'edit', 'edit.json'))).toBe('newly saved edits');
    expect((await finish(learner, req('b'))).state).toBe('failed');
    expect(read(join(root, '刚另存的版本', 'mix.mp3'))).toBe('old');
    expect(await new Library([root]).list()).toHaveLength(2);
  });

  it('keeps failed work isolated, retryable and invisible to the library', async () => {
    let fail = true;
    const learner = setup(() => { if (fail) throw new Error('stop'); });
    const a = await finish(learner, req('a'));
    expect(a.state).toBe('failed');
    expect(existsSync(join(root, '.learning-' + a.id, 'source.m4a'))).toBe(true);
    expect(await new Library([root]).list()).toEqual([]);
    fail = false;
    expect(await finish(learner, req('a'))).toMatchObject({ state: 'done', id: a.id });
    expect(readdirSync(root).some(n => n.startsWith('.learning-'))).toBe(false);
  });

  it('supplements old metadata only with a recognized model path, never a guessed label or foreign page', async () => {
    const dir = legacy(base, { source: bvid }, { rvcModel: 'D:\\old\\voices\\角色一\\model.pth', voice: '甲' });
    const lib = new Library([root]);
    expect(await lib.detail(base)).toMatchObject({ page: 2, voiceId: '角色一', voice: '甲' });
    expect(planLibrary(root).changes).toEqual([]);
    const song = join(dir, 'song.json');
    json(song, { title, voice: '甲', source: '' });
    expect(await lib.detail(base)).toMatchObject({ bvid, page: 2 });
    expect((await finish(setup(), req('角色一', { relearn: true, targetId: base }))).state).toBe('failed');
    json(song, { title, source: source(1), versionId: versionId(bvid, 2, 'a'), voiceId: 'a' });
    expect((await lib.list())[0]).toMatchObject({ id: versionId(bvid, 1), page: 1 });
  });
});
