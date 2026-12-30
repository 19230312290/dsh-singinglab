import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lookupBili, Bili } from '../src/bili';
import { Learner, type Job } from '../src/learner';
import { alternateSpelling } from '../src/search';
import { looksLikeSource, searchUrl, videoSource, videoUrl } from '../src/videoSource';

const bvid = 'BV1etaSzFEA7';
const address = 'https://www.bilibili.com/video/' + bvid + '/';
const link = address + '?tracking=' + 'a'.repeat(128) + '&p=2&vd_source=ignored#reply';
const rows = [{ bvid, title: '其他结果', author: '示例', duration: '2:03' }, { bvid: 'BV1sK411o7CF', title: '第二项' }];
const parts = [1, 2, 3].map(page => ({ cid: 700 + page, page, part: '分集' + page, duration: 3 + page }));
const detail = { bvid, title: '三首歌', owner: { name: '发布者' }, pages: parts };

function mock(body: unknown, status = 200) {
  const request = vi.fn(async () => Response.json(body, { status }));
  vi.stubGlobal('fetch', request);
  const bili = new Bili();
  vi.spyOn(bili as any, 'auth').mockResolvedValue({ cookie: '', mixinKey: '' });
  return { bili, request };
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('B 站视频来源', () => {
  it('accepts a bare BV or a real detail path and strips all tracking fields, even before p', () => {
    expect(videoSource(bvid)).toEqual({ bvid });
    expect(videoSource(link)).toEqual({ bvid, page: 2 });
    expect(videoUrl(videoSource(link)!)).toBe(address + '?p=2');
    expect(videoSource(link.replace('www.', 'm.'))).toEqual({ bvid, page: 2 });
    expect(new URL(searchUrl('花譜 & 花')).searchParams.get('keyword')).toBe('花譜 & 花');
    expect(alternateSpelling('花谱清唱')).toBe('花譜清唱');
    expect(alternateSpelling('花譜')).toBe('花谱');
  });

  it('does not send invalid links to keyword search or follow redirects', async () => {
    const { bili, request } = mock({});
    for (const input of [address + '?p=0', address + '?p=1&p=2', address + '?p=-1', address + '?p=1.3',
      address.replace('www.', 'evil.'), address.replace('www.', 'x@www.'), address.replace('.com/', '.com.bad/'),
      'file:///video/' + bvid, 'https://b23.tv/short', 'https://search.bilibili.com/video?keyword=' + bvid,
      address + 'extra', bvid + '1', 'https://www.bilibili.com/bangumi/play/123']) {
      expect(looksLikeSource(input)).toBe(true);
      expect(videoSource(input)).toBeNull();
      await expect(lookupBili(bili, input)).rejects.toThrow('完整');
    }
    expect(request).not.toHaveBeenCalled();
  });

  it('passes all requested keywords and pages verbatim, preserving nonmatching titles and over 20 distinct hits', async () => {
    const result = [...rows, ...Array.from({ length: 25 }, (_, i) => ({ bvid: 'BV' + String(i).padStart(10, '0') })), rows[0]];
    const { bili, request } = mock({ code: 0, data: { result, numPages: 3 } });
    for (const q of ['花谱清唱', '清唱了花谱的花', '花譜']) {
      const data = await lookupBili(bili, q, 2);
      const sent = new URL(String((request.mock.calls.at(-1) as any)[0])).searchParams;
      expect(sent.get('keyword')).toBe(q);
      expect(sent.get('page')).toBe('2');
      expect(data).toMatchObject({ received: 28, hasMore: true });
      expect(data.hits).toHaveLength(27);
      expect(data.hits[0]).toMatchObject({ title: rows[0].title, durationSec: 123 });
    }
    expect((await lookupBili(bili, '花', 3)).hasMore).toBe(false);
    expect(request).toHaveBeenCalledTimes(4);
  });

  it('keeps empty, invalid, offline, rate-limited and login responses distinct and does not rotate identities', async () => {
    const { bili, request } = mock({ code: 0, data: { numResults: 0, result: null } });
    expect((await lookupBili(bili, '空结果')).hits).toEqual([]);
    expect(request).toHaveBeenCalledTimes(1);
    await expect(lookupBili(mock({ code: 0, data: {} }).bili, '测试')).rejects.toThrow('可用');
    await expect(lookupBili(mock({ code: -101 }).bili, '测试')).rejects.toThrow('登录');
    await expect(lookupBili(mock({}, 412).bili, '测试')).rejects.toThrow('限制');
    await expect(lookupBili(mock({ code: 0, data: { result: [], v_voucher: 'test' } }).bili, '测试')).rejects.toThrow('限制');
    const unavailable = mock({});
    unavailable.request.mockRejectedValueOnce(new Error('offline'));
    await expect(lookupBili(unavailable.bili, '测试')).rejects.toThrow('网络');
  });

  it('only previews metadata, lists all parts, and never falls back to the first part for a bad p', async () => {
    const { bili, request } = mock({ code: 0, data: detail });
    const hit = (await lookupBili(bili, link)).hits[0];
    expect(hit).toMatchObject({ bvid, up: '发布者', page: 2, durationSec: 5, guess: '分集2',
      parts: parts.map(p => ({ page: p.page, title: p.part, durationSec: p.duration })) });
    expect(request).toHaveBeenCalledTimes(1);
    expect((request.mock.calls[0] as any)[0]).toBe('https://api.bilibili.com/x/web-interface/view?bvid=' + bvid);
    await expect(lookupBili(bili, address + '?p=4')).rejects.toThrow('分 P');
  });

  it('passes the selected page to the learner and requests only its cid from a fake source', async () => {
    const { bili } = mock({ code: 0, data: detail });
    const audio = vi.spyOn(bili, 'audio').mockResolvedValue(null);
    const dir = mkdtempSync(join(tmpdir(), 'sl-bili-part-'));
    try {
      const learner = new Learner(bili, { songsDir: dir, stateFile: join(dir, 'jobs.json'), script: 'unused',
        check: async () => null, maxSec: () => 30, onChange() {}, plan: async () => { throw Error('unused'); } });
      const done = new Promise<Job>(resolve => learner.ended.add(resolve));
      learner.learn({ bvid, title: '模拟分集', page: 3 });
      const job = await done;
      expect(job.page).toBe(3);
      expect(audio.mock.calls).toEqual([[bvid, 703]]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
