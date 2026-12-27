/** 只整理学成的歌曲。下载、断点续学和失败任务仍用原 BV 目录。 */
import { lstatSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseVideoRef } from './bili';
import { songPage, storedSongId } from './library';
import { coverQuery, fold } from './search';

const guideName = '歌曲与分轨说明.txt';
const guide = [
  '直接播放或分享这首翻唱，请用本文件夹里的 MP3。可以给它和文件夹改名。',
  '如果放了多个 MP3，请将翻唱成品命名为 mix.mp3，方便插件识别。',
  '',
  'song.json    歌名、来源、歌词、节拍等歌曲资料',
  'recipe.json  学歌时的声音模型和处理参数',
  'edit         修音和重新演唱要用的分轨。保留内部文件名，插件才能继续识别。',
  '',
  'edit 里的音频（不同配方保留的分轨会有差异）',
  'orig.mp3     源视频原曲，含原唱和伴奏',
  'inst.mp3     伴奏',
  'vocals.mp3   原唱人声，含主唱与和声',
  'lead.mp3     分离出的主唱',
  'back.mp3     分离出的和声',
  'dry.flac     去混响后的干声，用于重新演唱',
  'phrase.wav   最近一次修音试听的片段',
  'accomp 开头的 MP3 是试听时按调号生成的伴奏。',
  '',
  'edit.json 保存调号和修音操作。raw.npy 和 plan.npy 分别保存原始和修正后的音高。',
  'spec 开头的图片是修音页的频谱缓存。',
  '',
].join('\r\n');

interface SongFiles {
  id: string;
  folder: string;
  audio: string;
  title: string;
  sourceTitle: string;
  artist: string;
  who: string;
  page: number;
  voice: string;
}

interface Change {
  id: string;
  folder: string;
  audio: string;
  newFolder: string;
  newAudio: string;
  addGuide: boolean;
}

export interface LibraryPlan {
  root: string;
  changes: Change[];
}

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const idPattern = /^BV[0-9A-Za-z]{10}-p[1-9]\d*(?:-v[0-9a-f]{20})?$/;

function readSong(dir: string, counts?: Map<string, number>): SongFiles | null {
  const file = join(dir, 'song.json');
  if (!stat(dir)?.isDirectory() || !stat(file)?.isFile()) return null;
  let metadata: Record<string, unknown>;
  try {
    metadata = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
  if (typeof metadata?.source !== 'string') return null;
  const source = parseVideoRef(metadata.source);
  if (!source) return null;
  const page = songPage(basename(dir), source.bvid, source.page);
  // 只有目录名记住了分 P 时，改名会丢失它。
  if (source.page === undefined && page !== 1) return null;
  const id = storedSongId(source.bvid, page, metadata);
  if (!idPattern.test(id)) return null;
  if (counts) counts.set(id, (counts.get(id) ?? 0) + 1);
  // 多个 MP3 时，改掉 mix.mp3 会让插件无法确定成品。
  const audio = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.startsWith('.') && /\.mp3$/i.test(e.name));
  const folder = basename(dir);
  if (audio.length !== 1 || !validName(folder) || !validName(audio[0].name)) return null;
  const field = (key: string) => typeof metadata[key] === 'string' ? metadata[key].trim() : '';
  return {
    id, page, folder, audio: audio[0].name, title: field('title'), voice: field('voice'),
    sourceTitle: field('sourceTitle'), artist: field('artist'), who: field('who'),
  };
}

const reserved = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;

function safeName(value: string, limit: number): string {
  const cleaned = value.normalize('NFC').replace(/[<>:"/\\|?*\p{Cc}]/gu, ' ').replace(/\s+/g, ' ').trim();
  const name = cleaned.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '').replace(/^[. ]+|[. ]+$/g, '');
  return reserved.test(name) ? '_' + name : name;
}

function label(song: SongFiles, sourceTitle: string): string {
  // 一些源视频使用 “coverd by … (本人 MV)” 或 “【中文字幕】”，不能把字幕标签当歌手。
  const cleaned = sourceTitle.normalize('NFKC').replace(/\s*\([^()]*\)\s*$/, '').replace(/\bcover(?:ed|d)\s+by\b/i, 'cover by');
  const ref = coverQuery(cleaned);
  const localTitle = song.title.replace(/\s*[-–—/]?\s*\bcover(?:ed|d)?\s+by\b.*$/i, '');
  const title = safeName(localTitle && !/^BV[a-zA-Z0-9]{10}$/.test(localTitle) ? localTitle : ref?.title || sourceTitle, 42);
  const segments = cleaned.split(/(?:[》」]\s*|\s+)[–—-]\s*/);
  let source = ref?.singer ?? '';
  if (!/cover\s+by|翻唱\s*[:：]/i.test(cleaned)) {
    if (/字幕|音质|无损|hi-?res|官方|高清/i.test(source)) source = '';
    // “歌手 - 歌名” 和 “《歌名》- 歌手 - …”，要先与本地歌名相符。
    const key = fold(title);
    if (key && segments.length > 1) {
      if (fold(segments[1]) === key) source = segments[0];
      else if (fold(segments[0]).endsWith(key)) source = segments[1];
    }
  }
  const singer = safeName(source || song.who || song.artist, 18);
  const parts = [title || '翻唱'];
  if (singer && !fold(title).includes(fold(singer))) parts.push(singer);
  if (song.page !== 1) parts.push('P' + song.page);
  const voice = safeName(song.voice, 24);
  if (voice) parts.push(voice);
  return parts.join(' - ');
}

function propose(root: string, song: SongFiles, names: Set<string>, title = song.sourceTitle): Change | null {
  let newFolder = song.folder;
  if (song.folder === song.id) {
    const name = label(song, title);
    newFolder = name;
    for (let n = 2; names.has(newFolder.toLowerCase()); n++) newFolder = name + ' (' + n + ')';
    names.add(newFolder.toLowerCase());
  }
  const newAudio = /^mix\.mp3$/i.test(song.audio) ? safeName(newFolder, 68) + ' - 翻唱成品.mp3' : song.audio;
  const addGuide = !stat(join(root, song.folder, guideName));
  if (!addGuide && newFolder === song.folder && newAudio === song.audio) return null;
  return { id: song.id, folder: song.folder, audio: song.audio, newFolder, newAudio, addGuide };
}

/** 预览旧歌整理。排除同源副本，避免改变原歌曲与副本的优先级。 */
export function planLibrary(root: string, sourceTitles: Record<string, string> = {}): LibraryPlan {
  const children = readdirSync(root, { withFileTypes: true });
  const names = new Set(children.map((entry) => entry.name.toLowerCase()));
  const songs: SongFiles[] = [];
  const counts = new Map<string, number>();
  for (const entry of children) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const song = readSong(join(root, entry.name), counts);
    if (song) songs.push(song);
  }
  const changes: Change[] = [];
  for (const song of songs) {
    if (counts.get(song.id) !== 1) continue;
    const change = propose(root, song, names, sourceTitles[song.id]);
    if (change) changes.push(change);
  }
  return { root: resolve(root), changes };
}

function validName(name: string): boolean {
  return typeof name === 'string' && name.length > 0 && !name.startsWith('.') &&
    !/[<>:"/\\|?*\p{Cc}]|[. ]$/u.test(name) && !reserved.test(name);
}

/** 同步执行短暂的本地改名。清单支持重复运行和中途重试，批次出错则逆序撤销本次已完成操作。 */
function run(root: string, plan: LibraryPlan, undo: boolean): void {
  if (plan.root !== resolve(root)) throw new Error('清单与歌库路径不符');
  const rollback: Array<() => void> = [];
  function move(from: string, to: string) {
    if (from === to) return;
    if (stat(to)) throw new Error('目标已存在，无法改名为 ' + to);
    renameSync(from, to);
    rollback.push(() => renameSync(to, from));
  }
  try {
    for (const c of plan.changes) {
      if (![c.folder, c.newFolder, c.audio, c.newAudio].every(validName)) throw new Error('清单中有无效路径');
      if (!idPattern.test(c.id) || (c.folder !== c.newFolder && c.folder !== c.id) ||
          (c.audio !== c.newAudio && (!/^mix\.mp3$/i.test(c.audio) || !c.newAudio.endsWith(' - 翻唱成品.mp3')))) {
        throw new Error('歌曲整理清单内容无效');
      }
      const from = join(root, undo ? c.newFolder : c.folder);
      const to = join(root, undo ? c.folder : c.newFolder);
      const dir = stat(from) ? from : to;
      const current = readSong(dir);
      if (current?.id !== c.id || ![c.audio, c.newAudio].includes(current.audio)) {
        throw new Error('歌曲位置或音频已变化，请重新预览 ' + c.folder);
      }
      move(join(dir, current.audio), join(dir, undo ? c.audio : c.newAudio));
      const file = join(dir, guideName);
      if (c.addGuide && !undo && !stat(file)) {
        writeFileSync(file, guide, { flag: 'wx' });
        rollback.push(() => unlinkSync(file));
      }
      if (c.addGuide && undo && stat(file)?.isFile() && readFileSync(file, 'utf8') === guide) {
        unlinkSync(file);
        rollback.push(() => writeFileSync(file, guide, { flag: 'wx' }));
      }
      move(dir, to);
    }
  } catch (err) {
    for (const revert of rollback.reverse()) revert();
    throw err;
  }
}

export function applyLibrary(root: string, plan: LibraryPlan): void {
  run(root, plan, false);
}

export function undoLibrary(root: string, plan: LibraryPlan): void {
  run(root, plan, true);
}

/** 仅检查刚学完的一首，避免在每次学习结束时遍历全部元数据。 */
export function organizeNewSong(root: string, id: string): void {
  if (!idPattern.test(id)) return;
  const song = readSong(join(root, id));
  if (song?.id !== id) return;
  const change = propose(root, song, new Set(readdirSync(root).map((name) => name.toLowerCase())));
  if (change) applyLibrary(root, { root: resolve(root), changes: [change] });
}
