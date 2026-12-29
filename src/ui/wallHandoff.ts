import type { WallCatalogue, WallChoice, WallSettings, WallStatus } from './wallSettings';

export type ScanState = WallCatalogue & { busy?: boolean; revision: number };
export type Report = WallStatus & { id: string };
export type Slot = { key: string; settings: WallSettings };

// Only a completed scan or an exhausted fallback chain can prove the project
// unavailable. Missing preferences or a running scan are not default choices.
export function needsWall(loading: boolean, choice: WallChoice, scan?: ScanState, report?: Report) {
  if (loading) return true;
  if (!choice.id) return false;
  if (!scan || scan.busy) return true;
  if (!scan.items.some(p => p.id === choice.id)) return false;
  return report?.id !== choice.id || report.mode !== 'default';
}

export function wallSlot(choice: WallChoice, scan?: ScanState): Slot | undefined {
  if (!scan) return;
  const project = scan.items.find(item => item.id === choice.id);
  if (!project) return;
  // A refresh may replace a file without changing its project ID.
  const key = JSON.stringify([project.id, scan.revision, project.pkg, project.video, project.web, project.preview]);
  return { key, settings: { ...choice, project } };
}

// Keep at most the last usable renderer and one pending replacement. Returning
// to the first choice before the next frame cancels only the pending layer.
export function handoff(shown: Slot | undefined, target: Slot | undefined) {
  return [...(shown && shown.key !== target?.key ? [shown] : []), ...(target ? [target] : [])];
}
