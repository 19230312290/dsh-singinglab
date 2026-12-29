import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './icons';
import { WallpaperView } from './WallpaperView';
import { WallPanel } from './WallPanel';
import { wallStyle } from './wallStyle';
import { areas, decodeWalls, preferences, scanWalls, type WallArea, type WallCatalogue,
  type WallChoice, type WallPair, type WallStatus } from './wallSettings';

type Scan = WallCatalogue & { busy?: boolean; error?: string; revision: number };
type Edit = { area: WallArea; draft: WallPair };
type Report = WallStatus & { id: string };
interface Context {
  loading: boolean;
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
  return <Walls.Provider value={{ pair, visible, scans, open, report, reports, loading: revision === undefined && !failure }}>
    <style>{wallStyle}</style>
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

export function WallSurface({ area }: { area: WallArea }) {
  const { pair, visible, scans, report } = useWalls();
  const choice = pair[area];
  const scan = scans.get(choice.dir);
  const project = choice.id ? scan?.items.find(x => x.id === choice.id) : undefined;
  if (!project || visible !== area) return null;
  return <Layer key={project.id + ':' + scan?.revision} area={area} choice={choice} project={project} report={report} />;
}

function Layer({ area, choice, project, report }: {
  area: WallArea; choice: WallChoice; project: WallCatalogue['items'][number]; report: Context['report'];
}) {
  const box = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(false);
  const [status, setStatus] = useState<WallStatus>({ mode: 'loading' });
  const settings = useMemo(() => ({ ...choice, project }), [choice, project]);
  useEffect(() => {
    let seen = true;
    const check = () => setActive(seen && !document.hidden);
    const observer = new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; check(); });
    observer.observe(box.current!);
    document.addEventListener('visibilitychange', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      observer.disconnect();
    };
  }, []);
  useEffect(() => {
    report(area, { id: project.id, ...status });
    return () => report(area);
  }, [area, project.id, report, status]);
  return <div className="sl-wall-surface" ref={box} aria-hidden data-render={status.mode}>
    <WallpaperView settings={settings} active={active} onStatus={setStatus} />
  </div>;
}
