/** 前台输入只接受 BV 号和详情页。存量工程的自由格式来源仍由 parseVideoRef 读取。 */
export interface VideoSource { bvid: string; page?: number }

export function videoSource(text: string): VideoSource | null {
  const input = text.trim();
  if (/^BV[0-9A-Za-z]{10}$/.test(input)) return { bvid: input };
  if (!/^https?:\/\/(?:www\.|m\.)?bilibili\.com\/video\/BV[0-9A-Za-z]{10}\/?(?:[?#]|$)/i.test(input) ||
      /[\s\\]/.test(input)) return null;
  const url = new URL(input);
  const bvid = /^\/video\/(BV[0-9A-Za-z]{10})\/?$/.exec(url.pathname)?.[1];
  if (!bvid) return null;
  const pages = url.searchParams.getAll('p');
  if (!pages.length) return { bvid };
  if (pages.length !== 1 || !/^[1-9]\d*$/.test(pages[0]) || !Number.isSafeInteger(Number(pages[0]))) return null;
  return { bvid, page: Number(pages[0]) };
}

export function looksLikeSource(text: string): boolean {
  return /(?:\b[a-z][a-z0-9+.-]*:\/\/|^(?:javascript|data|file):|^\/\/|(?:^|\s)(?:[a-z0-9.-]+\.)?(?:bilibili\.com|b23\.tv)\/|^BV[0-9A-Za-z]{5})/i.test(text.trim());
}

export function videoUrl({ bvid, page }: VideoSource) {
  return 'https://www.bilibili.com/video/' + bvid + '/' + (page ? '?p=' + page : '');
}

export function searchUrl(query: string) {
  return 'https://search.bilibili.com/video?keyword=' + encodeURIComponent(query);
}

export const invalidSource = '请粘贴完整的 B 站视频详情页网址或 BV 号。多 P 链接请保留正确的 p 参数。';
