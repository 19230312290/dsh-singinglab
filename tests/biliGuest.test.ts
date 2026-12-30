import { afterEach, expect, it, vi } from 'vitest';
import { desktopBrowser, openBiliGuest, openMVGuest, openSearchGuest } from '../src/ui/biliGuest';
import { interactionUrl } from '../src/ui/media';

const url = interactionUrl('BV1sK411o7CF?p=2', 13.8);
const reservation = { lease: 'one', partition: 'temporary' };
const setup = () => {
  const guest = Object.assign(new EventTarget(), {
    loadURL: vi.fn(async (_: string) => {}), setAttribute: vi.fn(), remove: vi.fn(), setAudioMuted: vi.fn(),
  });
  vi.stubGlobal('document', { createElement: () => guest });
  const host = { append: vi.fn() } as unknown as HTMLElement;
  const bridge = { acquire: vi.fn(async () => reservation), release: vi.fn(async (_: string) => {}) };
  return { host, guest, bridge, status: vi.fn() };
};

afterEach(() => vi.unstubAllGlobals());

it('requires the supported desktop browser protocol and refuses non-video destinations', () => {
  const { host, bridge, status } = setup();
  vi.stubGlobal('dshDesktop', { protocolVersion: 2, browser: bridge });
  expect(desktopBrowser()).toBeUndefined();
  vi.stubGlobal('dshDesktop', { protocolVersion: 1, browser: bridge });
  expect(desktopBrowser()).toBe(bridge);
  for (const bad of ['https://www.bilibili.com.evil.invalid/video/BV1sK411o7CF/', 'https://www.bilibili.com/', 'javascript:void(0)']) {
    openBiliGuest(bridge, host, bad, status);
  }
  expect(status).toHaveBeenCalledTimes(3);
  expect(bridge.acquire).not.toHaveBeenCalled();
});

it('only loads the requested part once after host approval and disposes on close', async () => {
  const { host, guest, bridge, status } = setup();
  const close = openBiliGuest(bridge, host, url, status);
  await Promise.resolve();
  expect(guest.setAttribute).toHaveBeenCalledWith('src', 'about:blank#one');
  expect(guest.setAttribute).toHaveBeenCalledWith('partition', 'temporary');
  expect(guest.setAttribute.mock.calls.some(([name]) => /allowpopups|preload|nodeintegration/i.test(name))).toBe(false);
  expect(guest.loadURL).not.toHaveBeenCalled();
  guest.dispatchEvent(new Event('dom-ready'));
  await Promise.resolve();
  guest.dispatchEvent(new Event('dom-ready'));
  expect(guest.loadURL.mock.calls).toEqual([[url]]);
  expect(bridge.acquire.mock.calls).toEqual([['dsh-singinglab:bili']]);
  expect(guest.setAudioMuted).toHaveBeenCalledWith(true);
  expect(status).toHaveBeenCalledWith('ready');
  close();
  close();
  expect(guest.remove).toHaveBeenCalledTimes(1);
  expect(bridge.release.mock.calls).toEqual([['one']]);
});

it('does not grant video control to the signed-in interaction page', async () => {
  const { host, guest, bridge, status } = setup();
  const ready = vi.fn();
  openMVGuest(bridge, host, url, status, ready);
  expect(status).toHaveBeenCalledTimes(1);
  expect(bridge.acquire).not.toHaveBeenCalled();
  const player = 'https://player.bilibili.com/player.html?bvid=BV1sK411o7CF';
  const close = openMVGuest(bridge, host, player, status, ready);
  await Promise.resolve();
  guest.dispatchEvent(new Event('dom-ready'));
  await Promise.resolve();
  guest.dispatchEvent(new Event('dom-ready'));
  expect(guest.loadURL.mock.calls).toEqual([[player]]);
  expect(bridge.acquire.mock.calls).toEqual([['dsh-singinglab:mv']]);
  expect(guest.setAudioMuted).toHaveBeenCalledWith(true);
  expect(ready).toHaveBeenCalledWith(guest);
  close();
  expect(bridge.release).toHaveBeenCalledTimes(1);
});

it('releases a late reservation without mounting a hidden page', async () => {
  const { host, bridge, status } = setup();
  const close = openBiliGuest(bridge, host, url, status);
  close();
  await Promise.resolve();
  expect(bridge.release.mock.calls).toEqual([['one']]);
  expect(host.append).not.toHaveBeenCalled();
  expect(status).not.toHaveBeenCalled();
});

it('ignores subframe errors and cancelled requests but cleans up a failed main page', async () => {
  const { host, guest, bridge, status } = setup();
  const close = openBiliGuest(bridge, host, url, status);
  await Promise.resolve();
  const error = (isMainFrame: boolean, errorCode: number) =>
    guest.dispatchEvent(Object.assign(new Event('did-fail-load'), { isMainFrame, errorCode }));
  error(false, -105);
  error(true, -3);
  expect(status).not.toHaveBeenCalled();
  error(true, -105);
  expect(status).toHaveBeenCalledWith('failed');
  close();
  expect(bridge.release.mock.calls).toEqual([['one']]);
});

it('selects only a currently open detail page, rechecks the URL at click time and releases the isolated search view', async () => {
  const { host, guest, bridge, status } = setup();
  const url = 'https://search.bilibili.com/video?keyword=example';
  let current = url;
  Object.assign(guest, { getURL: () => current });
  const update = vi.fn();
  const search = openSearchGuest(bridge, host, url, status, update);
  await Promise.resolve();
  guest.dispatchEvent(new Event('dom-ready'));
  await Promise.resolve();
  guest.dispatchEvent(new Event('dom-ready'));
  expect(bridge.acquire.mock.calls).toEqual([['dsh-singinglab:search']]);
  expect(search.selected()).toBeNull();
  expect(update).toHaveBeenLastCalledWith(null);
  current = 'https://www.bilibili.com/video/BV1sK411o7CF/?p=2&from=tracking';
  guest.dispatchEvent(new Event('did-navigate'));
  expect(update).toHaveBeenLastCalledWith({ bvid: 'BV1sK411o7CF', page: 2 });
  current = current.replace('p=2', 'p=3');
  guest.dispatchEvent(new Event('did-navigate-in-page'));
  expect(search.selected()).toEqual({ bvid: 'BV1sK411o7CF', page: 3 });
  current = url;
  expect(search.selected()).toBeNull();
  search.close();
  expect(bridge.release).toHaveBeenCalledTimes(1);
  expect(search.selected()).toBeNull();
});
