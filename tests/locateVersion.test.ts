import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library, localVersionId, versionId } from '../src/library';
import { locateVersion } from '../src/locateVersion';

let root: string;
const bvid = 'BV1etaSzFEA7';
const source = bvid + '-p2';
const id = versionId(bvid, 2, '乙');
const dir = '录音 (いろは) & 乙';
const payload = { id, source, action: 'reveal' };
const open = vi.fn(async (_file: string, _select: boolean) => true);
const request = (value: object = payload, site = 'same-origin', type = 'application/json') =>
  new Request('http://127.0.0.1/api/dsh-singinglab/locate', { method: 'POST',
    headers: { 'sec-fetch-site': site, 'content-type': type }, body: JSON.stringify(value) });

async function record(name: string, voiceId: string, page = 2) {
  const path = join(root, name);
  await mkdir(path);
  await writeFile(join(path, 'song.json'), JSON.stringify({ title: '花', voiceId, versionId: versionId(bvid, page, voiceId),
    source: 'https://www.bilibili.com/video/' + bvid + '?p=' + page }));
  await writeFile(join(path, 'mix.mp3'), 'master');
  return path;
}
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'singinglab-locate-')); });
afterEach(async () => { open.mockReset(); await rm(root, { recursive: true, force: true }); });

describe('定位版本文件', () => {
  it('uses the clicked source and role even while a different role is being played, follows renames and keeps paths private', async () => {
    await record('甲', '甲');
    await record('分集一', '乙', 1);
    const target = await record(dir, '乙');
    const library = new Library([root]);
    await library.list();
    expect(await library.audioPath(versionId(bvid, 2, '甲'))).toBe(join(root, '甲', 'mix.mp3'));
    const reply = await locateVersion(request(), library, open);
    expect(await reply.json()).toEqual({ ok: true, state: 'requested' });
    expect(open).toHaveBeenCalledWith(join(target, 'mix.mp3'), true);
    const moved = join(root, '新目录 芝居');
    await rename(target, moved);
    const audio = join(moved, '花 (ハナ) · 乙.mp3');
    await rename(join(moved, 'mix.mp3'), audio);
    await locateVersion(request(), library, open);
    expect(open).toHaveBeenLastCalledWith(audio, true);
    expect(await library.audioPath(id)).toBe(audio);
    const copy = await locateVersion(request({ ...payload, action: 'copy' }), library, open);
    expect(await copy.json()).toEqual({ ok: true, state: 'path', path: audio });
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('opens only the known directory if its file disappeared, even when another copy has the same source', async () => {
    const path = await record(id, '乙');
    await record('同源副本', '乙');
    const library = new Library([root]);
    await library.list();
    await rm(join(path, 'mix.mp3'));
    const missing = await locateVersion(request(), library, open);
    expect(await missing.json()).toEqual({ ok: true, state: 'missing', folder: true });
    expect(open).not.toHaveBeenCalled();
    const folder = await locateVersion(request({ ...payload, action: 'folder' }), library, open);
    expect(await folder.json()).toEqual({ ok: true, state: 'folder' });
    expect(open.mock.calls).toEqual([[path, false]]);
    await rm(path, { recursive: true });
    const gone = await locateVersion(request(), library, open);
    expect(await gone.json()).toEqual({ ok: true, state: 'missing', folder: false });
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('selects the local version master, ignores the original MP4 and stems, and offers a path if launch fails', async () => {
    const origin = 'local-' + 'c'.repeat(64);
    const local = localVersionId(origin, '乙');
    const path = join(root, '本地视频');
    await mkdir(join(path, 'edit'), { recursive: true });
    await writeFile(join(path, 'song.json'), JSON.stringify({ title: '花', localOrigin: origin, voiceId: '乙', versionId: local }));
    for (const file of ['source.mp4', 'mix.mp3', 'edit/lead.mp3', 'edit/inst.mp3']) await writeFile(join(path, file), file);
    const library = new Library([root]);
    const info = { id: local, source: 'local:' + origin, action: 'reveal' };
    open.mockRejectedValueOnce(Error('launch failed'));
    expect(await (await locateVersion(request(info), library, open)).json()).toEqual({ ok: true, state: 'unavailable' });
    expect(open).toHaveBeenCalledWith(join(path, 'mix.mp3'), true);
    expect((await (await locateVersion(request({ ...info, action: 'copy' }), library, open)).json()).path).toBe(join(path, 'mix.mp3'));
  });

  it('marks unfinished files and refuses a substituted directory link', async () => {
    const path = await record(dir, '乙');
    const other = await record('其他', '甲');
    await writeFile(join(path, 'mix.mp3'), '');
    const library = new Library([root]);
    expect((await library.list()).find(s => s.id === id)?.audioReady).toBe(false);
    await locateVersion(request(), library, open);
    await rm(path, { recursive: true });
    await symlink(other, path, 'junction');
    await locateVersion(request({ ...payload, action: 'folder' }), library, open);
    expect(open).not.toHaveBeenCalled();
  });

  it('refuses cross-site requests, extra paths, forged IDs and mismatched sources', async () => {
    await record(dir, '乙');
    const library = new Library([root]);
    for (const req of [request(payload, 'cross-site'), request(payload, 'same-origin', 'text/plain'),
      request({ ...payload, path: 'C:/other' }), request({ ...payload, id: '../test' }), request({ ...payload, action: 'execute' })]) {
      expect((await locateVersion(req, library, open)).ok).toBe(false);
    }
    const wrong = await locateVersion(request({ ...payload, source: bvid + '-p1' }), library, open);
    expect(await wrong.json()).toMatchObject({ state: 'missing', folder: false });
    expect(open).not.toHaveBeenCalled();
  });
});
