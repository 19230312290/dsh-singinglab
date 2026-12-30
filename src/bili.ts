/**
 * B 站：搜视频、看分 P、取音频地址。不登录（游客 buvid3 + WBI 签名），学歌只要能搜、能取音频。
 * 实测（dsh-livestream 2026-10）：请求要一个接一个发，同时发几个会被限流 412。
 *   搜视频     x/web-interface/wbi/search/type?search_type=video
 *   详情       x/web-interface/view（分 P 和 cid）
 *   音频       x/player/wbi/playurl fnval=16 → dash.audio，挑码率最高的
 */

import crypto from 'node:crypto';
import { coverQuery, fold } from './search';
import { invalidSource, looksLikeSource, videoSource } from './videoSource';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TIMEOUT_MS = 10_000;
const SESSION_TTL_MS = 30 * 60_000;
const MIXIN_TABLE = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

export interface VideoHit {
  bvid: string;
  title: string;
  up: string;
  durationSec: number;
  views: number;
  cover: string;
}

export interface VideoPart { cid: number; page: number; title: string; durationSec: number }

export interface VideoInfo {
  bvid: string;
  title: string;
  up: string;
  durationSec: number;
  cover: string;
  parts: VideoPart[];
}

export class BiliError extends Error {}

function providerError(code: number): BiliError {
  if (code === -101 || code === 401) return new BiliError('B 站要求登录。请去 B 站网页查看，或导入本地文件。');
  if ([-352, -412, -403, -509, 403, 412, 429].includes(code)) return new BiliError('B 站暂时限制访问。请稍后重试，或去 B 站网页找。');
  if ([-404, 404, 62002].includes(code)) return new BiliError('找不到这个视频，请检查链接和视频是否公开。');
  return new BiliError('B 站暂时无法提供结果（' + code + '），请稍后重试。');
}

async function readJson(response: Response) {
  if (!response.ok) throw providerError(response.status);
  return response.json().catch(() => { throw new BiliError('B 站返回了无法识别的内容，请去网页查看。'); });
}

interface Session { cookie: string; mixinKey: string }

function clean(value: unknown, max = 120): string {
  const text = String(value ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' })[e] ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const clockSec = (text: unknown) => String(text ?? '').split(':').reduce((sum, n) => sum * 60 + (Number(n) || 0), 0);
const https = (url: unknown) => String(url ?? '').replace(/^(?:http:)?\/\//, 'https://');

export function signWbi(params: Record<string, string | number>, mixinKey: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const all: Record<string, string | number> = { ...params, wts: nowSec };
  const query = Object.keys(all).sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(all[k]).replace(/[!'()*]/g, ''))}`)
    .join('&');
  return `${query}&w_rid=${crypto.createHash('md5').update(query + mixinKey).digest('hex')}`;
}

/** BV 号或视频链接里的 BV 号和分 P */
export function parseVideoRef(text: string): { bvid: string; page?: number } | null {
  const bvid = /BV[0-9A-Za-z]{10}/.exec(text)?.[0];
  if (!bvid) return null;
  const page = Number(/[?&]p=(\d+)/.exec(text)?.[1]) || undefined;
  return { bvid, ...(page ? { page } : {}) };
}

export class Bili {
  private session: Promise<Session> | null = null;
  private sessionAt = 0;
  private tail: Promise<unknown> = Promise.resolve();

  private auth(): Promise<Session> {
    if (!this.session || Date.now() - this.sessionAt > SESSION_TTL_MS) {
      this.sessionAt = Date.now();
      this.session = (async () => {
        const spi = await fetch('https://api.bilibili.com/x/frontend/finger/spi', { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(TIMEOUT_MS) })
          .then(readJson) as { data?: { b_3?: string; b_4?: string } };
        const cookie = `buvid3=${spi.data?.b_3 ?? ''}; buvid4=${encodeURIComponent(spi.data?.b_4 ?? '')}`;
        const nav = await fetch('https://api.bilibili.com/x/web-interface/nav', { headers: { 'User-Agent': UA, Cookie: cookie, Referer: 'https://www.bilibili.com/' }, signal: AbortSignal.timeout(TIMEOUT_MS) })
          .then(readJson) as { code?: number; data?: { wbi_img?: { img_url: string; sub_url: string } } };
        const img = nav.data?.wbi_img;
        if (!img) throw providerError(nav.code ?? -1);
        const key = (url: string) => url.slice(url.lastIndexOf('/') + 1).split('.')[0];
        const raw = key(img.img_url) + key(img.sub_url);
        return { cookie, mixinKey: MIXIN_TABLE.map((i) => raw[i]).join('').slice(0, 32) };
      })();
      this.session.catch(() => { this.session = null; });
    }
    return this.session;
  }

  /** 一个接一个发 */
  private get<T>(url: string | (() => Promise<string>), report = false): Promise<{ code: number; message?: string; data?: T } | null> {
    const run = async () => {
      try {
        const s = await this.auth();
        const target = typeof url === 'string' ? url : await url();
        const res = await fetch(target, { headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/', Cookie: s.cookie }, signal: AbortSignal.timeout(TIMEOUT_MS) });
        const body = (await readJson(res)) as { code: number; message?: string; data?: T };
        if (report && body?.code !== 0) throw providerError(body?.code ?? -1);
        return body;
      } catch (err) {
        if (!report) return null;
        if (err instanceof BiliError) throw err;
        throw new BiliError('连不上 B 站，请检查网络后重试。');
      }
    };
    const turn = this.tail.then(run, run);
    this.tail = turn;
    return turn;
  }

  private signed(base: string, params: Record<string, string | number>) {
    return async () => `${base}?${signWbi(params, (await this.auth()).mixinKey)}`;
  }

  async search(query: string, page = 1): Promise<VideoHit[] | null> {
    const cover = coverQuery(query);
    const simple = cover ? [cover.singer, cover.title].join(' ') : query;
    const hits = new Map<string, VideoHit>();
    const matches = (h: VideoHit) => cover && fold(h.title).includes(fold(cover.title))
      && fold(h.title + ' ' + h.up).includes(fold(cover.singer));
    let received = false;
    for (const keyword of new Set([simple, query])) {
      const result = await this.searchPage(keyword, page);
      if (!result) continue;
      received = true;
      for (const hit of result) hits.set(hit.bvid, hit);
      if (result.some(matches)) break;
    }
    if (!received) return null;
    const target = fold(query);
    const terms = query.split(/\s+/).map(fold).filter(Boolean);
    const score = (h: VideoHit) => {
      const title = fold(h.title);
      if (title === target) return 4;
      if (matches(h)) return 3;
      if (title.includes(target)) return 2;
      return Number(terms.every((t) => title.includes(t) || fold(h.up).includes(t)));
    };
    return [...hits.values()].sort((a, b) => score(b) - score(a)).slice(0, 20);
  }

  private async searchPage(query: string, page: number): Promise<VideoHit[] | null> {
    return this.searchResults(query, page).then(r => r.hits, () => null);
  }

  /** 歌库每次只请求用户指定的一页，原样传入关键词，不按标题二次过滤。 */
  async searchResults(query: string, page: number) {
    const body = await this.get<{ result?: any[] | null; numPages?: number; numResults?: number; pagesize?: number; v_voucher?: string }>(
      this.signed('https://api.bilibili.com/x/web-interface/wbi/search/type', {
        search_type: 'video', keyword: query, page,
      }), true);
    const data = body?.data;
    if (data?.v_voucher) throw providerError(-352);
    const rows = data?.result ?? (data?.numResults === 0 ? [] : null);
    if (!Array.isArray(rows)) throw new BiliError('B 站没有返回可用的列表，请去网页确认。');
    const hits: VideoHit[] = [];
    const seen = new Set<string>();
    for (const v of rows) {
      if (!/^BV[0-9a-zA-Z]{10}$/.test(v?.bvid) || seen.has(v.bvid)) continue;
      seen.add(v.bvid);
      hits.push({
        bvid: v.bvid, title: clean(v.title, 90), up: clean(v.author, 30),
        durationSec: clockSec(v.duration), views: Number(v.play) || 0, cover: https(v.pic),
      });
    }
    if (!hits.length && (rows.length || (page === 1 && Number(data?.numResults) > 0))) {
      throw new BiliError('B 站没有返回可用的视频，请去网页确认。');
    }
    const hasMore = rows.length > 0 && (data?.numPages != null ? page < data.numPages : rows.length >= (data?.pagesize || 20));
    return { hits, hasMore, received: rows.length };
  }

  async info(bvid: string, report = false): Promise<VideoInfo | null> {
    const body = await this.get<any>(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, report);
    const d = body?.code === 0 ? body.data : null;
    if (report && d?.v_voucher) throw providerError(-352);
    if (d?.bvid !== bvid || !Array.isArray(d?.pages)) return null;
    return {
      bvid: d.bvid,
      title: clean(d.title, 100),
      up: clean(d.owner?.name, 30),
      durationSec: Number(d.duration) || 0,
      cover: https(d.pic),
      parts: d.pages.filter((p: any) => Number.isSafeInteger(p?.page) && p.page > 0 && Number.isSafeInteger(p.cid) && p.cid > 0)
        .map((p: any) => ({ cid: Number(p.cid), page: Number(p.page), title: clean(p.part, 60), durationSec: Number(p.duration) || 0 })),
    };
  }

  /** 码率最高的那条音频和读它要带的请求头 */
  async audio(bvid: string, cid: number): Promise<{ url: string; headers: Record<string, string> } | null> {
    const body = await this.get<{ dash?: { audio?: Array<{ bandwidth?: number; baseUrl?: string; base_url?: string }> } }>(
      this.signed('https://api.bilibili.com/x/player/wbi/playurl', { bvid, cid, fnval: 16, fourk: 0 }));
    const audio = (body?.code === 0 ? body.data?.dash?.audio ?? [] : []).filter((a) => a.baseUrl || a.base_url);
    audio.sort((a, b) => (b.bandwidth ?? 0) - (a.bandwidth ?? 0));
    const url = audio[0]?.baseUrl ?? audio[0]?.base_url;
    return url ? { url, headers: { Referer: 'https://www.bilibili.com/', 'User-Agent': UA } } : null;
  }
}

/** 视频标题 → 像歌名的样子：去掉【】里的、去掉「MV」「官方」「高音质」这类词。搜的词出现在标题里就直接用搜的词 */
export function guessTitle(videoTitle: string, query = ''): string {
  const cover = coverQuery(videoTitle);
  if (cover && /cover\s+by|翻唱\s*[:：]/i.test(videoTitle)) return cover.title.slice(0, 40);
  const q = query.trim();
  if (q && q.length <= 20 && videoTitle.toLowerCase().includes(q.toLowerCase())) return q;
  const t = videoTitle
    .replace(/【[^】]*】|\[[^\]]*\]|（[^）]*）|\([^)]*\)/g, ' ')
    .replace(/\b(MV|PV|Official|Lyrics?|Video|Audio|HD|4K|Hi-?Res)\b/gi, ' ')
    .replace(/官方|高音质|无损|完整版|动态歌词|歌词版|中文字幕|中字|修复版|重制版|\d{3,4}[Pp]|\d+FPS|音质/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const quoted = /《([^》]{1,40})》/.exec(videoTitle)?.[1] ?? /「([^」]{1,40})」/.exec(videoTitle)?.[1];
  return (quoted ?? t ?? videoTitle).slice(0, 40) || videoTitle.slice(0, 40);
}

/** 搜索与预览都只读取元数据。只有用户在确认页提交时才使用学歌接口。 */
export async function lookupBili(bili: Bili, input: string, page = 1) {
  const query = input.trim();
  if (!query || query.length > 8192) throw new BiliError('请输入关键词或完整视频链接。');
  const ref = videoSource(query);
  if (!ref) {
    if (looksLikeSource(query)) throw new BiliError(invalidSource);
    if (query.length > 160) throw new BiliError('关键词太长，请缩短后再试。');
    if (!Number.isSafeInteger(page) || page < 1) throw new BiliError('页码无效，请重新搜索。');
    const result = await bili.searchResults(query, page);
    return { ...result, hits: result.hits.map(h => ({ ...h, page: 1, guess: guessTitle(h.title, query) })) };
  }
  const info = await bili.info(ref.bvid, true);
  if (!info) throw new BiliError('读不到视频详情，请检查链接和视频是否公开。');
  const parts = info.parts.map(({ page, title, durationSec }) => ({ page, title, durationSec }));
  const part = parts.find(p => p.page === (ref.page ?? 1));
  if (!part) throw new BiliError('这个视频没有指定的分 P，请检查链接里的 p 参数。');
  return { received: 1, hasMore: false, hits: [{
    bvid: info.bvid, title: info.title, up: info.up, cover: info.cover, views: 0,
    page: part.page, durationSec: part.durationSec, parts,
    guess: guessTitle(parts.length > 1 && part.title || info.title),
  }] };
}
