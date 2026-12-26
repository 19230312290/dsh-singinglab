/**
 * 歌库：一个或几个目录，每首歌一个子目录，里面有 song.json 和 mix.mp3（学歌程序 prepare.py 的产物）。
 * 界面使用安全的歌曲 id，磁盘目录和成品 MP3 可以改名。
 */

import { createHash } from 'node:crypto';
import { readdir, readFile, lstat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parseVideoRef } from './bili';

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
  id: string;
  title: string;
  artist: string;
  /** B 站 UP 主 */
  who: string;
  durationSec: number;
  bvid: string | null;
  hasLyrics: boolean;
  keyShift: number;
  learnedAt: number;
  alias?: string;
  sourceTitle?: string;
  voice?: string;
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

function summarize(id: string, d: any, learnedAt: number): SongDetail {
  const source = typeof d.source === 'string' ? d.source : '';
  const lyrics: LyricLine[] = Array.isArray(d.lyrics) ? d.lyrics.filter((l: any) => typeof l?.start === 'number' && typeof l?.text === 'string') : [];
  return {
    id,
    title: String(d.title ?? id),
    artist: String(d.artist ?? ''),
    sourceTitle: String(d.sourceTitle ?? ''),
    voice: typeof d.voice === 'string' ? d.voice : undefined,
    vocalRoute: d.vocalRoute,
    preciseSeparation: d.preciseSeparation,
    who: String(d.who ?? ''),
    durationSec: Number(d.durationSec) || 0,
    bvid: bvidOf(id, source),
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
  voice: s.voice, vocalRoute: s.vocalRoute, preciseSeparation: s.preciseSeparation,
  id: s.id, title: s.title, artist: s.artist, who: s.who, durationSec: s.durationSec,
  alias: s.alias, sourceTitle: s.sourceTitle, bvid: s.bvid, hasLyrics: s.hasLyrics, keyShift: s.keyShift, learnedAt: s.learnedAt,
});

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 20);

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
  song: SongDetail;
}

export class Library {
  private byId = new Map<string, Entry>();
  private byDir = new Map<string, Entry>();
  constructor(private dirs: string[]) {}

  setDirs(dirs: string[]): void {
    this.dirs = dirs;
    this.byId.clear();
    this.byDir.clear();
  }

  private async read(dir: string): Promise<Entry | null> {
    try {
      const file = join(dir, 'song.json');
      const st = await lstat(file);
      if (!st.isFile()) return null;
      const audio = await audioIn(dir);
      if (!audio) return null;
      const stamp = [st.ino, st.mtimeMs, st.size, audio].join(':');
      const cached = this.byDir.get(dir);
      if (cached?.stamp === stamp) return cached;
      const data = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
      const ref = parseVideoRef(String(data.source ?? ''));
      const name = basename(dir);
      const id = ref ? `${ref.bvid}-p${ref.page ?? 1}`
        : validId(name) ? name : 'local-' + hash(String(st.ino || dir));
      const song = summarize(id, data, st.mtimeMs);
      song.alias = [name, basename(audio).slice(0, -4)].filter((s) => s !== id && s.toLowerCase() !== 'mix').join(' ');
      return { dir, audio, stamp, song };
    } catch {
      return null;
    }
  }

  async list(): Promise<SongSummary[]> {
    const dirs = this.dirs;
    const byId = new Map<string, Entry>();
    const byDir = new Map<string, Entry>();
    for (const root of new Set(dirs)) {
      const children = await readdir(root, { withFileTypes: true }).catch(() => []);
      const entries = await Promise.all(children
        .filter((f) => f.isDirectory() && !f.name.startsWith('.'))
        .map((f) => this.read(join(root, f.name))));
      // 同源副本不覆盖原目录；根目录按配置顺序优先。
      const rank = (e: Entry) => Number(basename(e.dir) !== e.song.id);
      for (const e of entries.filter((v): v is Entry => !!v).sort((a, b) => rank(a) - rank(b) || a.dir.localeCompare(b.dir))) {
        if (byDir.has(e.dir)) continue;
        byDir.set(e.dir, e);
        const id = byId.has(e.song.id) ? 'copy-' + hash(e.dir) : e.song.id;
        byId.set(id, e);
      }
    }
    if (dirs === this.dirs) {
      this.byId = byId;
      this.byDir = byDir;
    }
    return Array.from(byId, ([id, e]) => ({ ...brief(e.song), id })).sort((a, b) => b.learnedAt - a.learnedAt);
  }

  private async locate(id: string): Promise<Entry | null> {
    if (!validId(id)) return null;
    const hit = this.byId.get(id);
    if (hit && (await lstat(hit.dir).catch(() => null))?.isDirectory() && await this.read(hit.dir) === hit) return hit;
    await this.list();
    return this.byId.get(id) ?? null;
  }

  async detail(id: string): Promise<SongDetail | null> {
    const e = await this.locate(id);
    return e ? { ...e.song, id } : null;
  }

  async dirOf(id: string): Promise<string | null> {
    return (await this.locate(id))?.dir ?? null;
  }

  async audioPath(id: string): Promise<string | null> {
    return (await this.locate(id))?.audio ?? null;
  }
}
