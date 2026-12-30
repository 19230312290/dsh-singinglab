import { randomUUID } from 'node:crypto';
import { appendFile, lstat, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { catalog, type Collections } from './collections';
import { validId, type Library } from './library';
import { sourceKey } from './songGroups';
import type { Job } from './learner';

export interface TrashRequest { scope: 'version' | 'song'; key: string; ids: string[]; revision: number; stamps?: string[] }
interface Item { id: string; stamp: string }
interface Batch { result: 'removed' | 'restored'; scope: TrashRequest['scope']; token: string; items: Item[]; at: number; restored?: number }
const changed = '歌库内容已变化，请刷新后重新确认';
const locked = '回收站记录暂时无法读取，请检查文件权限和备份。未修改歌曲。';

// Keep all references intact. A successful log entry and its visibility change
// are the same atomic file replacement. The playlist never supplies a path.
export class Trash {
  private readonly file: string;
  private history: Batch[] = [];
  private hidden = new Map<string, string>();
  private stamps = new Set<string>();
  private busy = false;
  private disk = '';
  private readers = 0;
  private damaged = false;
  constructor(private readonly dir: string) { this.file = join(dir, 'trash-v1.json'); }

  private publish(history: Batch[]) {
    const hidden = new Map<string, string>();
    for (const batch of history) {
      if (batch.result !== (batch.restored ? 'restored' : 'removed') || !['song', 'version'].includes(batch.scope) || typeof batch.token !== 'string' ||
          !Number.isSafeInteger(batch.at) || !Array.isArray(batch.items) || !batch.items.length ||
          (batch.restored !== undefined && !Number.isSafeInteger(batch.restored))) throw new Error(locked);
      for (const item of batch.items) {
        if (typeof item.id !== 'string' || !validId(item.id) || !/^[a-f0-9]{64}$/.test(item.stamp)) throw new Error(locked);
        if (!batch.restored) hidden.set(item.id, item.stamp);
      }
    }
    this.history = history;
    this.hidden = hidden;
    this.stamps = new Set(hidden.values());
  }
  async load() {
    try {
      const entry = await lstat(this.file).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e;
      });
      if (!entry) return;
      if (!entry.isFile()) throw new Error(locked);
      this.disk = await readFile(this.file, 'utf8');
      const data = JSON.parse(this.disk);
      if (!Array.isArray(data)) throw new Error(locked);
      this.publish(data);
    } catch { this.damaged = true; }
  }
  get warning() { return this.damaged ? locked : undefined; }
  get latest() { return this.history.findLast(batch => !batch.restored)?.token ?? null; }
  get hiddenIds() { return [...this.hidden.keys()]; }
  has = (id: string, stamp?: string) => stamp ? this.stamps.has(stamp) : this.hidden.has(id);
  assertWritable = (id: string, queued = false) => {
    if ((this.busy && !queued) || this.damaged || this.has(id))
      throw new Error(this.warning ?? (this.busy ? '歌库正在更新，请稍后重试' : '这个版本在回收站，请先恢复再重学'));
  };
  async protect<T>(action: () => Promise<T>): Promise<T> {
    if (this.damaged) throw new Error(locked);
    if (this.busy) throw new Error('回收站正在更新，请稍后再试');
    this.readers++;
    try { return await action(); } finally { this.readers--; }
  }
  async change(request: TrashRequest | { restore: string }, library: Library, snapshot: () => Promise<{
    collections: Collections; collectionLocked?: boolean }>, jobs: () => Job[]) {
    const acquired = !this.busy;
    if (acquired) this.busy = true;
    let scope: string = 'unknown';
    let ids: string[] = [];
    try {
      if (!acquired) throw new Error('正在操作回收站，请稍后再试');
      if (this.damaged) throw new Error(locked);
      const at = Date.now();
      let history: Batch[];
      if ('restore' in request) {
        const last = this.history.findLast(b => !b.restored);
        if (!last || request.restore !== last.token) throw new Error(changed);
        ids = last.items.map(i => i.id);
        scope = 'restore';
        if (!await library.canRestore(last.items)) throw new Error('未找到回收站里的原成品，请先还原文件或接回歌库目录，再重试。');
        history = this.history.map(b => b === last ? { ...b, restored: at, result: 'restored' } : b);
      } else {
        if (!['song', 'version'].includes(request.scope) || !Array.isArray(request.ids) ||
          !request.ids.length || request.ids.some(id => typeof id !== 'string' || !validId(id)) ||
          new Set(request.ids).size !== request.ids.length) throw new Error(changed);
        scope = request.scope;
        ids = request.ids;
        if (ids.some(id => this.has(id))) throw new Error('回收站内已有相同编号的记录，请先恢复原版并核对歌库。');
        const { collections, collectionLocked } = await snapshot();
        if (collectionLocked || request.revision !== collections.revision) throw new Error(changed);
        const songs = await library.list();
        const targets = scope === 'song'
          ? catalog(songs, collections).groups.find(g => g.key === request.key)?.versions
          : songs.filter(song => 'v:' + song.id === request.key);
        if (!targets || targets.length !== ids.length || !targets.every(s => ids.includes(s.id))) throw new Error(changed);
        const sources = new Set(targets.map(sourceKey));
        if (jobs().some(j => (j.state === 'queued' || j.state === 'running') &&
          (ids.includes(j.id) || (j.targetId && ids.includes(j.targetId)) ||
            sources.has((j.bvid.startsWith('local-') ? 'local:' : '') + j.bvid + '-p' + j.page))))
          throw new Error('正在学这首歌，请等待完成或先取消任务');
        const items = ids.map((id, i) => {
          const target = targets.find(song => song.id === id);
          const stamp = target?.trashStamp;
          if (!stamp || !Array.isArray(request.stamps) || request.stamps[i] !== stamp) throw new Error(changed);
          return { id, stamp };
        });
        history = this.history.concat({ result: 'removed', at, token: randomUUID(), scope: request.scope, items });
      }
      if (this.readers) throw new Error('正在修音、导入或整理歌库，请稍后再试');
      // This temporary file is also the exclusive writer lock across plugin hosts.
      // Only its creator may clean it up. A stale write must never win on restart.
      const temp = this.file + '.pending';
      let own = false;
      const serialized = JSON.stringify(history);
      try {
        await mkdir(this.dir, { recursive: true });
        const handle = await open(temp, 'wx');
        own = true;
        try {
          const disk = await readFile(this.file, 'utf8').catch((e: NodeJS.ErrnoException) => {
            if (e.code !== 'ENOENT') throw e;
            return '';
          });
          if (disk !== this.disk) throw new Error(changed);
          await handle.writeFile(serialized);
          await handle.sync();
        } finally { await handle.close(); }
        await rename(temp, this.file);
        this.disk = serialized;
      } catch (e) {
        if (own) await rm(temp, { force: true }).catch(() => {});
        if ((e as Error).message === changed) throw new Error('其他窗口已更新回收站，请重启插件后再试。');
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('回收站仍有待完成的写入。请稍后重试，若反复出现请检查回收站记录。');
        throw new Error('回收站保存失败，请检查磁盘空间和写入权限。歌库未更改，可以重试。');
      }
      this.publish(history);
      return { token: this.latest };
    } catch (error) {
      const record = JSON.stringify({ at: Date.now(), scope, ids, result: 'rejected' });
      await appendFile(join(this.dir, 'trash-errors.jsonl'), record + '\n').catch(() => console.warn('SingingLab', record));
      throw error;
    } finally { if (acquired) this.busy = false; }
  }
}
