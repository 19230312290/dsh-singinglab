import type { SongSummary } from './library';
import { fold } from './search';

export interface SongSource {
  key: string;
  label: string;
  versions: SongSummary[];
}
export interface SongGroup {
  key: string;
  title: string;
  sources: SongSource[];
  versions: SongSummary[];
}

export function songPage(song: Pick<SongSummary, 'id' | 'page'>) {
  return song.page || Number(/-p(\d+)(?:-v[\da-f]+)?$/.exec(song.id)?.[1]) || 1;
}
export function sourceKey(song: Pick<SongSummary, 'id' | 'bvid' | 'page' | 'localOrigin'>) {
  return song.bvid ? song.bvid + '-p' + songPage(song) : 'local:' + (song.localOrigin || song.id);
}

const credit = /(?:\s*[-–—/|]?\s*)(?:\bcover(?:ed|d)?\s+by\b|翻唱\s*[:：])\s*([^|【】\n]{1,64})$/i;
function splitTitle(value: string) {
  const raw = value.trim();
  const by = credit.exec(raw);
  const name = raw.slice(0, by?.index).trim();
  const tag = /^(?:【([^】]+)】|\[([^\]]+)\])\s*(.+)$/.exec(name);
  const text = tag?.[3] || name;
  const quoted = /^(?:(?:日文|中文|英文)?(?:翻唱|清唱)\s*)?[《『「]([^》』」]+)[》』」]$/.exec(text);
  const singer = (by?.[1] || tag?.[1] || tag?.[2] || '').trim();
  return {
    title: (quoted?.[1] || text || raw).trim(),
    singer: /字幕|官方|高音质|高清|无损|^(?:mv|pv|cover|翻唱|原创|原唱)$/i.test(singer) ? '' : singer,
  };
}

// 只整理展示名。保留 Remix、Live、数字和有独立含义的符号，绝不用歌名判断是否覆盖。
function titleKey(title: string) {
  const normalized = title.normalize('NFKC').trim().toLowerCase();
  return normalized.replace(/[\p{L}\p{N}\s]+/gu, part => fold(part)) || normalized;
}
export function sourceLabel(song: SongSummary) {
  return splitTitle(song.title).singer || splitTitle(song.sourceTitle || '').singer ||
    song.who || song.artist || (song.bvid ? 'B 站视频' : '本地音源');
}

export function groupSongs(songs: SongSummary[]): SongGroup[] {
  const bySource = new Map<string, SongSource>();
  for (const song of songs) {
    const key = sourceKey(song);
    let src = bySource.get(key);
    if (!src) {
      src = { key, label: sourceLabel(song), versions: [] };
      bySource.set(key, src);
    }
    src.versions.push(song);
  }
  const titles = Array.from(bySource.values(), src => {
    const base = src.versions.find(s => s.id === src.key) ?? src.versions[src.versions.length - 1];
    src.label = sourceLabel(base);
    return { src, title: splitTitle(base.title).title || base.id };
  });
  const names = new Set(titles.map(x => titleKey(x.title)));
  const groups = new Map<string, SongGroup>();
  for (const { src, title } of titles) {
    // “歌名 / 歌手”本身也可能是完整歌名。仅有独立同名曲目佐证时合并。
    const short = /^(.+?)\s+[/／]\s+([^/／]+)$/.exec(title);
    const credited = short && names.has(titleKey(short[1]));
    const name = credited ? short[1].trim() : title;
    if (credited && !splitTitle(src.versions[0].title).singer) src.label = short[2].trim();
    const key = titleKey(name);
    let group = groups.get(key);
    if (!group) {
      group = { key, title: name, sources: [], versions: [] };
      groups.set(key, group);
    }
    group.sources.push(src);
    group.versions.push(...src.versions);
  }
  return [...groups.values()];
}
