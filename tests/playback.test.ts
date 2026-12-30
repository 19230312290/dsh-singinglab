import { afterEach, expect, it, vi } from 'vitest';
import { biliSource, playerUrl } from '../src/ui/media';
import { dockSong } from '../src/ui/engine';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('uses the official muted player and keeps multi-part video and seek position', () => {
  const src = 'https://www.bilibili.com/video/BV1sK411o7CF/?p=2&share_source=copy_web';
  const url = new URL(playerUrl(src, 109.65, false));
  expect(url.origin).toBe('https://player.bilibili.com');
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    bvid: 'BV1sK411o7CF', p: '2', page: '2', muted: '1', autoplay: '0', t: '109',
  });
  expect(biliSource('BV1sK411o7CF')).toEqual({ id: 'BV1sK411o7CF', page: 1 });
  expect(playerUrl('BV1sK411o7CF?p=0', 0, true)).toBe('');
  expect(playerUrl('https://example.com', 0, true)).toBe('');
});

class AudioStub extends EventTarget {
  currentTime = 0;
  duration = 292;
  readyState = 0;
  paused = true;
  src = '';
  load() { this.currentTime = 0; this.readyState = 0; }
  removeAttribute() { this.src = ''; }
  pause() { this.paused = true; this.dispatchEvent(new Event('pause')); }
  async play() { this.paused = false; this.dispatchEvent(new Event('play')); }
  ready() { this.readyState = 1; this.dispatchEvent(new Event('loadedmetadata')); }
}

async function setup() {
  vi.stubGlobal('window', {});
  vi.stubGlobal('Audio', AudioStub);
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/library')) return Response.json({
      ok: true, songs: ['A', 'B', 'C'].map(id => ({ id, title: id, durationSec: 292 })),
    });
    if (url.includes('/audio?')) return new Response(new Blob(['audio']), { status: 200 });
    const id = new URL(url, 'http://localhost').searchParams.get('id');
    return Response.json({ ok: true, song: { id, durationSec: 292 } });
  });
  const e = (await import('../src/ui/engine')).getEngine();
  return { e, audio: e.audio as unknown as AudioStub };
}

const bookmark = 'dsh-singinglab.lastSong';
function memory(initial: string | null) {
  const data = new Map([[bookmark, initial]]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key), setItem: (k: string, v: string) => data.set(k, v) });
  return data;
}

it('restores the saved version and position silently only once, after opening the panel', async () => {
  const data = memory(JSON.stringify({ id: 'B', time: 45 }));
  const { e, audio } = await setup();
  const play = vi.spyOn(audio, 'play');
  const pause = vi.spyOn(audio, 'pause');
  await e.refresh();
  expect(e.state.current).toBeNull();
  e.setPanelOpen(true);
  await e.refresh();
  await vi.waitFor(() => expect(e.state.current?.id).toBe('B'));
  audio.ready();
  expect([audio.currentTime, e.state.playing, audio.paused]).toEqual([45, false, true]);
  e.seek(73.5);
  expect(JSON.parse(data.get(bookmark)!)).toEqual({ id: 'B', time: 73.5 });
  const { queue } = e.state;
  const src = audio.src;
  e.setPanelOpen(false);
  e.setPanelOpen(true);
  await e.refresh();
  expect(e.state.queue).toBe(queue);
  expect([audio.src, audio.currentTime]).toEqual([src, 73.5]);
  expect(play).not.toHaveBeenCalled();
  expect(pause).not.toHaveBeenCalled();
  e.toggle();
  expect(play).toHaveBeenCalledTimes(1);
  URL.revokeObjectURL(src);
});

it.each([null, 'corrupt', '{"id":"removed","time":45}', '{"id":"B","time":-1}', '{"id":"B","time":"bad"}'])(
  'keeps an empty player for invalid or missing history %s', async entry => {
    memory(entry);
    const { e, audio } = await setup();
    e.setPanelOpen(true);
    await e.refresh();
    expect(e.state.songs).toHaveLength(3);
    expect(e.state.queue).toEqual([]);
    expect(e.state.current).toBeNull();
    expect(audio.src).toBe('');
    expect(audio.paused).toBe(true);
  },
);

it('clears an undecodable saved song without trying the next one', async () => {
  memory('{"id":"B","time":45}');
  const { e, audio } = await setup();
  e.setPanelOpen(true);
  await e.refresh();
  await vi.waitFor(() => expect(e.state.current?.id).toBe('B'));
  audio.dispatchEvent(new Event('error'));
  expect(e.state.queue).toEqual([]);
  expect(e.state.current).toBeNull();
  expect([audio.src, audio.paused]).toEqual(['', true]);
});

it('allows an explicit selection to supersede a pending bookmark without losing its queue', async () => {
  memory('{"id":"B","time":45}');
  const { e, audio } = await setup();
  e.setPanelOpen(true);
  const refresh = e.refresh();
  await e.playSong('C', ['C', 'A']);
  await refresh;
  audio.ready();
  expect(e.state.current?.id).toBe('C');
  expect(e.state.queue).toEqual(['C', 'A']);
  expect([e.time, audio.paused]).toEqual([0, false]);
  URL.revokeObjectURL(audio.src);
});

it('seeks through a full HTTP 200, preserves paused position across reload and clamps the end', async () => {
  const { e, audio } = await setup();
  const loading = e.playSong('A', ['A']);
  e.seek(109);
  await loading;
  expect(audio.src.startsWith('blob:')).toBe(true);
  audio.ready();
  expect(e.time).toBe(109);
  e.toggle();
  e.seek(150);
  const old = audio.src;
  e.reloadSong('A');
  await vi.waitFor(() => expect(e.state.loading).toBe(false));
  audio.ready();
  expect(audio.paused).toBe(true);
  expect(e.time).toBe(150);
  await expect(fetchObject(old)).rejects.toThrow();
  e.seek(500);
  expect(e.time).toBeCloseTo(291.95);
  URL.revokeObjectURL(audio.src);
});

// Keep the platform fetch for checking revoked object URLs, independent of the route stub.
const fetchObject = globalThis.fetch;

it('does not reuse a pending seek when changing songs', async () => {
  const { e, audio } = await setup();
  const first = e.playSong('A', ['A','B']);
  e.seek(110);
  await Promise.all([first, e.playSong('B', ['A','B'])]);
  audio.ready();
  expect(e.state.current?.id).toBe('B');
  expect(e.time).toBe(0);
  expect(audio.paused).toBe(false);
  URL.revokeObjectURL(audio.src);
});

it('an explicit pause while the track is still loading cancels autoplay', async () => {
  const { e, audio } = await setup();
  const loaded = e.playSong('A', ['A']);
  expect(e.state.loading).toBe(true);
  e.pause();
  await loaded;
  expect(audio.paused).toBe(true);
  expect(e.state.playing).toBe(false);
  e.toggle();
  expect(audio.paused).toBe(false);
  URL.revokeObjectURL(audio.src);
});

it('shows the global pause dock while the singing panel is closed, and hides it inside the panel', async () => {
  const { e, audio } = await setup();
  // 还没放歌：即使不在唱歌页面也不显示
  expect(e.state.panelOpen).toBe(false);
  expect(dockSong(e.state)).toBeNull();
  await e.playSong('A', ['A']);
  audio.ready();
  expect(e.state.playing).toBe(true);
  expect(dockSong(e.state)?.id).toBe('A');
  // 进「唱歌」页面：播放器卡片 / 歌库底栏自己带暂停，迷你条让位，歌继续放
  e.setPanelOpen(true);
  expect(dockSong(e.state)).toBeNull();
  expect(audio.paused).toBe(false);
  // 离开「唱歌」页面：迷你条回来接管暂停
  e.setPanelOpen(false);
  expect(dockSong(e.state)?.id).toBe('A');
  URL.revokeObjectURL(audio.src);
});

it('keeps the folder order and audio position through random play and direct re-selection', async () => {
  const { e, audio } = await setup();
  e.state.songs = ['A', 'B', 'C', 'outside'].map(id => ({ id } as typeof e.state.songs[number]));
  await e.playSong('A', ['A', 'C', 'B']);
  audio.ready();
  e.seek(72);
  const src = audio.src;
  e.playCollection('A', ['A', 'B', 'C'], false, true);
  expect([audio.src, e.time, audio.paused]).toEqual([src, 72, false]);
  for (let i = 0; i < 10; i++) {
    e.toggleShuffle();
    expect(e.state.queue[0]).toBe('A');
    expect([...e.state.queue].sort()).toEqual(['A', 'B', 'C']);
    e.toggleShuffle();
    expect(e.state.queue).toEqual(['A', 'B', 'C']);
  }
  expect([audio.src, e.time, audio.paused]).toEqual([src, 72, false]);
  e.step(1);
  await vi.waitFor(() => expect(e.state.current?.id).toBe('B'));
  e.toggleShuffle();
  e.toggleShuffle();
  expect(e.state.index).toBe(1);
  URL.revokeObjectURL(audio.src);
});

it('returns to the original folder order after switching voices in a shuffled editor queue', async () => {
  const { e, audio } = await setup();
  const { openEditorVersion } = await import('../src/ui/Editor');
  await e.playSong('B', ['A', 'B', 'C']);
  audio.ready(); e.seek(33); e.toggleShuffle();
  expect(e.state.queue[0]).toBe('B');
  e.openEditor('B');
  openEditorVersion('B', 'D');
  await vi.waitFor(() => expect(e.state.current?.id).toBe('D'));
  audio.ready();
  expect([e.time, audio.paused]).toEqual([33, true]);
  openEditorVersion('D', 'B');
  await vi.waitFor(() => expect(e.state.current?.id).toBe('B'));
  e.toggleShuffle();
  expect(e.state.queue).toEqual(['A', 'B', 'D', 'C']);
  expect(e.state.index).toBe(1);
  URL.revokeObjectURL(audio.src);
});

it('does not replace the current track or queue on save, stale refresh, or save failure', async () => {
  const { e, audio } = await setup();
  await e.playSong('A', ['A', 'B']);
  audio.ready(); e.seek(33);
  const src = audio.src;
  const { api } = await import('../src/ui/api');
  const { emptyCollections, toggleLike } = await import('../src/collections');
  const songs = ['A', 'B'].map(id => ({ id, title: id } as typeof e.state.songs[number]));
  vi.spyOn(api, 'library').mockResolvedValue({ songs });
  await e.refresh();
  const stale = Promise.withResolvers<{ songs: typeof songs; collections: ReturnType<typeof emptyCollections> }>();
  vi.mocked(api.library).mockReturnValueOnce(stale.promise);
  const refresh = e.refresh();
  vi.spyOn(api, 'saveCollections').mockImplementation(async d => ({ ...d, revision: d.revision + 1 }));
  const first = e.organize(d => toggleLike(d, 'g:local:A', 123));
  await expect(e.organize(d => toggleLike(d, 'g:local:B'))).rejects.toThrow(/正在保存/);
  await first;
  stale.resolve({ songs, collections: emptyCollections() });
  await refresh;
  expect(e.state.collections.likes).toEqual({ 'g:local:A': 123 });
  vi.mocked(api.saveCollections).mockRejectedValueOnce(new Error('磁盘不可用'));
  await expect(e.organize(d => toggleLike(d, 'g:local:A'))).rejects.toThrow('磁盘不可用');
  expect(e.state.collections.likes).toEqual({ 'g:local:A': 123 });
  expect(e.state.savingCollections).toBe(false);
  expect([audio.src, e.time, audio.paused]).toEqual([src, 33, false]);
  expect(e.state.queue).toEqual(['A', 'B']);
  URL.revokeObjectURL(audio.src);
});
