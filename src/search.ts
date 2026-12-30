import type { SongSummary } from './library';

// 只折叠检索用的文本，保留视频标题和本地文件名的原始写法。
const variants: Record<string, string> = {
  譜: '谱', 傷: '伤', 償: '偿', 連: '连', 聯: '联', 熱: '热', 異: '异', 結: '结',
  値: '值', 夢: '梦', 聲: '声', 樂: '乐', 楽: '乐', 愛: '爱', 會: '会',
};
const traditional = new Map(Object.entries(variants).reverse().map(([t, s]) => [s, t]));
export function alternateSpelling(text: string) {
  const simplified = Array.from(text, c => variants[c] ?? c).join('');
  return simplified !== text ? simplified : Array.from(text, c => traditional.get(c) ?? c).join('');
}

export function fold(text: string): string {
  return Array.from(text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]/gu, ''), (c) => variants[c] ?? c).join('').replace(/连盟/g, '联盟');
}

/** 从「【歌手】歌名(作曲者)-cover by 歌手」提取两个强约束，普通关键词仍交给 B 站。 */
export function coverQuery(text: string) {
  const value = text.normalize('NFKC').trim();
  const by = /(?:[-–—/ ]*cover(?:ed|d)?\s+by\s*|[-–—/ ]*翻唱\s*[:：]\s*)([^|【】\n]{1,40})$/i.exec(value);
  const tag = /^(?:【([^】]+)】|\[([^\]]+)\])/.exec(value);
  const singer = (by?.[1] ?? tag?.[1] ?? tag?.[2] ?? '').trim();
  const title = value.slice(tag?.[0].length ?? 0, by?.index).replace(/\s*\([^()]*\)\s*$/, '').trim();
  if (!fold(title) || !fold(singer) || /^(翻唱|官方|原创|原唱|中字|MV|PV|高清|高音质|cover)$/i.test(singer)) return null;
  return { singer, title };
}

export function matchesSong(s: SongSummary, query: string): boolean {
  if (!query.trim()) return false;
  const fields = [s.title, s.artist, s.who, s.id, s.voice, s.voiceId, s.alias, s.sourceTitle].filter(Boolean).join(' ');
  const all = fold(fields);
  const cover = coverQuery(query);
  const terms = (cover ? [cover.singer, cover.title] : query.split(/\s+/)).map(fold).filter(Boolean);
  return terms.length ? terms.every((term) => all.includes(term)) : fields.includes(query);
}
