import { openMVGuest, type BrowserBridge, type MVGuest } from './biliGuest';
import { playerUrl } from './media';

// 只替换外嵌播放器不能操控翻唱的工具栏，保留视频、字幕、平台提示与错误页。
const playerStyle = `
  .bpx-player-top-wrap, .bpx-player-control-wrap, .bpx-player-control-mask,
  .bpx-player-relation-wrap, .bpx-player-enter-button, .bpx-player-state-wrap {
    display: none !important;
  }
  html[data-sl-hide-dm] :is(.bpx-player-dm-wrap, .bpx-player-row-dm-wrap, .bpx-player-adv-dm-wrap,
    .bpx-player-bas-dm-wrap, .bpx-player-cmd-dm-wrap) { visibility: hidden !important; }
`;

/** 在独立的公开播放器中执行，不能闭包引用插件或用户数据。只操作视频和弹幕可见性。 */
export function syncEmbeddedVideo(time: number, play: boolean, danmaku: boolean, seek: boolean) {
  if (location.origin !== 'https://player.bilibili.com' || location.pathname !== '/player.html') return false;
  document.documentElement.toggleAttribute('data-sl-hide-dm', !danmaku);
  const video = document.querySelector<HTMLVideoElement>('.bpx-player-video-wrap video, .bpx-player-video-wrap bwp-video, video');
  if (!video || typeof video.pause !== 'function' || typeof video.play !== 'function') return false;
  video.muted = true;
  if (!play && !video.paused) video.pause();
  if (video.readyState < 1 || !Number.isFinite(video.currentTime)) return false;
  const end = video.duration > 0 ? video.duration : Infinity;
  const target = Math.min(time, Math.max(0, end - 0.05));
  if (time >= end && !video.paused) video.pause();
  // 暂停优先停在当前帧，只在用户拖动或有明显偏离时跳转，避免频繁触发解码。
  if (!video.seeking && Math.abs(video.currentTime - target) > (seek ? 0.06 : 0.75)) video.currentTime = target;
  if (play && time < end && video.paused) void Promise.resolve(video.play()).catch(() => {});
  return true;
}

export function controlMV(
  bridge: BrowserBridge, host: HTMLElement, name: string, audio: HTMLAudioElement,
  settings: () => { offset: number; danmaku?: boolean }, fail: () => void,
) {
  let view: MVGuest | undefined;
  let stopped = false;
  let waiting = false;
  let forceSeek = true;
  let lastOffset = settings().offset;
  let timer = 0;
  let misses = 0;
  let revision = 0;
  const tick = async () => {
    if (!view || stopped) return;
    const current = ++revision;
    clearTimeout(timer);
    const { offset, danmaku } = settings();
    if (offset !== lastOffset) forceSeek = true;
    lastOffset = offset;
    const target = audio.currentTime + offset;
    const playing = !audio.paused && !audio.ended && !audio.seeking && !waiting && audio.readyState >= 3;
    const args = [Number.isFinite(target) ? Math.max(0, target) : 0, playing, !!danmaku, forceSeek];
    let success = false;
    try {
      // 在宿主和页面内分别校验来源。播放器只接收数值和布尔值，绝不传入分享文本。
      const url = new URL(view.getURL());
      if (url.origin !== 'https://player.bilibili.com' || url.pathname !== '/player.html') return fail();
      success = await view.executeJavaScript('(' + syncEmbeddedVideo.toString() + ')(...' + JSON.stringify(args) + ')') === true;
    } catch { /* 页面或媒体刚挂载时可能还不可用 */ }
    if (stopped || current !== revision) return;
    if (success) {
      forceSeek = false;
      misses = 0;
      host.dataset.ready = 'true';
    } else if (++misses >= 60) return fail();
    timer = window.setTimeout(tick, success ? (playing ? 1500 : 3000) : 250);
  };
  const sync = (event?: Event) => {
    if (event?.type === 'waiting' || event?.type === 'error' || event?.type === 'emptied') waiting = true;
    if (event?.type === 'playing' || event?.type === 'seeked') waiting = false;
    if (event?.type === 'seeked') forceSeek = true;
    void tick();
  };
  const events = ['pause', 'playing', 'waiting', 'seeking', 'seeked', 'ended', 'emptied', 'error'];
  events.forEach(e => audio.addEventListener(e, sync));
  const url = playerUrl(name, audio.currentTime + settings().offset, !audio.paused, true);
  const release = openMVGuest(bridge, host, url, fail, player => {
    view = player;
    try {
      const location = new URL(player.getURL());
      if (location.origin !== 'https://player.bilibili.com' || location.pathname !== '/player.html') return fail();
      void player.insertCSS(playerStyle).catch(() => { if (!stopped) fail(); });
      void tick();
    } catch { fail(); }
  });
  return {
    sync,
    dispose() {
      stopped = true;
      clearTimeout(timer);
      events.forEach(e => audio.removeEventListener(e, sync));
      delete host.dataset.ready;
      release();
    },
  };
}
