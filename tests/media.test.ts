import { describe, expect, it } from 'vitest';
import { biliName, playerUrl, songVideo, videoOffset } from '../src/ui/media';

describe('画面来源', () => {
  const bvid = 'BV1sK411o7CF';
  const source = 'https://www.bilibili.com/video/' + bvid + '/?p=3&share_source=copy_web';
  it('重命名的歌和同源副本仍用学歌时的分 P，且不保存分享参数', () => {
    expect(songVideo({ source, id: 'copy-07261', bvid: null })).toBe(bvid + '?p=3');
    expect(biliName('分享视频 ' + source)).toBe(bvid + '?p=3');
    expect(playerUrl(source, 7, true)).not.toContain('share_source');
  });
  it('兼容只记录歌库 id 或 BV 号的旧歌，本地歌曲不生成视频', () => {
    expect(songVideo({ source: '', id: bvid + '-p4', bvid })).toBe(bvid + '?p=4');
    expect(songVideo({ source: '', id: 'song', bvid })).toBe(bvid + '?p=1');
    expect(songVideo({ source: '', id: 'song', bvid: null })).toBe('');
  });
  it('错误的分 P 不会静默回到第一个视频', () => {
    for (const part of ['-1', '', '0', '2x', '3.5', '10000']) {
      const invalid = bvid + '?p=' + part;
      expect(songVideo({ source: invalid, id: bvid + '-p1', bvid })).toBe('');
      expect(playerUrl(invalid, 0, true)).toBe('');
    }
  });
});

describe('画面同步', () => {
  it('本地视频可以延后开始，在线播放器从非负整秒开始', () => {
    expect(videoOffset(-.5, false)).toBe(-.5);
    expect(videoOffset(-.5, true)).toBe(0);
    expect(videoOffset(3.65, true)).toBe(4);
    expect(videoOffset(3.65, false)).toBe(3.65);
  });
  it('空输入和越界偏移不会传入播放器', () => {
    expect(videoOffset(Number.NaN, true)).toBe(0);
    expect(videoOffset(-800, false)).toBe(-600);
    expect(videoOffset(4000, false)).toBe(3600);
  });
});
