import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { catalog, emptyCollections } from '../src/collections';
import { Library } from '../src/library';
import { Trash, type TrashRequest } from '../src/trash';
import type { Job } from '../src/learner';

const roots: string[] = [];
afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'singinglab-trash-'));
  roots.push(root);
  const songs = join(root, 'songs');
  const item = (id: string) => join(songs, id);
  for (const id of ['a', 'b', 'c']) {
    await mkdir(join(item(id), 'edit'), { recursive: true });
    await writeFile(join(item(id), 'song.json'), JSON.stringify({
      title: '同名作品', localOrigin: id === 'c' ? 'other' : 'shared', voiceId: id, lyrics: [],
    }));
    await writeFile(join(item(id), 'mix.mp3'), 'audio-' + id);
    await writeFile(join(item(id), 'edit', 'state.json'), 'edit-' + id);
  }
  const open = async () => {
    const trash = new Trash(root);
    await trash.load();
    const library = new Library([songs], undefined, trash.has);
    const jobs: Job[] = [];
    const change = (req: TrashRequest | { restore: string }) =>
      trash.change(req, library, async () => ({ collections: emptyCollections() }), () => jobs);
    return { trash, library, jobs, change };
  };
  const env = await open();
  const all = await env.library.list();
  const request = (id: string): TrashRequest => ({
    scope: 'version', key: 'v:' + id, ids: [id], revision: 0,
    stamps: [all.find(s => s.id === id)!.trashStamp!],
  });
  const album = catalog(all, emptyCollections()).groups[0];
  const group: TrashRequest = {
    scope: 'song', key: album.key, ids: album.versions.map(v => v.id),
    stamps: album.versions.map(v => v.trashStamp!), revision: 0,
  };
  const log = join(root, 'trash-v1.json');
  return { root, item, open, log, request, group, ...env };
}

describe('recoverable library trash', () => {
  it('keeps the other mixes, edits and membership, blocks reuse and survives a restart', async () => {
    const f = await fixture();
    const { token } = await f.change(f.request('a'));
    expect(await f.library.audioPath('a')).toBeNull();
    expect(await f.library.audioPath('b')).toBe(join(f.item('b'), 'mix.mp3'));
    expect(() => f.library.assertAvailable('a')).toThrow(/回收站/);
    expect(() => f.trash.assertWritable('a')).toThrow(/回收站/);
    const second = await f.open();
    expect(await second.library.list()).toHaveLength(2);
    expect((await readFile(f.log, 'utf8')).includes(f.root)).toBe(false);
    await second.change({ restore: token! });
    expect(await second.library.list()).toHaveLength(3);
    for (const id of ['a', 'b', 'c']) {
      expect(await readFile(join(f.item(id), 'mix.mp3'), 'utf8')).toBe('audio-' + id);
      expect(await readFile(join(f.item(id), 'edit', 'state.json'), 'utf8')).toBe('edit-' + id);
    }
  });

  it('requires an exact album snapshot, never a title or a subset', async () => {
    const f = await fixture();
    expect(f.group.ids).toHaveLength(3);
    for (const patch of [{ ids: ['a'] }, { key: '同名作品' }, { revision: 1 }, { stamps: [] }, { ids: ['a', 'a', 'c'] }])
      await expect(f.change({ ...f.group, ...patch })).rejects.toThrow(/已变化/);
    const { token } = await f.change(f.group);
    expect(await f.library.list()).toHaveLength(0);
    await f.change({ restore: token! });
    expect(await f.library.list()).toHaveLength(3);
  });

  it('keeps the undo token for missing files and rejects a replaced source', async () => {
    const f = await fixture();
    const { token } = await f.change(f.request('a'));
    await rename(join(f.item('a'), 'mix.mp3'), join(f.item('a'), 'mix.bak'));
    await expect(f.change({ restore: token! })).rejects.toThrow(/成品/);
    expect(f.trash.latest).toBe(token);
    await writeFile(join(f.item('b'), 'song.json'), JSON.stringify({ title: '同名作品', localOrigin: 'other' }));
    await expect(f.change(f.request('b'))).rejects.toThrow(/变化/);
  });

  it('rejects stale hosts, overlapping requests and unrelated undo tokens', async () => {
    const f = await fixture();
    const second = await f.open();
    const results = await Promise.allSettled([f.change(f.request('a')), f.change(f.request('a'))]);
    expect(results.map(x => x.status)).toEqual(['fulfilled', 'rejected']);
    const first = f.trash.latest!;
    await expect(second.change(f.request('b'))).rejects.toThrow(/其他窗口/);
    const { token } = await f.change(f.request('b'));
    await expect(f.change({ restore: first })).rejects.toThrow(/变化/);
    expect(await f.change({ restore: token! })).toEqual({ token: first });
    await f.change({ restore: first });
    expect(f.trash.latest).toBeNull();
  });

  it('does not publish a failed write and permits a retry', async () => {
    const f = await fixture();
    await mkdir(f.log);
    await expect(f.change(f.request('a'))).rejects.toThrow(/保存失败/);
    expect(await f.library.list()).toHaveLength(3);
    expect(await readdir(f.root)).not.toContain('trash-v1.json.pending');
    await rm(f.log, { recursive: true });
    await f.change(f.request('a'));
    expect(await f.library.list()).toHaveLength(2);
  });

  it('blocks related jobs, in-flight edits and damaged history', async () => {
    const f = await fixture();
    f.jobs.push({ id: 'b', state: 'running', bvid: 'BV1abc234567', page: 1 } as Job);
    await expect(f.change(f.group)).rejects.toThrow(/正在学/);
    f.jobs.length = 0;
    await f.trash.protect(() => expect(f.change(f.group)).rejects.toThrow(/修音/));
    await writeFile(f.log, 'corrupt');
    const second = await f.open();
    expect(second.trash.warning).toBeTruthy();
    await expect(second.change(f.group)).rejects.toThrow(/无法读取/);
    await expect(second.trash.protect(async () => true)).rejects.toThrow(/无法读取/);
    expect(await readFile(f.log, 'utf8')).toBe('corrupt');
  });
});
