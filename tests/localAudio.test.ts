import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bili } from '../src/bili';
import { Learner, type Job, type Plan } from '../src/learner';
import { Library, localVersionId } from '../src/library';
import { LocalAudio, parseMp4 } from '../src/localAudio';
import { localOrigin, localRef } from '../src/localSource';
import { sourceKey } from '../src/songGroups';
import type { Take } from '../src/studio';

let root: string, local: LocalAudio;
const bvid = 'local-' + 'd'.repeat(64);
const origin = localOrigin(bvid, 2);
const track = () => join(root, 'audio', origin + '.flac');
const files = () => readdirSync(join(root, 'audio'));
const take = (voice: string): Take => ({
  voice, voiceName: voice, voiceFocus: true, focusRate: .83, recipe: { id: 'fast' },
  sourceMode: 'acapella', preciseSeparation: false,
});
function setup(manualPlan?: () => Plan | undefined) {
  let limit = 90;
  let fail = false;
  const songs = join(root, 'songs');
  const learner = new Learner({ info: () => { throw new Error('local must not contact Bilibili'); } } as unknown as Bili, {
    local, manualPlan, songsDir: songs, stateFile: join(root, 'jobs.json'), script: 'unused', check: async () => null,
    maxSec: () => limit, onChange() {},
    plan: async () => ({ python: '', config: '', key: null, remote: '', recipe: 'fast', env: {} }),
  });
  const calls: string[][] = [];
  Object.assign(learner, { runPrepare: async (job: Job, _: string, args: string[]) => {
    calls.push(args);
    const out = args[args.indexOf('--out') + 1];
    writeFileSync(join(out, 'song.json'), JSON.stringify({ title: job.title, source: 'singinglab:' + origin, sourceTitle: job.sourceTitle }));
    writeFileSync(join(out, 'mix.mp3'), (job.take?.voice || 'manual') + calls.length);
    if (fail) throw new Error('测试失败');
  } });
  return { learner, songs, calls, limit: (n: number) => { limit = n; }, fail: (value: boolean) => { fail = value; } };
}
function end(learner: Learner, job: Job) {
  return new Promise<Job>(resolve => {
    function complete(other: Job) {
      if (other !== job) return;
      learner.ended.delete(complete);
      resolve(job);
    }
    learner.ended.add(complete);
  });
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'singinglab-音轨 テスト-'));
  mkdirSync(join(root, 'audio'));
  local = new LocalAudio(join(root, 'audio'), 'ffmpeg');
});
afterEach(() => { local.close(); rmSync(root, { recursive: true, force: true }); });

describe('MP4 source identity and learning', () => {
  it('accepts only a file digest and a bounded audio stream ordinal', () => {
    expect(localRef(origin)).toEqual({ bvid, page: 2 });
    expect(localRef('local-' + 'a'.repeat(20) + '-p1')).toBeUndefined();
    expect(localRef(origin + '/..')).toBeUndefined();
    for (const bad of ['../x', bvid + 'a', 'x'.repeat(70)]) expect(() => local.claim(bad, 1)).toThrow();
    for (const bad of [0, -1, 2.3, Infinity, 10000]) expect(() => local.claim(bvid, bad)).toThrow();
    expect(() => local.claim(bvid, 1)).toThrow('重新选择原 MP4');
    expect(() => local.begin('../x.mp4', 500)).toThrow();
    expect(() => local.begin('x.mp4', 5 * 1024 ** 3)).toThrow('4 GB');
  });

  it('rejects malformed containers separately from a playable video with no audio', () => {
    const header = "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'video.mp4':\n  Duration: 00:01:08.45, start: 0.000";
    expect(() => parseMp4('Invalid data found')).toThrow('损坏');
    expect(() => parseMp4(header + '\n  Stream #0:0: Video: h264')).toThrow('没有音轨');
    expect(parseMp4(header + '\n  Stream #0:3[0x12](jpn): Audio: aac (LC), 48000 Hz, stereo, fltp\n  Stream #0:5: Audio: aac, 44100 Hz, mono, fltp'))
      .toEqual({ durationSec: 68.45, tracks: [{ page: 1, language: 'jpn', channels: 'stereo' }, { page: 2, language: '', channels: 'mono' }] });
  });

  it('cleans abandoned, truncated and invalid uploads without touching saved sources', async () => {
    writeFileSync(track(), 'kept');
    const token = local.begin('片段.mp4', 36);
    local.append(token, 0, Buffer.from('0000ftypisom'));
    expect(() => local.append(token, 0, Buffer.from('0000ftypisom'))).toThrow('中断');
    await expect(local.probe(token)).rejects.toThrow('不完整');
    const invalid = local.begin('bad.mp4', 64);
    expect(() => local.append(invalid, 0, Buffer.alloc(64))).toThrow('损坏');
    const cancel = local.begin('cancel.mp4', 12);
    local.append(cancel, 0, Buffer.from('0000ftypisom'));
    local.release(cancel);
    await expect(local.probe(cancel)).rejects.toThrow('失效');
    expect(files()).toEqual([origin + '.flac']);
  });

  it('queues one job per voice, snapshots settings, reuses audio and preserves prior edits on failed replacement', async () => {
    writeFileSync(track(), 'master');
    const { learner, songs, calls, limit, fail } = setup();
    const req = { bvid, page: 2, sourceTitle: '入力 中文.mp4', title: '相同标题', take: take('甲') };
    const first = learner.learn(req);
    expect(learner.learn(req)).toBe(first);
    const second = learner.learn({ ...req, take: take('乙') });
    const done = Promise.all([end(learner, first), end(learner, second)]);
    limit(1);
    req.take.recipe.id = 'changed';
    expect(first.take?.recipe.id).toBe('fast');
    expect((await done).map(j => j.state)).toEqual(['done', 'done']);
    expect(calls).toHaveLength(2);
    for (const args of calls) {
      expect(args).toContain('--offline');
      expect(args[args.indexOf('--max-sec') + 1]).toBe('90');
      expect(args[args.indexOf('--audio') + 1]).toBe(track());
    }
    const lib = new Library([songs]);
    const list = await lib.list();
    expect(list).toHaveLength(2);
    expect(new Set(list.map(sourceKey))).toEqual(new Set(['local:' + origin]));
    expect(list.every(s => !s.bvid && s.sourceTitle === req.sourceTitle)).toBe(true);
    expect(first.id).toBe(localVersionId(origin, '甲'));
    expect(second.id).not.toBe(first.id);
    const previous = (await lib.audioPath(first.id))!;
    const original = readFileSync(previous);
    expect((await end(learner, learner.learn(req))).state).toBe('failed');
    fail(true);
    const replace = { ...req, targetId: first.id, relearn: true };
    const failed = await end(learner, learner.learn(replace));
    expect(failed.reason).toBe('测试失败');
    expect(readFileSync(previous)).toEqual(original);
    expect(readdirSync(songs).some(name => name.startsWith('.'))).toBe(false);
    fail(false);
    const retry = learner.retry(failed.id);
    expect(learner.retry(failed.id)).toBe(retry);
    expect((await end(learner, retry)).state).toBe('done');
    expect(readFileSync(previous)).not.toEqual(original);
    expect(readFileSync((await lib.audioPath(second.id))!, 'utf8')).toBe('乙2');
    expect(readFileSync(track(), 'utf8')).toBe('master');
  });

  it('keeps queued manual settings without persisting executable paths or secrets', async () => {
    writeFileSync(track(), 'master');
    let config = 'first-config-path';
    const { learner, calls } = setup(() => ({
      config, python: 'private-python-path', remote: '', key: null, recipe: 'manual', env: { PRIVATE: 'hidden-value' },
    }));
    const job = learner.learn({ bvid, page: 2, title: '排队' });
    config = 'changed-path';
    expect((await end(learner, job)).state).toBe('done');
    expect(calls[0]).toContain('first-config-path');
    expect(readFileSync(join(root, 'jobs.json'), 'utf8')).not.toMatch(/first-config-path|private-python-path|hidden-value/);
  });

  it('rejects a manual retry after a config edit, path change or switching to a managed voice', async () => {
    writeFileSync(track(), 'master');
    let config = join(root, 'first.json');
    writeFileSync(config, 'original');
    const { learner, calls, songs, fail } = setup(() => config ? {
      config, python: 'test', remote: '', key: null, recipe: 'manual', env: {},
    } : undefined);
    const req = { bvid, page: 2, title: '手动重学' };
    const original = await end(learner, learner.learn(req));
    fail(true);
    const failed = await end(learner, learner.learn({ ...req, relearn: true, targetId: original.id }));
    expect(failed.state).toBe('failed');
    fail(false);
    writeFileSync(config, 'different');
    expect(() => learner.retry(failed.id)).toThrow('配置已变化');
    config = join(root, 'other.json');
    expect(() => learner.retry(failed.id)).toThrow('配置已变化');
    config = '';
    expect(() => learner.retry(failed.id)).toThrow('配置已变化');
    expect(calls).toHaveLength(2);
    expect(readFileSync(join(songs, original.id, 'mix.mp3'), 'utf8')).toBe('manual1');
  });

  it('does not render or advance queued jobs when the host closes during an async check', async () => {
    writeFileSync(track(), 'master');
    const { learner, calls, songs } = setup();
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    Object.assign(learner, { options: { ...(learner as any).options, check: async () => { await wait; return null; } } });
    const req = { bvid, page: 2, title: '关闭服务' };
    const first = learner.learn(req);
    const next = learner.learn({ ...req, take: take('乙') });
    const stateFile = join(root, 'jobs.json');
    const saved = readFileSync(stateFile);
    learner.close();
    release();
    await new Promise(resolve => setImmediate(resolve));
    expect(calls).toHaveLength(0);
    expect([first.state, next.state]).toEqual(['running', 'queued']);
    expect(readFileSync(stateFile)).toEqual(saved);
    expect(readdirSync(songs)).toEqual([]);
    expect(() => learner.learn(req)).toThrow('已关闭');
    const restarted = setup().learner;
    expect((await end(restarted, restarted.jobs[1])).state).toBe('done');
    expect(restarted.jobs.map(j => j.state)).toEqual(['done', 'done']);
  });

  it('never sends the local recording to a remote manual installation', async () => {
    writeFileSync(track(), 'master');
    const { learner, calls, songs } = setup(() => ({
      config: 'offline', python: 'python', remote: 'no-network', key: null, recipe: 'manual', env: {},
    }));
    const job = learner.learn({ bvid, page: 2, title: '本地' });
    expect((await end(learner, job)).reason).toContain('仅在本机处理');
    expect(calls).toHaveLength(0);
    expect(readdirSync(songs)).toEqual([]);
    expect(readFileSync(track(), 'utf8')).toBe('master');
  });

  it('cancels a running and queued import with no unfinished song and retries from stored audio after restart', async () => {
    writeFileSync(track(), 'master');
    const { learner, songs } = setup();
    const req = { bvid, page: 2, title: '纯音频' };
    const job = learner.learn(req);
    const next = learner.learn({ ...req, take: take('乙') });
    expect(learner.cancel(next.id)).toBe(true);
    expect(learner.cancel(job.id)).toBe(true);
    expect((await end(learner, job)).reason).toBe('取消了');
    expect(readdirSync(songs)).toEqual([]);
    learner.close();
    const restarted = setup().learner;
    expect((await end(restarted, restarted.retry(job.id))).state).toBe('done');
    expect((await new Library([songs]).list())[0]).toMatchObject({ id: origin, localOrigin: origin, bvid: null });
  });
});

const hasFFmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;
describe.skipIf(!hasFFmpeg)('real MP4 demux and decode', () => {
  function make(name: string, args: string[]) {
    const path = join(root, name);
    execFileSync('ffmpeg', ['-v', 'error', ...args, path], { windowsHide: true });
    return readFileSync(path);
  }
  async function upload(data: Buffer, name = '中文 テスト.mp4') {
    const token = local.begin(name, data.length);
    local.append(token, 0, data.subarray(0, 1024));
    if (data.length > 1024) local.append(token, 1024, data.subarray(1024));
    return { token, info: await local.probe(token) };
  }
  it('maps audio ordinals independently of video and stores the chosen sample rate without the video', async () => {
    const data = make('测试 二.mp4', ['-f', 'lavfi', '-i', 'color=size=64x64:duration=1', '-f', 'lavfi', '-i', 'sine=frequency=320:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=840:duration=1', '-map', '0:v', '-map', '1:a', '-map', '2:a', '-metadata:s:a:1', 'language=jpn', '-c:v', 'mpeg4', '-c:a', 'aac']);
    const { info, token } = await upload(data);
    expect(info.tracks).toHaveLength(2);
    expect(info.tracks[1]).toMatchObject({ page: 2, language: 'jpn' });
    expect(info.bvid).toBe('local-' + createHash('sha256').update(data).digest('hex'));
    const preview = await local.preview(token, 2);
    expect(preview.subarray(0, 4).toString()).toBe('RIFF');
    await expect(local.select(token, 3, 60)).rejects.toThrow('音轨');
    await expect(local.select(token, 2, .1)).rejects.toThrow('时长');
    await local.select(token, 2, 60);
    expect(() => local.claim(info.bvid, 1, token)).toThrow('音源');
    const path = local.claim(info.bvid, 2, token);
    const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-ac', '1', '-ar', '44100', '-f', 's16le', 'pipe:1'], { windowsHide: true });
    let rising = 0;
    for (let i = 2; i < 88200; i += 2) if (raw.readInt16LE(i - 2) <= 0 && raw.readInt16LE(i) > 0) rising++;
    expect(Math.abs(rising - 840)).toBeLessThan(5);
    const renamed = await upload(data, '改过名字.mp4');
    expect(renamed.info.bvid).toBe(info.bvid);
    await local.select(renamed.token, 2, 60);
    expect(local.claim(info.bvid, 2, renamed.token)).toBe(path);
    expect(files()).toEqual([localOrigin(info.bvid, 2) + '.flac']);
    expect(existsSync(join(root, '测试 二.mp4'))).toBe(true);
    const saved = readFileSync(path);
    writeFileSync(path, 'damaged');
    const cancelled = await upload(data);
    await local.select(cancelled.token, 2, 60);
    local.release(cancelled.token);
    expect(readFileSync(path, 'utf8')).toBe('damaged');
    const recovery = await upload(data);
    await local.select(recovery.token, 2, 60);
    local.claim(info.bvid, 2, recovery.token);
    expect(readFileSync(path)).toEqual(saved);
    for (const bad of [saved.subarray(0, saved.length - 1024), Buffer.alloc(saved.length)]) {
      writeFileSync(path, bad);
      const restored = await upload(data);
      await local.select(restored.token, 2, 60);
      local.claim(info.bvid, 2, restored.token);
      expect(readFileSync(path)).toEqual(saved);
    }
  }, 20_000);

  it('waits for FFmpeg to release its input before cleaning up a cancelled extraction', async () => {
    const data = make('cancel.mp4', ['-f', 'lavfi', '-i', 'sine=frequency=335:duration=50', '-c:a', 'aac']);
    const { token } = await upload(data);
    const extracting = local.select(token, 1, 60);
    local.release(token);
    await expect(extracting).rejects.toThrow('取消');
    expect(files()).toEqual([]);
  }, 20_000);

  it('distinguishes a readable MP4 with damaged AAC packets from a broken container', async () => {
    const data = make('损坏音轨.mp4', ['-f', 'lavfi', '-i', 'sine=frequency=410:duration=5', '-c:a', 'aac']);
    const start = data.indexOf('mdat') + 4, end = data.indexOf('moov') - 4;
    data.fill(0, Math.floor((start + end) / 2), end - 20);
    const { token } = await upload(data);
    await expect(local.select(token, 1, 60)).rejects.toThrow('音轨解码失败');
    expect(files().some(f => f.endsWith('.flac'))).toBe(false);
    local.release(token);
    expect(files()).toEqual([]);
  }, 20_000);

  it('supports audio-only MP4 and rejects damaged and silent video containers without leaked staging files', async () => {
    const data = make('只有声音.mp4', ['-f', 'lavfi', '-i', 'sine=frequency=500:duration=1', '-c:a', 'aac']);
    const { info, token } = await upload(data);
    expect(info.tracks).toHaveLength(1);
    await local.select(token, 1, 60);
    local.release(token);
    const video = make('没有声音.mp4', ['-f', 'lavfi', '-i', 'color=size=64x64:duration=1', '-c:v', 'mpeg4']);
    await expect(upload(video)).rejects.toThrow('没有音轨');
    await expect(upload(data.subarray(0, 220))).rejects.toThrow('损坏');
    expect(files()).toEqual([]);
  }, 20_000);
});
