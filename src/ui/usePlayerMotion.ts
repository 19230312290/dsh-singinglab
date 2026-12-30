import { useLayoutEffect, useRef } from 'react';

type View = 'library' | 'now';
export const playerMotion = { duration: 280, easing: 'cubic-bezier(.24,.72,.25,1)' };

// The host can scale the whole plugin. Both the hero and the stage use the
// plugin's local CSS pixels, not screen pixels or the video resolution.
export function heroBounds(host: DOMRectReadOnly, hero: DOMRectReadOnly, width: number, height: number) {
  if (!host.width || !host.height || !hero.width || !hero.height ||
    hero.bottom <= host.top || hero.top >= host.bottom) return;
  const sx = width / host.width, sy = height / host.height;
  const left = (hero.left - host.left) * sx, top = (hero.top - host.top) * sy;
  return { left, top, width: hero.width * sx, height: hero.height * sy };
}

export function usePlayerMotion(view: View) {
  const root = useRef<HTMLDivElement>(null);
  const last = useRef(view);
  const motion = useRef<Animation>();
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || last.current === view) return;
    last.current = view;
    const hero = el.querySelector<HTMLElement>('.sl-hero');
    const stage = el.querySelector<HTMLElement>('.sl-wall-surface');
    const layer = stage ?? el.querySelector<HTMLElement>('.sl-pane-now .sl-scene');
    const width = el.offsetWidth, height = el.offsetHeight;
    const bounds = hero && !hero.closest('.is-away') &&
      heroBounds(el.getBoundingClientRect(), hero.getBoundingClientRect(), width, height);
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.dataset.motion = !bounds || reduce ? 'fade' : 'expand';
    const previous = motion.current;
    const opening = view === 'now';
    if (!layer?.animate || !hero || reduce) { previous?.cancel(); return; }
    if (!bounds) {
      previous?.cancel();
      // No visible hero to shrink into. Keep the outgoing frame in place while
      // the library fades in instead of scrolling it back into view.
      if (stage) {
        const full = { left: '0px', top: '0px', width: '100%', height: '100%', borderRadius: '0px', visibility: 'visible' };
        motion.current = stage.animate([{ ...full, opacity: opening ? 0 : 1 }, { ...full, opacity: opening ? 1 : 0 }],
          { duration: 150, easing: 'ease-out' });
      }
      return;
    }
    const radius = getComputedStyle(hero).borderRadius;
    const { left, top, width: w, height: h } = bounds;
    const small = stage
      ? { left: left+'px', top: top+'px', width: w+'px', height: h+'px', borderRadius: radius }
      : { clipPath: `inset(${top}px ${width-left-w}px ${height-top-h}px ${left}px round ${radius})` };
    const full = stage
      ? { left: '0px', top: '0px', width: '100%', height: '100%', borderRadius: '0px' }
      : { clipPath: 'inset(0px 0px 0px 0px round 0px)' };
    let from: Keyframe = opening ? small : full;
    // Reverse from the exact interpolated frame. A late completion cannot
    // change the page, the queue, the active song or the underlying layout.
    if (previous?.playState === 'running' && (previous.effect as KeyframeEffect)?.target === layer) {
      const css = getComputedStyle(layer);
      from = stage ? { left: css.left, top: css.top, width: css.width, height: css.height, borderRadius: css.borderRadius }
        : { clipPath: css.clipPath };
    }
    previous?.cancel();
    motion.current = layer.animate([from, opening ? full : small], playerMotion);
    const stop = () => motion.current?.cancel();
    const resize = new ResizeObserver(() => {
      if (el.offsetWidth !== width || el.offsetHeight !== height) stop();
    });
    resize.observe(el);
    const scroll = hero.closest('.sl-lib-scroll');
    scroll?.addEventListener('scroll', stop, { once: true });
    return () => {
      resize.disconnect();
      scroll?.removeEventListener('scroll', stop);
    };
  }, [view]);
  return root;
}
