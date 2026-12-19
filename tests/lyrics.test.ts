import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library } from '../src/library';
import { registerLyricsImport } from '../src/lyricsImport';
import { parseLyrics } from '../src/lyricsText';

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
    const request = (key: string, body?: object) => handler(new Request(
      'http://localhost/api/dsh-singinglab/lyrics?id=' + encodeURIComponent(key),
      body ? { method: 'POST', body: JSON.stringify(body) } : {},
    ));
    return { ...api, request };
  }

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
