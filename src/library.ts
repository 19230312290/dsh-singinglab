/**
 * 歌库：一个或几个目录，每首歌一个子目录，里面有 song.json 和 mix.mp3（学歌程序 prepare.py 的产物）。
 * 界面使用安全的歌曲 id，磁盘目录和成品 MP3 可以改名。
 */

import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile, lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parseVideoRef } from './bili';
import { sourceKey } from './songGroups';

export interface LyricLine {
  start: number;
  end: number;
  text: string;
  tokens?: string[];
  at?: number[];
}

export interface Section { startSec: number; endSec: number; kind: string }

/** 列表里每首歌的摘要（不带歌词、节拍这些大字段） */
export interface SongSummary {
  /** Opaque identity of this source and directory. Used only when confirming a removal. */
  trashStamp?: string;
  id: string;
  title: string;
  artist: string;
  /** B 站 UP 主 */
  who: string;
  durationSec: number;
  bvid: string | null;
  page?: number;
  hasLyrics: boolean;
  keyShift: number;
  learnedAt: number;
  audioReady?: boolean;
  alias?: string;
  sourceTitle?: string;
  voice?: string;
  voiceId?: string;
  localOrigin?: string;
  vocalRoute?: 'lead' | 'vocals' | 'acapella';
  preciseSeparation?: boolean;
}

/** 播放一首歌时页面要的全部数据 */
export interface SongDetail extends SongSummary {
  bpm: number | null;
  beats: number[];
  downbeats: number[];
  sections: Section[];
  lyrics: LyricLine[];
  source: string;
}

const ID = /^[\w-][\w.-]{0,79}$/; // 不以点开头：.relearn-<id> 是正在重学的临时目录
export const validId = (id: string | null): id is string => !!id && ID.test(id) && id !== '.' && id !== '..';

const bvidOf = (id: string, source: string): string | null => (id.match(/^(BV[0-9A-Za-z]{10})/) ?? source.match(/(BV[0-9A-Za-z]{10})/))?.[1] ?? null;

/** 早期歌包可能把分 P 只留在文件夹名里。不能从别的 BV 或随意的标题取数字。 */
export function songPage(id: string, bvid: string, page?: number): number {
  const legacy = /^(BV[0-9A-Za-z]{10})-p([1-9]\d*)(?:-v[0-9a-f]{20})?$/.exec(id);
  return page ?? (legacy?.[1] === bvid && Number.isSafeInteger(Number(legacy[2])) ? Number(legacy[2]) : 1);
}

function summarize(id: string, d: any, learnedAt: number): SongDetail {
  const source = typeof d.source === 'string' ? d.source : '';
  const bvid = bvidOf(id, source);
  const lyrics: LyricLine[] = Array.isArray(d.lyrics) ? d.lyrics.filter((l: any) => typeof l?.start === 'number' && typeof l?.text === 'string') : [];
  return {
    id,
    title: String(d.title ?? id),
    artist: String(d.artist ?? ''),
    sourceTitle: String(d.sourceTitle ?? ''),
    voice: typeof d.voice === 'string' ? d.voice : undefined,
    voiceId: d.voiceId,
    localOrigin: !bvid && typeof d.localOrigin === 'string' && validId(d.localOrigin) ? d.localOrigin : undefined,
    vocalRoute: d.vocalRoute,
    preciseSeparation: d.preciseSeparation,
    who: String(d.who ?? ''),
    durationSec: Number(d.durationSec) || 0,
    bvid,
    page: bvid ? songPage(id, bvid, parseVideoRef(source)?.page) : undefined,
    hasLyrics: lyrics.length > 0,
    keyShift: Number(d.keyShift) || 0,
    learnedAt,
    bpm: typeof d.bpm === 'number' ? d.bpm : null,
    beats: Array.isArray(d.beats) ? d.beats : [],
    downbeats: Array.isArray(d.downbeats) ? d.downbeats : [],
    sections: Array.isArray(d.sections) ? d.sections : [],
    lyrics,
    source,
  };
}

const brief = (s: SongDetail): SongSummary => ({
  voice: s.voice, voiceId: s.voiceId, page: s.page, localOrigin: s.localOrigin, vocalRoute: s.vocalRoute, preciseSeparation: s.preciseSeparation,
  trashStamp: s.trashStamp, id: s.id, title: s.title, artist: s.artist, who: s.who, durationSec: s.durationSec,
  alias: s.alias, audioReady: s.audioReady, sourceTitle: s.sourceTitle, bvid: s.bvid, hasLyrics: s.hasLyrics, keyShift: s.keyShift, learnedAt: s.learnedAt,
});

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 20);
const legacyId = /^local-[0-9a-f]{20}$/;

/** 角色 ID 可能带中文、空格或与其他角色重名。目录和队列使用相同的稳定 ID。 */
export function versionId(bvid: string, page: number, voiceId?: string): string {
  return `${bvid}-p${page}${voiceId ? '-v' + hash(voiceId) : ''}`;
}

/** 旧歌和用户复制的歌保持原有编号。只接受与来源、角色同时吻合的新编号。 */
export function storedSongId(bvid: string, page: number, data: Record<string, unknown>): string {
  if (typeof data.voiceId === 'string' && data.versionId === versionId(bvid, page, data.voiceId)) return data.versionId;
  return versionId(bvid, page);
}

export const localVersionId = (origin: string, voice: string) => 'local-v' + hash(JSON.stringify([origin, voice]));

// 早期 recipe.json 只记录了模型路径。仅识别插件固定的 voices/<id>/model.pth 布局，
// 不用显示名、歌手名或通用的 model 文件名来猜角色，更不访问配置中的任何路径。
function recordedVoice(data: Record<string, unknown>): string | undefined {
  const explicit = typeof data.voiceId === 'string' && data.voiceId.trim() ? data.voiceId : undefined;
  const path = typeof data.rvcModel === 'string' ? /(?:^|[\\/])voices[\\/]([^\\/]+)[\\/]model\.pth$/i.exec(data.rvcModel)?.[1] : undefined;
  if (explicit && path && explicit !== path) return;
  return explicit || path;
}

async function voiceInfo(dir: string, data: Record<string, unknown>) {
  const voiceId = recordedVoice(data);
  if (voiceId) return { voiceId };
  for (const name of ['recipe.json', 'sing.json']) {
    try {
      const file = join(dir, name);
      if (!(await lstat(file)).isFile()) continue;
      const cfg = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
      return { voiceId: recordedVoice(cfg), voice: data.voice || cfg.voice };
    } catch { /* 旧歌可能没有单独保存配方。 */ }
  }
  return { voiceId: undefined };
}

async function audioIn(dir: string): Promise<string | null> {
  const files = (await readdir(dir, { withFileTypes: true }).catch(() => []))
    .filter((f) => f.isFile() && !f.name.startsWith('.') && /\.mp3$/i.test(f.name));
  const audio = files.find((f) => f.name.toLowerCase() === 'mix.mp3') ?? (files.length === 1 ? files[0] : null);
  return audio ? join(dir, audio.name) : null;
}

interface Entry {
  dir: string;
  audio: string;
  stamp: string;
  record: string;
  pinned: boolean;
  song: SongDetail;
}

export class Library {
  private byId = new Map<string, Entry>();
  private byDir = new Map<string, Entry>();
  constructor(private dirs: string[], private readonly identities?: string,
    private readonly hidden: (id: string, stamp?: string) => boolean = () => false) {}

  // 旧本地歌曲的编号来自 song.json 的文件号。修音会原子替换这个文件，
  // 所以首次原地保存前，把旧编号绑定到原目录。外部歌包不能自报该编号。
  private async identityFile(dir: string) {
    const st = await lstat(dir, { bigint: true });
    if (!st.isDirectory()) throw new Error('歌曲目录已变化，请重新打开');
    const key = hash([st.dev, st.ino || dir, st.birthtimeNs].join(':'));
    return join(this.identities!, key + '.id');
  }

  private async pinnedId(dir: string) {
    if (!this.identities) return;
    const file = await this.identityFile(dir);
    return this.readPin(file);
  }

  private async readPin(file: string) {
    const info = await lstat(file).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err;
    });
    if (!info) return;
    if (!info.isFile() || info.size !== 26) throw new Error('歌曲编号记录异常');
    const id = await readFile(file, 'utf8');
    if (!legacyId.test(id)) throw new Error('歌曲编号记录异常');
    return id;
  }

  // 离线歌库的绑定也要预留。读取失败的记录不能用文件名猜出旧编号。
  private async pins() {
    const pins = new Map<string, string>();
    const root = this.identities;
    if (!root || !(await lstat(root).catch(() => null))?.isDirectory()) return pins;
    const files = await readdir(root, { withFileTypes: true }).catch(() => []);
    for (const file of files) {
      if (!file.isFile() || !/^[0-9a-f]{20}\.id$/.test(file.name)) continue;
      const id = await this.readPin(join(root, file.name)).catch(() => undefined);
      if (id) pins.set(file.name, id);
    }
    return pins;
  }

  async rememberLocalId(id: string, dir: string) {
    if (!this.identities || !legacyId.test(id) || validId(basename(dir))) return;
    const current = await this.locate(id);
    if (!current || current.dir !== dir || current.song.bvid) throw new Error('歌曲位置已变化，请重新打开');
    await mkdir(this.identities, { recursive: true });
    if (!(await lstat(this.identities)).isDirectory()) throw new Error('歌曲编号目录不可用');
    const old = await this.pinnedId(dir);
    if (old === id) return;
    if (old) throw new Error('歌曲编号已变化，请重新打开');
    const file = await this.identityFile(dir);
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(tmp, id, { flag: 'wx', flush: true });
      await rename(tmp, file);
      this.byDir.delete(dir);
    } finally { await rm(tmp, { force: true }).catch(() => {}); }
  }

  setDirs(dirs: string[]): void {
    this.dirs = dirs;
    this.byId.clear();
    this.byDir.clear();
  }

  private async read(dir: string, pins?: ReadonlyMap<string, string>): Promise<Entry | null> {
    try {
      const file = join(dir, 'song.json');
      const [st, folder] = await Promise.all([lstat(file), lstat(dir, { bigint: true })]);
      if (!st.isFile() || !folder.isDirectory()) return null;
      const audio = await audioIn(dir);
      if (!audio) return null;
      const identity = [folder.dev, folder.ino || dir, folder.birthtimeNs].join(':');
      const stamp = [identity, st.ino, st.mtimeMs, st.ctimeMs, st.size, audio].join(':');
      const cached = this.byDir.get(dir);
      const binding = pins?.get(hash(identity) + '.id');
      if (cached?.stamp === stamp && cached.song.audioReady &&
          (!pins || binding === (cached.pinned ? cached.song.id : undefined))) return cached;
      const data = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
      const ref = parseVideoRef(String(data.source ?? ''));
      const name = basename(dir);
      const stored = ref ? storedSongId(ref.bvid, songPage(name, ref.bvid, ref.page), data)
        : typeof data.localOrigin === 'string' && validId(data.localOrigin) && typeof data.voiceId === 'string' &&
            data.versionId === localVersionId(data.localOrigin, data.voiceId) ? String(data.versionId)
        : undefined;
      const pinned = stored === undefined
        ? (pins ? binding : await this.pinnedId(dir).catch(() => undefined)) : undefined;
      const id = stored ?? pinned ?? (validId(name) ? name : 'local-' + hash(String(st.ino || dir)));
      const song = summarize(id, { ...data, ...await voiceInfo(dir, data) }, st.mtimeMs);
      const fileInfo = await lstat(audio);
      if (!fileInfo.isFile()) return null;
      song.audioReady = fileInfo.size > 0;
      song.trashStamp = createHash('sha256').update(JSON.stringify([identity, sourceKey(song), song.voiceId, song.source])).digest('hex');
      song.alias = [name, basename(audio).slice(0, -4)].filter((s) => s !== id && s.toLowerCase() !== 'mix').join(' ');
      return { dir, audio, stamp, record: st.ino ? st.dev + ':' + st.ino : '', pinned: !!pinned, song };
    } catch {
      return null;
    }
  }

  async list(): Promise<SongSummary[]> {
    const dirs = this.dirs;
    const byId = new Map<string, Entry>();
    const byDir = new Map<string, Entry>();
    const pins = await this.pins();
    const reserved = new Set(pins.values());
    for (const root of new Set(dirs)) {
      const children = await readdir(root, { withFileTypes: true }).catch(() => []);
      const entries = await Promise.all(children
        .filter((f) => f.isDirectory() && !f.name.startsWith('.'))
        .map((f) => this.read(join(root, f.name), pins)));
      // 同源副本不覆盖原目录；根目录按配置顺序优先。
      const rank = (e: Entry) => Number(basename(e.dir) !== e.song.id);
      for (const e of entries.filter((v): v is Entry => !!v).sort((a, b) => rank(a) - rank(b) || a.dir.localeCompare(b.dir))) {
        if (byDir.has(e.dir)) continue;
        byDir.set(e.dir, e);
      }
    }
    // 原子替换后文件号可能立即被副本复用。先跨所有歌库为已绑定的原目录保留编号。
    for (const e of byDir.values()) {
      const duplicate = byId.has(e.song.id) || (!e.pinned && reserved.has(e.song.id));
      byId.set(duplicate ? 'copy-' + hash(e.dir) : e.song.id, e);
    }
    // Reserve duplicate IDs before filtering, so a hidden original never promotes a copy.
    for (const [id, entry] of byId) if (this.hidden(id, entry.song.trashStamp)) byId.delete(id);
    if (dirs === this.dirs) {
      this.byId = byId;
      this.byDir = byDir;
    }
    return Array.from(byId, ([id, e]) => ({ ...brief(e.song), id })).sort((a, b) => b.learnedAt - a.learnedAt);
  }

  private async locate(id: string): Promise<Entry | null> {
    if (!validId(id)) return null;
    const hit = this.byId.get(id);
    if (hit && !this.hidden(id, hit.song.trashStamp) && (await lstat(hit.dir).catch(() => null))?.isDirectory() && await this.read(hit.dir) === hit) return hit;
    await this.list();
    return this.byId.get(id) ?? null;
  }

  assertAvailable(id: string) {
    if (this.hidden(id)) throw new Error('此版本在回收站，请先恢复再试');
  }

  async canRestore(items: { id: string; stamp: string }[]) {
    const raw = new Library(this.dirs, this.identities);
    const all = await raw.list();
    return items.every(item => all.some(song => song.id === item.id && song.trashStamp === item.stamp && song.audioReady));
  }

  async detail(id: string): Promise<SongDetail | null> {
    const e = await this.locate(id);
    return e ? { ...e.song, id } : null;
  }

  async dirOf(id: string): Promise<string | null> {
    return (await this.locate(id))?.dir ?? null;
  }

  /** 通过版本行核对来源。文件丢失时保留已列出的目录，避免回退到另一个同源副本。 */
  async versionFile(id: string, source: string) {
    if (!validId(id)) return null;
    if (!this.byId.has(id)) await this.list();
    let entry = this.byId.get(id);
    if (!entry || this.hidden(id, entry.song.trashStamp) || sourceKey({ ...entry.song, id }) !== source) return null;
    const folder = await lstat(entry.dir).catch(() => null);
    if (!folder) {
      // 目录改名后只接受原来那份 song.json，不能把另一份同源副本当作它。
      const record = entry.record;
      await this.list();
      entry = this.byId.get(id);
      if (!entry || !record || entry.record !== record || sourceKey({ ...entry.song, id }) !== source) return null;
    } else if (!folder.isDirectory()) return null;
    const { dir } = entry;
    const current = await this.read(dir);
    if (!current) {
      if (!(await lstat(join(dir, 'song.json')).catch(() => null))?.isFile()) return null;
      return { dir, audio: null };
    }
    if (current.song.id !== entry.song.id || sourceKey({ ...current.song, id }) !== source) return null;
    const audio = await lstat(current.audio).catch(() => null);
    return { dir, audio: audio?.isFile() && audio.size > 0 ? current.audio : null };
  }

  async audioPath(id: string): Promise<string | null> {
    return (await this.locate(id))?.audio ?? null;
  }
}
