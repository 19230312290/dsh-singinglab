import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from './icons';
import { WallStage } from './WallStage';
import { needsWall } from './wallHandoff';
import { WallPanel } from './WallPanel';
import { wallStyle } from './wallStyle';
import { areas, decodeWalls, preferences, scanWalls, type WallArea, type WallCatalogue,
  type WallPair, type WallStatus } from './wallSettings';

type Scan = WallCatalogue & { busy?: boolean; error?: string; revision: number };
type Edit = { area: WallArea; draft: WallPair };
type Report = WallStatus & { id: string };
interface Context {
  loading: boolean;
  mount: (area: WallArea, element: HTMLElement | null) => void;
  pair: WallPair;
  visible: WallArea;
  scans: Map<string, Scan>;
  open: (area: WallArea) => void;
  reports: Partial<Record<WallArea, Report>>;
  report: (area: WallArea, info?: Report) => void;
}
const Walls = createContext<Context | null>(null);
export const useWalls = () => useContext(Walls)!;

export function WallProvider({ visible, children }: { visible: WallArea; children: React.ReactNode }) {
  const [slots, setSlots] = useState<Partial<Record<WallArea, HTMLElement | null>>>({});
  const mount = useCallback((area: WallArea, element: HTMLElement | null) => {
    setSlots(prev => ({ ...prev, [area]: element }));
  }, []);
  const [saved, setSaved] = useState(() => decodeWalls(null));
  const [revision, setRevision] = useState<number>();
  const [failure, setFailure] = useState('');
  const [edit, setEdit] = useState<Edit>();
  const [scans, setScans] = useState(new Map<string, Scan>());
  const requests = useRef(new Map<string, AbortController>());
  const [reports, setReports] = useState<Partial<Record<WallArea, Report>>>({});
  const report = useCallback((area: WallArea, info?: Report) => {
    setReports(prev => ({ ...prev, [area]: info }));
  }, []);
  const scan = useCallback((dir: string) => {
    const pending = requests.current;
    pending.get(dir)?.abort();
    const ctrl = new AbortController();
    pending.set(dir, ctrl);
    setScans(old => new Map(old).set(dir, { items: [], warnings: [], revision: 0, ...old.get(dir), busy: true }));
    scanWalls(dir, ctrl.signal).then(result => {
      if (!ctrl.signal.aborted) setScans(old => new Map(old).set(dir, { ...result, revision: (old.get(dir)?.revision ?? 0) + 1 }));
    }).catch(e => {
      if (!ctrl.signal.aborted) setScans(old => new Map(old).set(dir, {
        items: [], warnings: [], revision: 0, ...old.get(dir), busy: false, error: String(e.message),
      }));
    }).finally(() => { if (pending.get(dir) === ctrl) pending.delete(dir); });
  }, []);
  useEffect(() => {
    const pending = requests.current;
    let alive = true;
    preferences().then(({ pair, revision }) => {
      if (!alive) return;
      setSaved(pair);
      setRevision(revision);
      for (const dir of new Set(areas.filter(k => pair[k].id).map(k => pair[k].dir))) scan(dir);
    }).catch(e => { if (alive) setFailure(e.message); });
    return () => { alive = false; pending.forEach(ctrl => ctrl.abort()); };
  }, []); // Opening the plugin restores saved IDs. The default theme never scans Steam.
  const pair = edit?.draft ?? saved;
  const open = (area: WallArea) => {
    if (edit || (revision === undefined && !failure)) return;
    setEdit({ area, draft: saved });
    const dir = saved[area].dir;
    if (!scans.has(dir)) scan(dir);
  };
  const close = async (apply: boolean) => {
    if (apply && edit) {
      if (revision === undefined) throw new Error('旧设置未能读取。请重新打开唱歌页面。');
      const next = await preferences(edit.draft, revision);
      setSaved(next.pair);
      setRevision(next.revision);
    }
    setEdit(undefined);
    const keep = new Set(areas.map(a => (apply ? pair : saved)[a].dir));
    for (const [dir, ctrl] of requests.current) if (!keep.has(dir)) ctrl.abort();
    setScans(old => new Map([...old].filter(([dir]) => keep.has(dir))));
  };
  return <Walls.Provider value={{ pair, visible, scans, open, report, reports, mount, loading: revision === undefined && !failure }}>
    <style>{wallStyle}</style>
    <WallStage area={visible} anchor={slots[visible]} choice={pair[visible]} scan={scans.get(pair[visible].dir)} report={report} />
    {children}
    {edit && <WallPanel failure={failure} initial={edit.area} pair={pair} scans={scans} reports={reports} visible={visible}
      update={draft => setEdit({ ...edit, draft })} close={close} scan={scan} />}
  </Walls.Provider>;
}

export function SceneButton({ area, before, disabled }: { area: WallArea; before?: () => void; disabled?: boolean }) {
  const { open, pair, scans, loading } = useWalls();
  const { dir, id } = pair[area];
  const scan = scans.get(dir);
  const missing = id && scan && !scan.busy && !scan.items.some(x => x.id === id);
  return <button type="button" className="sl-wall-open" disabled={disabled || loading} onClick={() => { before?.(); open(area); }}
    title={missing ? '找不到已选壁纸，请检查目录' : '场景设置'} aria-label="场景设置">
    <Icon name="scene" size={16} /><span>场景设置</span>{missing && <b>!</b>}
  </button>;
}

// A slot supplies geometry only. The renderer belongs to the provider, so
// changing page, song or crop never reparents a live sandboxed iframe.
export function useWallBackground(area: WallArea) {
  const { pair, scans, reports, loading } = useWalls();
  const choice = pair[area];
  return needsWall(loading, choice, scans.get(choice.dir), reports[area]);
}

export function WallSurface({ area }: { area: WallArea }) {
  const { mount, pair } = useWalls();
  const custom = useWallBackground(area);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    mount(area, ref.current);
    return () => mount(area, null);
  }, [mount, area]);
  return <div ref={ref} aria-hidden className="sl-wall-anchor" data-custom={custom || undefined}
    data-selected={!!pair[area].id || undefined} />;
}
