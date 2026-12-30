import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getEngine } from './engine';
import { controls, wallOrder, type WallMode } from './wallRender';
import { createWallFrame } from './wallRenderFrame';
import type { WallArea, WallSettings, WallStatus } from './wallSettings';
import { playerMotion } from './usePlayerMotion';

interface Props {
  area: WallArea;
  settings: WallSettings;
  active: boolean;
  onStatus: (status: WallStatus) => void;
}

export function WallpaperView(props: Props) {
  const p = props.settings.project;
  return p ? <Layer key={[p.id, p.pkg, p.video, p.web, p.preview].join('|')} {...props} /> : null;
}

// A change of project releases the old media element or frame. Adjusting a
// slider only updates CSS or the existing renderer, without reloading media.
function Layer({ area, settings, active, onStatus }: Props) {
  const project = settings.project!;
  const [step, setStep] = useState(0);
  const [ready, setReady] = useState(false);
  const [started, setStarted] = useState(active);
  const visible = active;
  const paused = !visible || settings.paused;
  const host = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const port = useRef<MessagePort>();
  const video = useRef<HTMLVideoElement>();
  const last = useRef({ settings, visible, onStatus });
  last.current = { settings, visible, onStatus };
  const expiry = useRef<() => void>();
  const errors = useRef<string[]>(project.error ? [project.error] : []);
  const mode: WallMode | undefined = wallOrder(project)[step];

  useEffect(() => { if (visible) setStarted(true); }, [visible]);

  useEffect(() => {
    if (!started || !host.current) return;
    const el = host.current;
    const abort = new AbortController();
    const { signal } = abort;
    const report = (state: WallStatus['mode'], note?: string) => {
      last.current.onStatus({ mode: state, error: [...errors.current, note].filter(Boolean).join(' ') || undefined });
    };
    if (!mode) {
      report('default', errors.current.length ? undefined : '未找到可用的壁纸资源，已显示默认背景。');
      return;
    }
    const fail = (message: string) => {
      if (signal.aborted) return;
      abort.abort();
      errors.current.push(message.slice(0, 240));
      setReady(false);
      setStep(i => i + 1);
    };
    expiry.current = () => fail('壁纸加载超时。');
    const show = (note?: string) => {
      if (signal.aborted) return;
      expiry.current = undefined;
      setReady(true);
      report(mode, note);
    };
    report('loading');
    const p = last.current.settings.project!;
    if (mode === 'scene' || mode === 'web') {
      void createWallFrame(el, mode, () => last.current.settings, () => last.current.visible, signal, show, fail)
        .then(frame => { if (!signal.aborted) port.current = frame.port; })
        .catch(e => fail(e instanceof Error ? e.message : '壁纸加载失败。'));
    } else if (mode === 'video') {
      const player = document.createElement('video');
      video.current = player;
      player.style.cssText = 'display:block;width:100%;height:100%;object-fit:inherit';
      player.loop = player.playsInline = player.muted = true;
      // loadeddata only guarantees decoding. Wait for the compositor to receive
      // a frame before letting React retire the previous visible wallpaper.
      if (typeof player.requestVideoFrameCallback === 'function') {
        const id = player.requestVideoFrameCallback(() => show());
        signal.addEventListener('abort', () => player.cancelVideoFrameCallback(id), { once: true });
      } else {
        player.addEventListener('loadeddata', () => requestAnimationFrame(() => show()), { once: true, signal });
      }
      player.addEventListener('error', () => fail('视频无法解码或文件已失效。'), { signal });
      player.preload = 'auto';
      player.src = p.video!;
      el.replaceChildren(player);
    } else {
      const img = new Image();
      img.alt = '';
      img.style.cssText = 'display:block;width:100%;height:100%;object-fit:inherit';
      img.addEventListener('load', () => {
        void img.decode().then(() => show('正在显示静态预览。'), () => fail('预览图无法解码。'));
      }, { once: true, signal });
      img.addEventListener('error', () => fail('预览图也无法打开，已显示默认背景。'), { once: true, signal });
      img.src = p.preview!;
      el.replaceChildren(img);
    }
    return () => {
      abort.abort();
      expiry.current = undefined;
      const player = video.current;
      if (player) {
        player.pause();
        player.removeAttribute('src');
        player.load();
      }
      video.current = undefined;
      port.current = undefined;
      el.replaceChildren();
    };
  }, [started, mode]);

  // Hidden tabs may suspend both compositor callbacks and animation frames.
  // Count only visible waiting time, without recreating a pending renderer.
  useEffect(() => {
    if (!started || !visible || !mode || ready) return;
    const timer = window.setTimeout(() => expiry.current?.(), mode === 'scene' ? 45000 : 18000);
    return () => clearTimeout(timer);
  }, [started, visible, mode, ready]);

  useEffect(() => {
    if (!ready) return;
    port.current?.postMessage(controls(settings, visible));
  }, [ready, settings, visible]);

  useEffect(() => {
    const player = video.current;
    if (!player || !ready) return;
    player.muted = paused || settings.muted;
    if (paused) { player.pause(); return; }
    let live = true;
    void player.play().catch(async () => {
      if (!live) return;
      try {
        player.muted = true;
        await player.play();
        if (live) last.current.onStatus({ mode: 'video', error: '浏览器限制了自动播放，壁纸已静音。' });
      } catch {
        if (live) player.dispatchEvent(new Event('error'));
      }
    });
    return () => { live = false; };
  }, [paused, settings.muted, ready]);

  useEffect(() => {
    if (paused || !ready || mode !== 'scene' || !settings.reactive || !project.audio) return;
    const bars = new Float32Array(64);
    const tick = window.setInterval(() => {
      getEngine().spectrum(bars);
      for (let i = 0; i < bars.length; i++) bars[i] = Math.min(1, bars[i] * settings.sensitivity);
      port.current?.postMessage({ bars });
    }, 1000 / Math.min(settings.fps, 30));
    return () => clearInterval(tick);
  }, [paused, ready, mode, project.audio, settings.reactive, settings.sensitivity, settings.fps]);

  const { mouse, parallax } = settings;
  useEffect(() => {
    const box = layer.current;
    if (!box || paused || !ready || mode !== 'scene' || !(mouse || parallax)) return;
    let wasInside = false;
    const move = (event: PointerEvent) => {
      const rect = box.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width, y = (event.clientY - rect.top) / rect.height;
      const inside = x >= 0 && x <= 1 && y >= 0 && y <= 1;
      if (!inside && !wasInside) return;
      wasInside = inside;
      if (mouse) port.current?.postMessage({ pointer: { x, y, inside, buttons: event.buttons } });
      if (parallax && host.current) host.current.style.translate = inside
        ? (0.5 - x) * 4 + '% ' + (0.5 - y) * 4 + '%' : '';
    };
    const events = ['pointermove', 'pointerdown', 'pointerup'] as const;
    for (const name of events) window.addEventListener(name, move, { passive: true });
    return () => {
      if (host.current) host.current.style.translate = '';
      for (const name of events) window.removeEventListener(name, move);
    };
  }, [mode, paused, ready, mouse, parallax]);

  const { zoom, x, y, blur, brightness, contrast, saturation, mask, fit } = settings;
  const transform = 'translate(' + x + '%, ' + y + '%) scale(' + zoom * (parallax && mode === 'scene' ? 1.05 : 1) + ')';
  const filter = 'brightness(' + brightness + ') contrast(' + contrast + ') saturate(' + saturation + ') blur(' + blur + 'px)';
  const pose = useRef({ area, transform, filter });
  const tween = useRef<Animation>();
  useLayoutEffect(() => {
    const before = pose.current;
    pose.current = { area, transform, filter };
    const el = host.current;
    if (!el || before.area === area || !ready || !el.animate ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    // A shared renderer can have two independent crops. Interpolate the crop
    // with the stage boundaries, without delaying live adjustments in settings.
    if (before.transform === transform && before.filter === filter) return;
    const from = tween.current?.playState === 'running' ? getComputedStyle(el) : before;
    const start = { transform: from.transform, filter: from.filter };
    tween.current?.cancel();
    tween.current = el.animate([start, { transform, filter }], playerMotion);
  }, [area, ready, transform, filter]);
  useLayoutEffect(() => {
    const el = host.current;
    const frame = el?.querySelector('iframe');
    if (!el || mode !== 'web' || !ready || !frame) return;
    // Give responsive pages a stable design viewport even inside a wide banner.
    const resize = () => {
      const sx = el.clientWidth / 1280, sy = el.clientHeight / 720;
      const factor = fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
      Object.assign(frame.style, { position: 'absolute', left: '50%', top: '50%', width: '1280px', height: '720px',
        transform: 'translate(-50%,-50%) scale(' + (fit === 'fill' ? sx + ',' + sy : factor) + ')' });
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();
    return () => observer.disconnect();
  }, [mode, ready, fit]);
  return <div ref={layer} data-wall-render={ready ? mode : undefined}
    style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none', background: '#0e1726', opacity: ready ? 1 : 0 }}>
    <div ref={host} className="sl-wall-content" style={{
      position: 'absolute', inset: 0, transition: 'translate .2s ease-out',
      transform, filter,
      objectFit: fit,
    }} />
    <div style={{ position: 'absolute', inset: 0, background: 'black', opacity: mask }} />
  </div>;
}
