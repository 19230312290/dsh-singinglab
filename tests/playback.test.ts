import { afterEach, expect, it, vi } from 'vitest';
import { biliSource, playerUrl } from '../src/ui/media';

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
    if (url.includes('/audio?')) return new Response(new Blob(['audio']), { status: 200 });
    const id = new URL(url, 'http://localhost').searchParams.get('id');
    return Response.json({ ok: true, song: { id, durationSec: 292 } });
  });
  const e = (await import('../src/ui/engine')).getEngine();
  return { e, audio: e.audio as unknown as AudioStub };
}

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
