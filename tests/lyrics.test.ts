import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library } from '../src/library';
import { registerLyricsImport } from '../src/lyricsImport';
import { LYRICS_BYTES, asLrc, decodeLyrics, parseLyrics, splitParagraph } from '../src/lyricsText';

describe('lyric formats and timing', () => {
  it('expands repeated LRC tags, merges translations and applies both offsets', () => {
    const src = '\uFEFF[ar:花譜]\r\n[offset:+500]\r\n[00:01.50][00:03.456]声\r\n[00:01.50]声音';
    const { format, lines } = parseLyrics(src, 5, 1);
    expect(format).toBe('LRC');
    expect(lines).toEqual([
      { start: 2, end: 3.956, text: '声 / 声音' },
      { start: 3.956, end: 5, text: '声' },
    ]);
  });

  it('clips overlapping multiline SRT captions and drops cues outside the track', () => {
    const src = '1\n00:00:01,000 --> 00:00:04,000\n<i>花譜</i>\n花谱\n\n' +
      '2\n00:00:02,500 --> 00:00:12,000\n第二行\n\n3\n00:00:13,000 --> 00:00:15,000\n超时';
    expect(parseLyrics(src, 6, -1.5)).toEqual({ format: 'SRT', lines: [
      { start: 0, end: 1, text: '花譜 / 花谱' }, { start: 1, end: 6, text: '第二行' },
    ] });
  });

  it('spreads nonempty TXT lines evenly and supports manual calibration', () => {
    expect(parseLyrics('甲\n\n乙\n丙', 12, 0.5)).toEqual({ format: 'TXT', lines: [
      { start: 0.5, end: 4.5, text: '甲' }, { start: 4.5, end: 8.5, text: '乙' },
      { start: 8.5, end: 12, text: '丙' },
    ] });
  });

  it('previews copied timestamps, splits paragraphs on demand and can reuse original line starts', () => {
    const plain = '第一句，第二句！“停一下。”3.14 秒…';
    const words = splitParagraph(plain).split('\n');
    expect(words).toEqual(['第一句，', '第二句！', '“停一下。”', '3.14 秒…']);
    expect(parseLyrics(plain, 90).lines).toHaveLength(1);
    const { lines } = parseLyrics('0:05 甲\n0:12.50 乙\n0:59.999 丙\n1:02 丁', 90);
    expect(lines.map(l => l.start)).toEqual([5, 12.5, 59.999, 62]);
    expect(parseLyrics(asLrc(lines, words), 90).lines).toEqual(lines.map((l, i) => ({ ...l, text: words[i] })));
    expect(() => asLrc(lines, ['只有一句'])).toThrow(/句数/);
    expect(parseLyrics(asLrc(lines), 90).lines).toEqual(lines);
  });

  it('accepts WebVTT cues, comments, cue labels, cue settings and timed words', () => {
    const text = 'WEBVTT\nKind: captions\nLanguage: ja\n\nNOTE memo\n备注\n\nfirst\n' +
      '00:01.000 --> 00:02.500 align:start\n<v artist>声<00:01.400><c.blue>音</c>\n\n' +
      '00:00:03.400 --> 00:00:08.000\n<i>明天</i>\nあした';
    expect(parseLyrics(text, 6)).toEqual({ format: 'VTT', lines: [
      { start: 1, end: 2.5, text: '声音' }, { start: 3.4, end: 6, text: '明天 / あした' },
    ] });
    expect(() => parseLyrics('WEBVTT\n\n00:08.000 --> 00:06.000\n反向', 10)).toThrow(/时间/);
  });

  it('parses Bilibili subtitle exports and rejects unrelated or malformed JSON', () => {
    const text = JSON.stringify({ body: [{ from: 1, to: 3, content: '你好\nHello' }, { from: 5, to: 7, content: '再见' }] });
    expect(parseLyrics(text, 6, 0.2)).toEqual({ format: 'BCC', lines: [
      { start: 1.2, end: 3.2, text: '你好 / Hello' }, { start: 5.2, end: 6, text: '再见' },
    ] });
    for (const body of [null, [], [null], [{ from: 3, to: 1, content: '倒序' }], [{ from: 1, to: 3, content: 3 }]])
      expect(() => parseLyrics(JSON.stringify({ body }), 10)).toThrow();
    expect(() => parseLyrics('{', 10)).toThrow(/BCC/);
  });

  it('decodes UTF-16 and UTF-8, rejecting malformed bytes and oversized files', () => {
    expect(decodeLyrics(Buffer.from('\ufeff歌曲', 'utf16le'))).toBe('歌曲');
    expect(decodeLyrics(Buffer.from('歌曲', 'utf8'))).toBe('歌曲');
    expect(() => decodeLyrics(Uint8Array.of(0xff, 0xff))).toThrow(/编码/);
    expect(() => decodeLyrics(new Uint8Array(LYRICS_BYTES + 1))).toThrow(/256/);
  });

  it('rejects malformed, empty, oversized and entirely out-of-range imports', () => {
    for (const value of ['', '[ar:歌手]', '[00:60]歌', '[02:00]歌', 'a\0b', 'a\uFFFDb',
      '00:00:10,300 --> 00:00:09,500\n倒序', '歌'.repeat(100_000), '歌\n'.repeat(2001),
      '[00:01]'.repeat(2001) + '歌']) expect(() => parseLyrics(value, 20)).toThrow();
    expect(() => parseLyrics('歌', 20, NaN)).toThrow();
    expect(() => parseLyrics('歌', 20, 601)).toThrow();
    expect(() => parseLyrics('歌', 0)).toThrow();
    expect(parseLyrics('[00:01.00]歌', 0).lines[0].end).toBe(6);
  });
});

describe('per-song lyric imports', () => {
  let root: string;
  const id = 'BV1etaSzFEA7-p2';
  const source = 'https://www.bilibili.com/video/BV1etaSzFEA7?p=2';
  const original = [{ start: 1, end: 10, text: '原词' }];
  const payload = { text: '[00:04.00]新词', shiftSec: -1 };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'singinglab-lyrics-'));
    for (const key of [id, 'other']) {
      const folder = join(root, 'songs', key);
      await mkdir(folder, { recursive: true });
      const data = { title: key, durationSec: 20, ...(key === id ? { source, lyrics: original } : {}) };
      await writeFile(join(folder, 'song.json'), JSON.stringify(data));
      await writeFile(join(folder, 'mix.mp3'), 'audio');
    }
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  function setup() {
    const lib = new Library([join(root, 'songs')]);
    let handler!: (request: Request) => Promise<Response>;
    const api = registerLyricsImport((path, methods, cb) => {
      expect(path).toBe('/api/dsh-singinglab/lyrics');
      expect(methods).toEqual(['GET', 'POST']);
      handler = cb;
    }, root, lib);
    const request = (key: string, body?: object, query = '') => handler(new Request(
      'http://localhost/api/dsh-singinglab/lyrics?id=' + encodeURIComponent(key) + query,
      body ? { method: 'POST', body: JSON.stringify(body) } : {},
    ));
    return { ...api, request };
  }

  it('offers an exact audio sibling without reading its contents or changing saved or original lyrics', async () => {
    const folder = join(root, 'songs', id);
    await rename(join(folder, 'mix.mp3'), join(folder, '歌名.mp3'));
    await writeFile(join(folder, '歌名.LRC'), '[00:02.00]本地词');
    await writeFile(join(folder, '歌名.txt'), '备用词');
    const api = setup();
    await api.request(id, payload);
    expect(await (await api.request(id, undefined, '&sources=1')).json()).toEqual({
      ok: true, original, imported: payload, sidecar: '歌名.LRC',
    });
    expect(await (await api.request(id, undefined, '&sidecar=歌名.LRC')).json()).toEqual({ ok: true, text: '[00:02.00]本地词' });
    expect((await api.detail(id))?.lyrics[0].text).toBe('新词');
    expect((await api.request(id, undefined, '&sidecar=../歌名.LRC')).status).toBe(404);
    expect((await api.request(id, undefined, '&sidecar=歌名.txt')).status).toBe(404);
    expect((await api.request('other', undefined, '&sidecar=歌名.LRC')).status).toBe(404);
    await rename(join(folder, '歌名.LRC'), join(folder, '歌名-副本.LRC'));
    expect((await api.request(id, undefined, '&sidecar=歌名.LRC')).status).toBe(404);
  });

  it('skips directories, unrelated files, empty and oversized files', async () => {
    const folder = join(root, 'songs', id);
    await mkdir(join(folder, 'mix.lrc'));
    await writeFile(join(folder, 'mix.mp3.lrc'), '不匹配');
    await writeFile(join(folder, 'mix.json'), '{"body":[]}');
    await writeFile(join(folder, 'mix.srt'), '');
    await writeFile(join(folder, 'mix.txt'), Buffer.alloc(LYRICS_BYTES + 1));
    const api = setup();
    expect(await (await api.request(id, undefined, '&sources=1')).json()).not.toHaveProperty('sidecar');
    expect((await api.request(id, undefined, '&sidecar=mix.txt')).status).toBe(404);
  });

  it('does not follow a linked sidecar outside the song folder', async () => {
    const outside = join(root, 'outside.lrc');
    const link = join(root, 'songs', id, 'mix.lrc');
    await writeFile(outside, '[00:05]外部歌词');
    try { await symlink(outside, link, 'file'); }
    catch (error) {
      // Windows 非管理员常不能创建文件符号链接，改用同为 reparse point 的目录联接。
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
      await symlink(join(root, 'songs', 'other'), link, 'junction');
    }
    const api = setup();
    expect((await api.request(id, undefined, '&sidecar=mix.lrc')).status).toBe(404);
  });

  it('restores the original after clear and keeps imports across folder renames and restarts', async () => {
    const song = setup();
    expect((await song.request(id, payload)).status).toBe(200);
    const file = JSON.parse(await readFile(join(root, 'songs', id, 'song.json'), 'utf8'));
    expect(file.lyrics).toEqual(original);
    await rename(join(root, 'songs', id), join(root, 'songs', '花谱的歌'));
    const restarted = setup();
    expect((await restarted.request(id)).headers.get('cache-control')).toBe('no-store');
    expect(await (await restarted.request(id)).json()).toEqual({ ok: true, imported: payload });
    expect((await restarted.detail(id))?.lyrics).toEqual([{ start: 3, end: 20, text: '新词' }]);
    expect((await restarted.request(id, { clear: true })).status).toBe(200);
    expect((await restarted.detail(id))?.lyrics).toEqual(original);
  });

  it('keeps the last good import on bad requests and reports the actual library state', async () => {
    const api = setup();
    const marked = async () => (await api.list()).find(s => s.id === 'other')?.hasLyrics;
    expect(await marked()).toBe(false);
    expect((await api.request('../bad', payload)).status).toBe(400);
    expect((await api.request('missing', payload)).status).toBe(404);
    expect((await api.request('other', payload)).status).toBe(200);
    expect((await api.request('other', { text: '' })).status).toBe(400);
    expect((await api.request('other', { text: 'x', shiftSec: '1' })).status).toBe(400);
    expect(await marked()).toBe(true);
    expect((await api.detail('other'))?.lyrics[0].text).toBe('新词');
    expect((await api.detail(id))?.lyrics).toEqual(original);
    await writeFile(join(root, 'lyrics', 'song-other.json'), '{broken');
    expect(await marked()).toBe(false);
    expect((await api.detail('other'))?.lyrics).toEqual([]);
  });
});
