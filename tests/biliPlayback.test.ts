import { afterEach, expect, it, vi } from 'vitest';
import { syncEmbeddedVideo } from '../src/ui/biliPlayback';

function fixture() {
  const video = {
    currentTime: 10, duration: 50, readyState: 4, paused: false, muted: false, seeking: false,
    play: vi.fn(async () => { video.paused = false; }),
    pause: vi.fn(() => { video.paused = true; }),
  };
  const toggleAttribute = vi.fn();
  const querySelector = vi.fn(() => video);
  vi.stubGlobal('location', new URL('https://player.bilibili.com/player.html'));
  vi.stubGlobal('document', { documentElement: { toggleAttribute }, querySelector });
  return { video, toggleAttribute, querySelector };
}
afterEach(() => vi.unstubAllGlobals());

it('holds the current frame on pause and resumes without seeking on a small drift', () => {
  const { video, toggleAttribute } = fixture();
  expect(syncEmbeddedVideo(10.12, false, false, false)).toBe(true);
  expect(video.pause).toHaveBeenCalledTimes(1);
  expect(video.muted).toBe(true);
  expect(toggleAttribute).toHaveBeenLastCalledWith('data-sl-hide-dm', true);
  syncEmbeddedVideo(10.12, false, true, false);
  expect(toggleAttribute).toHaveBeenLastCalledWith('data-sl-hide-dm', false);
  expect(video.pause).toHaveBeenCalledTimes(1);
  expect(video.play).not.toHaveBeenCalled();
  syncEmbeddedVideo(10.12, true, true, false);
  expect(video.play).toHaveBeenCalledTimes(1);
  expect(video.currentTime).toBe(10);
});

it('honors explicit seeking, corrects large drift and holds the final frame', () => {
  const { video } = fixture();
  syncEmbeddedVideo(10.2, true, false, true);
  expect(video.currentTime).toBe(10.2);
  video.seeking = true;
  syncEmbeddedVideo(25, true, true, false);
  expect(video.currentTime).toBe(10.2);
  video.seeking = false;
  syncEmbeddedVideo(25, true, true, false);
  expect(video.currentTime).toBe(25);
  syncEmbeddedVideo(90, true, true, false);
  expect(video.currentTime).toBeCloseTo(49.95);
  expect(video.paused).toBe(true);
});

it('pauses even while waiting for metadata without seeking too early', () => {
  const { video } = fixture();
  video.readyState = 0;
  expect(syncEmbeddedVideo(30, false, false, true)).toBe(false);
  expect(video.paused).toBe(true);
  expect(video.currentTime).toBe(10);
});

it('touches neither the interaction page nor another document after a redirect', () => {
  const { querySelector, toggleAttribute } = fixture();
  for (const url of ['https://www.bilibili.com/video/BV1sK411o7CF/', 'https://player.bilibili.com/other']) {
    vi.stubGlobal('location', new URL(url));
    expect(syncEmbeddedVideo(1, true, true, true)).toBe(false);
  }
  expect(querySelector).not.toHaveBeenCalled();
  expect(toggleAttribute).not.toHaveBeenCalled();
});
