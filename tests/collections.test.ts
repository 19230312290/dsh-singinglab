import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectionStore, validateCollections } from '../src/collectionStore';
import {
  assignSongs, catalog, cleanName, emptyCollections, folderOf, matchesVersion, moveSong, namedSong,
  nameFolder, removeFolder, toggleLike, visibleAlbums,
} from '../src/collections';
import { Library, type SongSummary } from '../src/library';

function song(id: string, title = id, learnedAt = 1): SongSummary {
  return { id, title, learnedAt, bvid: null, durationSec: 42, hasLyrics: true, who: '', artist: '', keyShift: 0 };
}

describe('album identities', () => {
  it('keeps sources, role versions and homonymous display names independent after reload', () => {
    const first = { ...song('first', '【春】合唱'), voice: '角色甲' };
    const other = { ...song('second', '合唱 cover by 夏'), voice: '角色乙' };
    const songs = [first, other, song('third', '独唱')];
    const { data, groups } = catalog(songs, emptyCollections());
    expect(groups).toHaveLength(2);
    const id = groups[0].key;
    data.titles[id] = '独唱';
    data.versions['v:first'] = '排练 A';
    const newRole = { ...other, id: 'new', voice: '角色丙', localOrigin: other.id };
    const after = catalog([newRole, ...songs.reverse()], validateCollections(JSON.parse(JSON.stringify(data))));
    expect(after.groups.map(g => g.title)).toEqual(['独唱', '独唱']);
    expect(after.groups.find(g => g.key === id)!.versions).toHaveLength(3);
    expect(namedSong(first, data).voice).toBe('排练 A · 角色甲');
    expect(namedSong(other, data).voice).toBe('角色乙');
    expect(first.title).toBe('【春】合唱');
    for (const q of ['春', '合唱', '独唱', '角色甲', '排练 A']) expect(matchesVersion(first, data, q)).toBe(true);
    expect(matchesVersion(other, data, '排练 A')).toBe(false);
    delete data.titles[id]; delete data.versions['v:first'];
    expect(namedSong(first, data)).toEqual(first);
  });

  it('reattaches a temporarily missing source and keeps hand order when a source title changes', () => {
    const { data } = catalog([song('a'), song('b')], emptyCollections());
    const a = data.sources['local:a'];
    toggleLike(data, a);
    const offline = catalog([song('b')], data);
    expect(visibleAlbums(offline.groups, offline.data).shown).toHaveLength(1);
    const { groups, data: back } = catalog([song('b'), song('a', 'b')], offline.data);
    expect(groups).toHaveLength(2);
    expect(folderOf(back).order[0]).toBe(a);
    expect(folderOf(back, 'liked').order).toEqual([a]);
  });

  it('distinguishes pages and learns a new source for the same original title', () => {
    const bvid = 'BV1etaSzFEA7';
    const { data, groups } = catalog([1, 2].map(page =>
      ({ ...song(bvid + '-p' + page, '短歌' + page), bvid, page })), emptyCollections());
    expect(groups).toHaveLength(2);
    data.titles[groups[1].key] = '二次录音';
    const { groups: updated } = catalog([song('new', '短歌2'), ...groups.flatMap(g => g.versions)], data);
    expect(updated[0]).toMatchObject({ key: groups[1].key, title: '二次录音' });
    expect(updated[0].sources).toHaveLength(2);
  });
});

describe('organizing songs', () => {
  it('trims names, rejects empty and equivalent folder names and protects built-in views', () => {
    const data = emptyCollections();
    nameFolder(data, '  お気に入り (A) ・ 秋  ');
    expect(data.folders.at(-1)?.name).toBe('お気に入り (A) ・ 秋');
    expect(() => nameFolder(data, 'お気に入り (ａ) ・ 秋')).toThrow(/已经用过/);
    expect(() => cleanName('　 ')).toThrow();
    expect(() => cleanName('雪\n风')).toThrow();
    expect(() => removeFolder(data, 'liked')).toThrow();
    expect(() => nameFolder(data, '改名', 'all')).toThrow();
  });

  it('deduplicates batch moves and keeps other views after unliking or removing a folder', () => {
    const { data } = catalog([song('a'), song('b')], emptyCollections());
    nameFolder(data, '练习'); nameFolder(data, '收藏夹');
    const [a, b] = folderOf(data).order;
    const [first, second] = data.folders.slice(2).map(x => x.id);
    assignSongs(data, [first, second], [b, a, a]);
    assignSongs(data, [first], [a, b]);
    expect(folderOf(data, first).order).toEqual([b, a]);
    toggleLike(data, a, 123); toggleLike(data, a);
    expect(data.likes).toEqual({});
    assignSongs(data, [second], [b], true);
    data.active = first;
    removeFolder(data, first);
    expect(folderOf(data).order).toEqual([a, b]);
    expect(folderOf(data, second).order).toEqual([a]);
    expect(validateCollections(data)).toBe(data);
  });

  it('keeps independent manual lists across temporary sorts, appends new songs and preserves ties', () => {
    const { data, groups } = catalog([song('b'), song('c'), song('a')], emptyCollections());
    const f = folderOf(data);
    const [b, c, a] = f.order;
    f.sort = 'custom'; moveSong(f, a, b);
    expect(f.order).toEqual([a, b, c]);
    moveSong(f, b, c);
    f.sort = 'title';
    expect(visibleAlbums(groups, data).shown.map(g => g.key)).toEqual([a, b, c]);
    moveSong(f, a, b);
    f.sort = 'recent';
    expect(visibleAlbums(groups, data).shown.map(g => g.key)).toEqual([a, c, b]);
    f.sort = 'custom';
    const next = catalog([song('z'), ...groups.flatMap(g => g.versions)], data);
    expect(visibleAlbums(next.groups, next.data).shown.map(g => g.key)).toEqual([a, c, b, 'g:local:z']);
    expect(visibleAlbums(next.groups, next.data, 'b').shown).toHaveLength(1);
    expect(f.order).toEqual([a, c, b]);
  });

  it('groups by learned or liked date with unknown dates last', () => {
    const jan = new Date(2025, 0, 15).getTime(), feb = new Date(2025, 1, 15).getTime();
    const { data, groups } = catalog([song('a', 'a', 0), song('b', 'b', feb), song('c', 'c', jan)], emptyCollections());
    const list = () => visibleAlbums(groups, data);
    const names = () => list().shown.map(g => g.title).join('');
    folderOf(data).monthly = true;
    expect([...list().sections.keys()]).toEqual(['2025 年 2 月', '2025 年 1 月', '时间未知']);
    folderOf(data).sort = 'oldest';
    expect(names()).toBe('cba');
    toggleLike(data, groups[0].key, feb); toggleLike(data, groups[2].key, jan);
    folderOf(data).monthly = false;
    folderOf(data).sort = 'favorites';
    expect(names()).toBe('cab');
    data.active = 'liked';
    folderOf(data).monthly = true;
    expect(names()).toBe('ac');
    expect([...list().sections.keys()]).toEqual(['2025 年 2 月', '2025 年 1 月']);
  });
});

describe('safe persistence', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'singinglab-organize-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('keeps a legacy local song attached when the editor atomically replaces its metadata', async () => {
    const root = join(dir, 'songs'), folder = join(root, '中文 歌曲'), ids = join(dir, 'local-identities');
    await mkdir(folder, { recursive: true });
    const meta = join(folder, 'song.json');
    await writeFile(meta, JSON.stringify({ title: '练习曲', voiceId: 'v1' }));
    await writeFile(join(folder, 'mix.mp3'), 'audio');
    const lib = new Library([root], ids);
    const legacy = (await new Library([root]).list())[0].id;
    const { data, groups } = catalog(await lib.list(), emptyCollections());
    expect(groups[0].versions[0].id).toBe(legacy);
    expect(await readdir(dir)).toEqual(['songs']);
    const key = groups[0].key;
    toggleLike(data, key); data.active = 'liked';
    data.titles[key] = '另一个名字';
    data.versions['v:' + legacy] = '轻声版';
    await collectionStore(dir).save(data);
    await lib.rememberLocalId(legacy, folder);
    // If rendering stops before publication, the old song and metadata still open.
    expect(await new Library([root], ids).detail(legacy)).toMatchObject({ id: legacy, keyShift: 0 });
    await lib.rememberLocalId(legacy, folder);
    expect(await readdir(ids)).toHaveLength(1);
    const edited = join(folder, 'new.json');
    await writeFile(edited, JSON.stringify({ title: '练习曲', voiceId: 'v1', keyShift: 2 }));
    await rename(edited, meta);
    const reopened = new Library([root], ids);
    expect(await reopened.detail(legacy)).toMatchObject({ id: legacy, keyShift: 2 });
    const updated = catalog(await reopened.list(), (await collectionStore(dir).load()).collections);
    const shown = visibleAlbums(updated.groups, updated.data).shown;
    expect(shown).toHaveLength(1);
    expect(namedSong(shown[0].versions[0], updated.data)).toMatchObject({ title: '另一个名字', voice: '轻声版 · v1' });
    // A copy of the same song.json has a different directory identity.
    const copy = join(root, '另一份 副本');
    await mkdir(copy);
    await copyFile(meta, join(copy, 'song.json'));
    await writeFile(join(copy, 'mix.mp3'), 'other');
    await expect(reopened.rememberLocalId(legacy, copy)).rejects.toThrow();
    expect(await reopened.list()).toHaveLength(2);
    expect(await reopened.dirOf(legacy)).toBe(folder);
    const renamed = join(root, '移动后的 中文目录');
    await rename(folder, renamed);
    expect(await new Library([root], ids).dirOf(legacy)).toBe(renamed);
  });

  it('reserves the pinned legacy ID across roots when a copy reuses the old metadata file number', async () => {
    const first = join(dir, 'first'), last = join(dir, 'last'), ids = join(dir, 'identities');
    const folder = join(last, '99 原件'), copy = join(first, '00 副本');
    await mkdir(folder, { recursive: true });
    await mkdir(copy, { recursive: true });
    const file = join(folder, 'song.json');
    await writeFile(file, '{"title":"旧版"}');
    await writeFile(join(folder, 'mix.mp3'), 'original');
    const lib = new Library([first, last], ids);
    const [{ id }] = await lib.list();
    await lib.rememberLocalId(id, folder);
    expect((await lib.list()).map(s => s.id)).toEqual([id]);
    // Keep the exact old inode without depending on how quickly a filesystem recycles it.
    await rename(file, join(copy, 'song.json'));
    await writeFile(file, '{"title":"原件","keyShift":2}');
    await writeFile(join(copy, 'mix.mp3'), 'copy');
    const original = join(last, '98 改名后');
    await rename(folder, original);
    for (const roots of [[first, last], [last, first]]) {
      const reopened = new Library(roots, ids);
      expect(await reopened.dirOf(id)).toBe(original);
      expect(await reopened.detail(id)).toMatchObject({ title: '原件', keyShift: 2 });
      const other = (await reopened.list()).find(s => s.id !== id)!;
      expect(other.id).toMatch(/^copy-/);
      expect(await reopened.dirOf(other.id)).toBe(copy);
      const hidden = new Library(roots, ids, key => key === id);
      expect(await hidden.dirOf(id)).toBeNull();
      expect((await hidden.list()).map(s => s.id)).toEqual([other.id]);
    }
    // An unavailable root must not transfer a favorite or a saved edit to the copy.
    const offline = new Library([first], ids);
    expect(await offline.audioPath(id)).toBeNull();
    const [remaining] = await offline.list();
    expect(remaining.id).toMatch(/^copy-/);
    expect(await offline.dirOf(remaining.id)).toBe(copy);
    offline.setDirs([first, last]);
    expect(await offline.dirOf(id)).toBe(original);
  });

  it('refuses to start an in-place save when the local identity cannot be recorded', async () => {
    const root = join(dir, 'songs'), folder = join(root, '测试 歌曲'), ids = join(dir, 'local-identities');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'song.json'), '{}');
    await writeFile(join(folder, 'mix.mp3'), 'before');
    await writeFile(ids, 'unrelated file');
    const lib = new Library([root], ids);
    const { id } = (await lib.list())[0];
    await expect(lib.rememberLocalId(id, folder)).rejects.toThrow();
    expect((await new Library([root], ids).detail(id))?.id).toBe(id);
    expect(await readFile(join(folder, 'song.json'), 'utf8')).toBe('{}');
    expect(await readFile(join(folder, 'mix.mp3'), 'utf8')).toBe('before');
    expect(await readFile(ids, 'utf8')).toBe('unrelated file');
  });

  it('opens a legacy library without writes and never moves or edits songs or sidecars', async () => {
    const root = join(dir, 'songs');
    const files = ['song.json', 'mix.mp3', 'cover.png', 'lyrics.lrc', 'edit.json', 'mv.mp4'];
    for (const id of ['a', 'b']) {
      await mkdir(join(root, id), { recursive: true });
      for (const f of files) await writeFile(join(root, id, f), f === 'song.json'
        ? JSON.stringify({ title: '同一首歌', voice: id }) : id + f);
    }
    const snapshot = async () => Promise.all((await readdir(root, { recursive: true, withFileTypes: true }))
      .filter(f => f.isFile()).map(async f => [f.parentPath, f.name, await readFile(join(f.parentPath, f.name), 'utf8')]));
    const before = await snapshot();
    const store = collectionStore(dir);
    const { groups, data } = catalog(await new Library([root]).list(), (await store.load()).collections);
    expect(await readdir(dir)).toEqual(['songs']);
    expect(groups).toHaveLength(1);
    expect(groups[0].versions).toHaveLength(2);
    nameFolder(data, '训练中');
    data.active = data.folders[2].id;
    assignSongs(data, [data.active], [groups[0].key]);
    data.titles[groups[0].key] = '新名字';
    data.versions['v:a'] = '轻声';
    await store.save(data);
    const reopened = catalog(await new Library([root]).list(), (await collectionStore(dir).load()).collections);
    expect(visibleAlbums(reopened.groups, reopened.data).shown[0]).toMatchObject({ title: '新名字' });
    expect(reopened.groups[0].versions).toHaveLength(2);
    expect(await snapshot()).toEqual(before);
    expect(JSON.parse(await readFile(join(dir, 'collections.json.bak'), 'utf8'))).toEqual(emptyCollections());
  });

  it('serializes competing edits, recovers a damaged main file and refuses to overwrite newer formats', async () => {
    const store = collectionStore(dir);
    const output = await Promise.allSettled([store.save(emptyCollections()), store.save(emptyCollections())]);
    expect(output.map(r => r.status)).toEqual(['fulfilled', 'rejected']);
    const first = (await store.load()).collections;
    await store.save(first);
    const file = join(dir, 'collections.json');
    await writeFile(file, '{');
    expect(await store.load()).toMatchObject({ collections: first, collectionWarning: expect.any(String) });
    await store.save(first);
    expect((await store.load()).collections.revision).toBe(2);
    await writeFile(file, '{"schema":2}');
    expect((await store.load()).collectionLocked).toBe(true);
    await expect(store.save(first)).rejects.toThrow(/升级插件/);
    expect(await readFile(file, 'utf8')).toBe('{"schema":2}');
    await writeFile(file, 'x');
    await writeFile(file + '.bak', 'x');
    expect((await store.load()).collectionLocked).toBe(true);
    await expect(store.save(emptyCollections())).rejects.toThrow(/暂停写入/);
    expect(await readFile(file, 'utf8')).toBe('x');
  });

  it('rejects malformed references, duplicate ids and inaccessible system categories before writing', async () => {
    const store = collectionStore(dir);
    const { data } = catalog([song('a')], emptyCollections());
    for (const edit of [
      { active: 'missing' }, { sources: { '../': 'g:local:a' } }, { likes: { 'g:local:a': 12 } },
      { versions: { 'v:../song': 'abc' } }, { folders: [...data.folders, data.folders[0]] },
      { folders: data.folders.map(f => ({ ...f, sort: 'not-a-sort' })) },
    ]) await expect(store.save({ ...data, ...edit })).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });
});
