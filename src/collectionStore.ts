import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanName, emptyCollections, folderKey, sorts, type Collections } from './collections';

const maxBytes = 4 * 1024 * 1024;
const source = /^(?:local:[\w-][\w.-]{0,79}|BV[0-9A-Za-z]{10}-p[1-9]\d*)$/;
const group = (key: string) => typeof key === 'string' && key.startsWith('g:') && source.test(key.slice(2));
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const validName = (s: unknown) => typeof s === 'string' && cleanName(s) === s;

export class FutureCollections extends Error {}

/** 不把残缺或来自新版本的文件当成空白歌库覆盖。 */
export function validateCollections(input: unknown): Collections {
  const check: (ok: unknown) => asserts ok = ok => {
    if (!ok) throw new Error('整理记录不完整，未保存更改');
  };
  check(record(input));
  if (typeof input.schema === 'number' && input.schema > 1) throw new FutureCollections('整理记录来自更高版本，请升级插件');
  const data = input as unknown as Collections;
  check(data.schema === 1 && Number.isSafeInteger(data.revision) && data.revision >= 0);
  check(record(data.sources) && record(data.titles) && record(data.versions) && record(data.likes));
  const ids = new Set(Object.values(data.sources));
  for (const [key, value] of Object.entries(data.sources)) check(source.test(key) && group(value));
  for (const [key, value] of Object.entries(data.titles)) check(ids.has(key) && validName(value));
  for (const [key, value] of Object.entries(data.versions)) check(/^v:[\w-][\w.-]{0,79}$/.test(key) && validName(value));
  for (const [key, t] of Object.entries(data.likes)) check(ids.has(key) && Number.isSafeInteger(t) && t > 0 && t <= 8.64e15);

  check(Array.isArray(data.folders) && data.folders.length >= 2);
  const names = new Set<string>(), views = new Set<string>();
  const builtins = emptyCollections().folders;
  for (const [i, folder] of data.folders.entries()) {
    check(record(folder) && validName(folder.name) && typeof folder.id === 'string');
    const { id, name, sort, monthly, order } = folder;
    check(i < 2 ? id === builtins[i].id && name === builtins[i].name : /^folder-[\w-]{1,64}$/.test(id));
    check(!names.has(folderKey(name)) && !views.has(id));
    names.add(folderKey(name));
    views.add(id);
    check(typeof sort === 'string' && Object.hasOwn(sorts, sort) && (sort !== 'likedAt' || id === 'liked'));
    check(typeof monthly === 'boolean' && !(monthly && sort === 'custom'));
    check(Array.isArray(order) && new Set(order).size === order.length && order.every(key => ids.has(key)));
    if (id === 'all') check(order.length === ids.size);
    if (id === 'liked') check(order.length === Object.keys(data.likes).length && order.every(key => data.likes[key]));
  }
  check(views.has(data.active));
  return data;
}

type Snapshot = { collections: Collections; collectionWarning?: string; collectionLocked?: boolean };

export function collectionStore(dir: string) {
  const file = join(dir, 'collections.json');
  const backup = file + '.bak';

  async function read(path: string) {
    const info = await lstat(path).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err;
      return null;
    });
    if (!info) return null;
    if (!info.isFile() || info.size > maxBytes) throw new Error('整理记录文件异常');
    return validateCollections(JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, '')));
  }

  async function load(): Promise<Snapshot> {
    let damaged = false;
    try {
      const collections = await read(file);
      if (collections) return { collections };
    } catch (err) {
      if (err instanceof FutureCollections) return { collections: emptyCollections(), collectionWarning: err.message, collectionLocked: true };
      damaged = true;
    }
    try {
      const collections = await read(backup);
      if (collections) return { collections, collectionWarning: '整理记录无法读取，已使用上次备份。下一次保存会恢复记录。' };
    } catch { damaged = true; }
    return damaged ? {
      collections: emptyCollections(), collectionWarning: '整理记录和备份都无法读取，已暂停写入。原歌曲仍能播放。', collectionLocked: true,
    } : { collections: emptyCollections() };
  }

  async function replace(path: string, text: string) {
    const tmp = join(dir, 'collections-' + randomUUID() + '.tmp');
    try {
      await writeFile(tmp, text, { flag: 'wx', flush: true });
      await rename(tmp, path);
    } finally { await rm(tmp, { force: true }).catch(() => {}); }
  }

  let pending = Promise.resolve();
  function save(input: unknown) {
    const operation = pending.then(async () => {
      const next = validateCollections(input);
      const { collections: previous, collectionWarning, collectionLocked } = await load();
      if (collectionLocked) throw new Error(collectionWarning);
      if (previous.revision !== next.revision) throw new Error('歌库整理记录已更新，请刷新后重试');
      const collections = { ...next, revision: previous.revision + 1 };
      const serialized = JSON.stringify(collections);
      if (Buffer.byteLength(serialized) > maxBytes) throw new Error('整理记录过大，未保存更改');
      await mkdir(dir, { recursive: true });
      // 初次写入前也备份空白状态。主文件损坏时保留唯一可用的备份。
      if (!collectionWarning) await replace(backup, JSON.stringify(previous));
      await replace(file, serialized);
      return collections;
    });
    pending = operation.then(() => {}, () => {});
    return operation;
  }
  return { load, save };
}
