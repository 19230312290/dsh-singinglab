import { describe, expect, it } from 'vitest';
import type { SongSummary } from '../src/library';
import { groupSongs, sourceKey, sourceLabel } from '../src/songGroups';
import { matchesSong } from '../src/search';
import { songVideo } from '../src/ui/media';

const bv = 'BV1abc234567';
function song(id: string, title = '海边来信', patch: Partial<SongSummary> = {}): SongSummary {
  return { id, title, bvid: null, artist: '', who: '上传者', durationSec: 15, hasLyrics: false, keyShift: 0, learnedAt: 0, ...patch };
}

describe('歌名、翻唱来源和角色版本', () => {
  it('同名分组，BV 和分 P 区分，未知版本和重复显示名各自可达', () => {
    const rows = [
      song(bv + '-p2-v' + 'b'.repeat(20), '另一个标题', { bvid: bv, voice: '角色', voiceId: '2' }),
      song(bv + '-p2', '海边来信 coverd by 小夏', { bvid: bv, voice: '角色', voiceId: '1' }),
      song('copy-a', '海边来信', { bvid: bv, page: 2 }),
      song(bv + '-p3', '【小夏】海边来信', { bvid: bv }),
      song('other', '《海边来信》 翻唱：南风', { bvid: 'BV2abc234567' }),
    ];
    const groups = groupSongs(rows);
    expect(groups).toHaveLength(1);
    expect(groups[0].title).toBe('海边来信');
    expect(groups[0].sources.map(s => [s.label, s.versions.length])).toEqual([['小夏', 3], ['小夏', 1], ['南风', 1]]);
    expect(groups[0].versions.map(x => x.id)).toEqual(rows.map(x => x.id));
    expect(rows[0].title).toBe('另一个标题');
    expect(songVideo({ ...rows[0], source: '' })).toBe(bv + '?p=2');
  });
  it('同名本地录音各自成组，另存的模型仍归属原录音', () => {
    const g = groupSongs([song('take1'), song('take2'), song('take3', undefined, { localOrigin: 'take1' })]);
    expect(g[0].sources.map(s => s.versions.length)).toEqual([2, 1]);
    expect(sourceKey(song('take1'))).not.toBe(sourceKey(song('take2')));
  });
  it('仅去掉明确署名，不合并独立的现场版、数字、符号和混音版', () => {
    const names = ['ＡＢＣ / 小夏', 'abc', 'ABC (Live)', 'abc 2', 'abc - Remix', '+', '-', 'A+B', 'A/B'];
    expect(groupSongs(names.map((n, i) => song(String(i), n)))).toHaveLength(8);
    expect(groupSongs([song('1', 'ＡＢＣ / 小夏')])[0].title).toBe('ＡＢＣ / 小夏');
    expect(sourceLabel(song('b', undefined, { sourceTitle: '【中文字幕】海边来信' }))).toBe('上传者');
  });
  it('合并常见异体字和翻唱署名，也能用角色查歌', () => {
    const versions = [song('1', '夢の聲 covered by x'), song('2', '梦の声', { voice: '小夏', voiceId: 'model-1' })];
    expect(groupSongs(versions)).toHaveLength(1);
    expect(matchesSong(versions[1], '小夏 梦の声')).toBe(true);
    expect(matchesSong(versions[1], 'model-1')).toBe(true);
  });
});
