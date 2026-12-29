import type { SongSummary } from './library';
import { matchesSong } from './search';
import { groupSongs, sourceKey, type SongGroup } from './songGroups';

export const sorts = {
  recent: '最近学会', oldest: '最早学会', title: '按歌名', favorites: '喜欢优先', custom: '自定义顺序', likedAt: '最近收藏',
};
export type Sort = keyof typeof sorts;

export interface Collection {
  id: string;
  name: string;
  sort: Sort;
  monthly: boolean;
  // 同时保存成员和手动顺序，切换排序只改 sort。
  order: string[];
}
export interface Collections {
  schema: 1;
  revision: number;
  active: string;
  folders: Collection[];
  sources: Record<string, string>;
  titles: Record<string, string>;
  versions: Record<string, string>;
  likes: Record<string, number>;
}

export function emptyCollections(): Collections {
  return {
    schema: 1, revision: 0, active: 'all', sources: {}, titles: {}, versions: {}, likes: {},
    folders: [
      { id: 'all', name: '全部歌曲', sort: 'recent', monthly: false, order: [] },
      { id: 'liked', name: '我喜欢', sort: 'likedAt', monthly: false, order: [] },
    ],
  };
}

export function folderOf(data: Collections, id = data.active): Collection {
  const folder = data.folders.find(f => f.id === id);
  if (!folder) throw new Error('文件夹已变更，请重新选择');
  return folder;
}

export function cleanName(text: string) {
  const name = text.trim();
  if (!name) throw new Error('请输入名称');
  if (name.length > 160 || /[\u0000-\u001f\u007f]/u.test(name)) throw new Error('请用 160 个字符以内的单行名称');
  return name;
}

export const folderKey = (name: string) => name.normalize('NFKC').toLowerCase().trim();
export function nameFolder(data: Collections, value: string, id?: string) {
  const name = cleanName(value);
  if (data.folders.some(f => f.id !== id && folderKey(f.name) === folderKey(name)))
    throw new Error('这个文件夹名称已经用过了，请换个名字');
  if (id) {
    if (!id.startsWith('folder-')) throw new Error('不能改系统分类的名字');
    folderOf(data, id).name = name;
  } else {
    data.folders.push({ id: 'folder-' + crypto.randomUUID(), name, sort: 'recent', monthly: false, order: [] });
  }
}

export function removeFolder(data: Collections, id: string) {
  if (!id.startsWith('folder-')) throw new Error('不能删除系统分类');
  data.folders = data.folders.filter(f => f.id !== id);
  if (data.active === id) data.active = 'all';
}

export function toggleLike(data: Collections, id: string, now = Date.now()) {
  const liked = folderOf(data, 'liked');
  if (data.likes[id]) {
    delete data.likes[id];
    liked.order = liked.order.filter(x => x !== id);
  } else {
    data.likes[id] = now;
    liked.order.push(id);
  }
}

export function assignSongs(data: Collections, folders: string[], ids: string[], remove = false) {
  const selected = new Set(ids);
  for (const fid of folders) {
    if (!fid.startsWith('folder-')) throw new Error('请选择自建文件夹');
    const folder = folderOf(data, fid);
    folder.order = remove ? folder.order.filter(id => !selected.has(id)) : [...new Set([...folder.order, ...ids])];
  }
}

export function moveSong(folder: Collection, from: string, to: string) {
  if (folder.sort !== 'custom' || folder.monthly || from === to) return;
  const start = folder.order.indexOf(from), end = folder.order.indexOf(to);
  if (start < 0 || end < 0) return;
  folder.order.splice(start, 1);
  folder.order.splice(end, 0, from);
}

export interface AlbumGroup extends SongGroup { original: string; learnedAt: number }
const timestamp = (t: number) => t > 0 && Number.isFinite(new Date(t).getTime()) ? t : 0;

/** 旧库初次展示沿用原有的同曲识别。存档按来源认歌，歌名只用于展示和搜索。 */
export function catalog(songs: SongSummary[], saved: Collections) {
  const sources = { ...saved.sources };
  const albums = new Map<string, AlbumGroup>();
  for (const group of groupSongs(songs)) {
    const known = new Set(group.sources.map(src => sources[src.key]).filter(Boolean));
    // 同一原名已经有多条独立记录时，新来源也不擅自并到其中一条。
    const firstNew = group.sources.find(src => !sources[src.key]);
    const fallback = known.size === 1 ? [...known][0] : 'g:' + firstNew?.key;
    for (const src of group.sources) {
      const key = sources[src.key] ??= fallback;
      let album = albums.get(key);
      if (!album) {
        album = { key, title: saved.titles[key] || group.title, original: group.title, sources: [], versions: [], learnedAt: 0 };
        albums.set(key, album);
      }
      album.sources.push(src);
      for (const song of src.versions) {
        album.versions.push(song);
        album.learnedAt = Math.max(album.learnedAt, timestamp(song.learnedAt));
      }
    }
  }
  const all = folderOf(saved, 'all');
  const seen = new Set(all.order);
  // 暂时离线的音源保留原来的位置。两次启动之间新学的歌按加入先后追加。
  const fresh = [...albums.values()].filter(a => !seen.has(a.key));
  if (seen.size) fresh.sort((a, b) => a.learnedAt - b.learnedAt);
  const order = all.order.concat(fresh.map(a => a.key));
  const data = { ...saved, sources, folders: saved.folders.map(f => f === all ? { ...f, order } : f) };
  return { groups: [...albums.values()], data };
}

/** 只在显示层使用。学歌、另存、歌词及修音请求一直用原始目录中的字段。 */
export function namedSong<T extends SongSummary>(song: T, data: Collections) {
  const title = data.titles[data.sources[sourceKey(song)]];
  const version = data.versions['v:' + song.id];
  return {
    ...song, title: title || song.title,
    voice: version ? [version, song.voice || song.voiceId].filter(Boolean).join(' · ') : song.voice,
  };
}

export function matchesVersion(song: SongSummary, data: Collections, query: string) {
  const display = namedSong(song, data);
  return matchesSong({ ...display, alias: [song.alias, song.title, song.voice].filter(Boolean).join(' ') }, query);
}

const collator = new Intl.Collator('zh-Hans-CN', { sensitivity: 'base', numeric: true });

export function visibleAlbums(groups: AlbumGroup[], data: Collections, query = '') {
  const folder = folderOf(data);
  const byId = new Map(groups.map(g => [g.key, g]));
  const shown = folder.order.map(id => byId.get(id)).filter((a): a is AlbumGroup => !!a &&
    (!query || a.versions.some(song => matchesVersion(song, data, query))));
  const timeOf = (g: AlbumGroup) => folder.sort === 'likedAt' ? data.likes[g.key] : g.learnedAt;
  const monthOf = (g: AlbumGroup) => {
    const t = timeOf(g);
    const date = new Date(t);
    return t ? date.getFullYear() * 12 + date.getMonth() : 0;
  };
  const chronological = (a: number, b: number) => !a || !b ? Number(!a) - Number(!b)
    : folder.sort === 'oldest' ? a - b : b - a;
  shown.sort((a, b) => {
    if (folder.monthly) {
      const month = chronological(monthOf(a), monthOf(b));
      if (month) return month;
    }
    switch (folder.sort) {
      case 'custom': return 0;
      case 'title': return collator.compare(a.title, b.title);
      case 'favorites': return Number(!!data.likes[b.key]) - Number(!!data.likes[a.key]) || b.learnedAt - a.learnedAt;
      default: return chronological(timeOf(a), timeOf(b));
    }
  });
  const sections = new Map<string, AlbumGroup[]>();
  for (const album of shown) {
    const month = monthOf(album);
    const label = !folder.monthly ? '' : month ? Math.floor(month / 12) + ' 年 ' + (month % 12 + 1) + ' 月' : '时间未知';
    if (!sections.has(label)) sections.set(label, []);
    sections.get(label)!.push(album);
  }
  return { shown, sections };
}
