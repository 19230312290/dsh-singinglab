import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { WallpaperView } from './WallpaperView';
import { handoff, wallSlot, type Report, type ScanState, type Slot } from './wallHandoff';
import type { WallArea, WallChoice, WallStatus } from './wallSettings';

interface Props {
  area: WallArea;
  anchor?: HTMLElement | null;
  choice: WallChoice;
  scan?: ScanState;
  report: (area: WallArea, status?: Report) => void;
}

export function WallStage({ anchor, area, choice, scan, report }: Props) {
  const target = useMemo(() => wallSlot(choice, scan), [choice, scan]);
  // A single-song image or MV can temporarily own the view.
  if (!anchor || !choice.id || (!target && scan && !scan.busy)) return null;
  return <Stage anchor={anchor} area={area} target={target} report={report} />;
}

function Stage({ anchor, area, target, report }: Pick<Props, 'area' | 'report'> & {
  anchor: HTMLElement; target?: Slot;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(!document.hidden);
  const [shown, setShown] = useState<Slot>();
  const [result, setResult] = useState<{ key: string; status: WallStatus }>();
  const mode = result?.key === target?.key ? result?.status.mode ?? 'loading' : 'loading';

  useLayoutEffect(() => {
    const layer = box.current!;
    const root = layer.parentElement!;
    const scroll = anchor.closest('.sl-lib-scroll');
    const slot = anchor.closest('.sl-hero-slot');
    const place = () => {
      const bounds = anchor.getBoundingClientRect();
      const host = root.getBoundingClientRect();
      const sx = host.width ? root.offsetWidth / host.width : 1;
      const sy = host.height ? root.offsetHeight / host.height : 1;
      Object.assign(layer.style, {
        left: (bounds.left - host.left) * sx + 'px', top: (bounds.top - host.top) * sy + 'px',
        width: bounds.width * sx + 'px', height: bounds.height * sy + 'px',
        borderRadius: getComputedStyle(anchor.parentElement!).borderRadius,
      });
      setActive(!document.hidden && !slot?.classList.contains('is-away') && bounds.bottom > host.top && bounds.top < host.bottom &&
        bounds.width > 0 && bounds.height > 0);
    };
    place();
    const resize = new ResizeObserver(place);
    resize.observe(root);
    resize.observe(anchor);
    if (slot) resize.observe(slot); // Restore the scrolled crop before first paint on return.
    scroll?.addEventListener('scroll', place, { passive: true });
    document.addEventListener('visibilitychange', place);
    return () => {
      resize.disconnect();
      scroll?.removeEventListener('scroll', place);
      document.removeEventListener('visibilitychange', place);
    };
  }, [anchor]);

  useLayoutEffect(() => {
    if (target && result?.key === target.key) report(area, { id: target.settings.project!.id, ...result.status });
    return () => report(area);
  }, [area, result, target, report]);

  // A preview may use a different crop. Keep the outgoing renderer visible
  // until the incoming renderer has submitted an actual frame.
  const slots = handoff(shown, target);
  return <div ref={box} className="sl-wall-surface" aria-hidden data-render={mode} data-area={area}>
    {slots.map(slot => <Renderer key={slot.key} area={area} slot={slot} current={slot === target}
      active={active} pending={!shown && mode === 'loading'} publish={status => {
        setResult({ key: slot.key, status });
        if (status.mode === 'default') setShown(undefined);
        else if (status.mode !== 'loading') setShown(slot);
      }} />)}
  </div>;
}

function Renderer({ area, slot, current, active, pending, publish }: {
  area: WallArea; slot: Slot; current: boolean; active: boolean; pending: boolean; publish: (status: WallStatus) => void;
}) {
  const [status, setStatus] = useState<WallStatus>({ mode: 'loading' });
  const { settings } = slot;
  const preview = settings.project?.preview;
  // Callbacks only update their own keyed component. Superseded loads cannot
  // publish a late failure or a ready event into the current page.
  useLayoutEffect(() => {
    if (current) publish(status);
  }, [current, slot, status]);
  return <>
    {current && pending && preview && <div className="sl-wall-preview" style={{
      background: 'url("' + preview + '") center / ' + (settings.fit === 'fill' ? '100% 100%' : settings.fit) + ' no-repeat',
      transform: 'translate(' + settings.x + '%, ' + settings.y + '%) scale(' + settings.zoom + ')',
    }} />}
    <WallpaperView area={area} settings={settings} active={current && active} onStatus={setStatus} />
  </>;
}
