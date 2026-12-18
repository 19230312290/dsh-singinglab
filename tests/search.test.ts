import { describe, expect, it, vi } from 'vitest';
import { Bili, guessTitle, parseVideoRef } from '../src/bili';
import { coverQuery, fold } from '../src/search';

const query = '【花譜】妄想感傷代償連盟(DECO*27)-cover by 花譜';
const title = '【花谱】妄想感傷代償連盟(DECO*27)-cover by 花谱';
const hit = { title, bvid: 'BV1etaSzFEA7', up: '比邻星的猫-' };
const miku = { title: '【初音ミク】妄想感傷代償連盟【DECO*27】', bvid: 'BV1hs411W7uR', up: '阿赫official' };

describe('cover search', () => {
  it('extracts the song name without losing artist constraints', () => {
    expect(coverQuery(query)).toEqual({ singer: '花譜', title: '妄想感傷代償連盟' });
    expect(guessTitle(title, query)).toBe('妄想感傷代償連盟');
    expect(fold(query)).toBe(fold(title.replace('(', '（').replace(')', '）')));
    expect(parseVideoRef('https://www.bilibili.com/video/BV1etaSzFEA7?p=2')).toEqual({ bvid: hit.bvid, page: 2 });
  });
  it('prioritizes the requested cover before truncating, without duplicating a BV', async () => {
    const b = new Bili();
    const page = vi.spyOn(b as any, 'searchPage').mockResolvedValue([
      ...Array.from({ length: 20 }, (_, i) => ({ ...miku, bvid: String(i) })), hit, hit,
    ]);
    const found = await b.search(query);
    expect(found?.length).toBe(20);
    expect(found?.[0]).toEqual(hit);
    expect(page).toHaveBeenCalledWith('花譜 妄想感傷代償連盟', 1);
    expect(page).toHaveBeenCalledTimes(1);
  });
  it('tries the full title if the short query misses and keeps errors distinct from no matches', async () => {
    const b = new Bili();
    const page = vi.spyOn(b as any, 'searchPage').mockResolvedValueOnce([miku]).mockResolvedValueOnce([miku, hit]);
    expect(await b.search(query)).toEqual([hit, miku]);
    expect(page).toHaveBeenLastCalledWith(query, 1);
    page.mockResolvedValueOnce(null).mockResolvedValueOnce([]);
    expect(await b.search('普通歌名')).toBeNull();
    expect(await b.search('未知歌曲')).toEqual([]);
  });
});
