import type { SongDetail, SongSummary } from '../library';
import type { Job } from '../learner';
import type { Collections } from '../collections';

export type { Job } from '../learner';

export interface Hit { localToken?: string; parts?: { page: number; title: string; durationSec: number }[]; bvid: string; page: number; title: string; up: string; durationSec: number; views: number; cover: string; guess: string }

export type { LyricLine, Section, SongDetail, SongSummary } from '../library';
export type { EditOp, VocalEdit } from '../editor';

/** 学歌每一步的分轨：原曲 → 伴奏 / 人声（含和声）→ 主唱 / 和声 → 干声（去混响） */
export type Stem = 'orig' | 'inst' | 'vocals' | 'lead' | 'back' | 'dry';

/** 修音页要的：音高（base64 float32，10 ms 一帧）、调、做过的改动、歌词、有哪几轨 */
export interface EditData {
  supportsVersions?: boolean;
  supportsVocalEdits?: boolean;
  voices: Array<{ id: string; name: string; index: boolean }>;
  voiceId: string; voiceName?: string; voiceMissing: boolean; defaultVoice?: string;
  focusRate: number; defaultRate: number;
  id: string; title: string; artist: string; durationSec: number; frames: number;
  raw: string; plan: string | null;
  state: { autoKey: number; key: number; voiceFocus: boolean; ops: import('../editor').EditOp[] };
  lyrics: import('../library').LyricLine[];
  layers: Stem[];
  /** 这次打开后保存过：歌库里的版本换了，试听要绕过缓存 */
  savedAt?: number;
}

const BASE = '/api/dsh-singinglab';

function request(path: string, body: unknown) {
  return fetch(`${BASE}/${path}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await request(path, body);
  const out = await res.json();
  if (!out.ok) throw new Error(out.error ?? `HTTP ${res.status}`);
  return out as T;
}

export type Take = { name: string; hash: string; dry: boolean; seconds: number };
export type EnsembleList = { results: Take[]; linked: string; skipped: number; exists: boolean; running: boolean };

interface PhraseReply { start: number; end: number; renderSec: number; audio?: ArrayBuffer }

async function editPhrase(id: string, start: number, end: number, f0: string, key: number, voiceFocus: boolean,
  voiceId?: string, focusRate?: number, ops?: import('../editor').EditOp[], vocalOnly = false): Promise<PhraseReply> {
  const res = await request('edit-phrase', { id, start, end, f0, key, voiceFocus, voiceId, focusRate, ops, vocalOnly, inlineAudio: true });
  if (res.ok && res.headers.get('content-type')?.startsWith('audio/wav')) {
    const seconds = (key: string) => Number(res.headers.get('x-singinglab-' + key) || NaN);
    const from = seconds('start'), to = seconds('end'), renderSec = seconds('render-sec');
    if (![from, to, renderSec].every(Number.isFinite) || from < 0 || to <= from || renderSec < 0)
      throw new Error('缺少本次试听的时间信息，请重新试听');
    return { start: from, end: to, renderSec, audio: await res.arrayBuffer() };
  }
  // 旧版宿主只返回渲染时间，仍需单独取音。
  const out = await res.json();
  if (!out.ok) throw new Error(out.error ?? `HTTP ${res.status}`);
  return out;
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}/${path}`, { credentials: 'same-origin' });
  const body = await res.json();
  if (!body.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body as T;
}

export const api = {
  trash: (req: import('../trash').TrashRequest) => post<{ token: string }>('trash', req),
  restoreTrash: (restore: string) => post<{ token: string | null }>('trash', { restore }),
  ensembleList: (id: string, take?: Take) => post<EnsembleList>('ensemble',
    { op: take ? 'link' : 'list', id, name: take?.name, hash: take?.hash }),
  ensembleStatus: (id: string, open = false) => post<{ running: boolean; error?: string }>(
    'ensemble', { op: open ? 'open' : 'running', id }),
  ensemblePreview: async (id: string, { name, hash }: Take) => {
    const res = await request('ensemble', { op: 'preview', id, name, hash });
    if (!res.ok) throw new Error((await res.json()).error || '无法打开成品。');
    return res.blob();
  },
  library: () => get<{ ensembleEnabled?: boolean; ensembleActive?: boolean; trashToken?: string | null; songs: SongSummary[]; collections?: Collections; collectionWarning?: string; collectionLocked?: boolean }>('library'),
  saveCollections: (collections: Collections) => post<{ collections: Collections }>('collections', { collections }).then(r => r.collections),
  song: (id: string) => get<{ song: SongDetail }>(`song?id=${encodeURIComponent(id)}`).then((r) => r.song),
  locate: (id: string, source: string, action: 'reveal' | 'folder' | 'copy') =>
    post<import('../locateVersion').FileResult>('locate', { id, source, action }),
  audioUrl: (id: string) => `${BASE}/audio?id=${encodeURIComponent(id)}`,
  coverUrl: (id: string) => `${BASE}/cover?id=${encodeURIComponent(id)}`,
  search: (q: string, page = 1) => post<{ hits: Hit[]; hasMore?: boolean; received?: number }>('search', { q, page }),
  setup: () => get<{ supportsVersions?: boolean; mode: string; voices: EditData['voices']; voice: string | null; preciseSeparation: boolean; recipe: { use: { karaoke: string | null } } }>('studio'),
  learn: (req: { localToken?: string; sourceTitle?: string; bvid: string; page?: number; title: string; artist?: string; autoplay?: boolean; relearn?: boolean; targetId?: string; voiceId?: string; sourceMode?: Job['sourceMode'] }) => post<{ job: Job }>('learn', req).then((r) => r.job),
  edit: async (id: string): Promise<EditData> => {
    const res = await fetch(`${BASE}/edit?id=${encodeURIComponent(id)}`, { credentials: 'same-origin' });
    const body = await res.json();
    if (!body.ok) throw Object.assign(new Error(body.error ?? `HTTP ${res.status}`), { relearn: !!body.relearn });
    return body as EditData;
  },
  editSpecUrl: (id: string, layer: string) => `${BASE}/edit-spec?id=${encodeURIComponent(id)}&layer=${layer}`,
  editAudioUrl: (id: string, name: Stem | 'accomp' | 'phrase', key: number, voiceFocus = false) => `${BASE}/edit-audio?id=${encodeURIComponent(id)}&name=${name}&key=${key}&focus=${voiceFocus ? 1 : 0}`,
  editPhrase,
  editSave: (id: string, f0: string, key: number, ops: import('../editor').EditOp[], voiceFocus: boolean, voiceId?: string, focusRate?: number, newVersion = false) => post<{ songId?: string; sec: number; editedAt: number }>('edit-save', { id, f0, key, ops, voiceFocus, voiceId, focusRate, newVersion }),
  jobs: (after = 0) => get<{ ensembleActive?: boolean; jobs: Job[]; hiddenIds?: string[]; missing: string | null; commands: Array<{ id: number; type: 'play' | 'edited'; songId: string }> }>(`jobs?after=${after}`),
  retry: (id: string) => post<{ job: Job }>('retry', { id }).then(r => r.job),
  releaseLocal: (token: string) => post('local', { action: 'release', token }).catch(() => {}),
  beginLocal: (file: File) => post<{ token: string }>('local', { action: 'begin', name: file.name, size: file.size }).then(r => r.token),
  localChunk: async (token: string, offset: number, data: Blob, signal: AbortSignal) => {
    const res = await fetch(BASE + '/local-chunk?token=' + encodeURIComponent(token) + '&offset=' + offset, {
      method: 'POST', credentials: 'same-origin', body: data, signal,
    });
    const result = await res.json();
    if (!result.ok) throw new Error(result.error ?? '导入中断，请重试');
  },
  localProbe: (token: string) => post<{ info: import('../localSource').LocalInfo }>('local', { action: 'probe', token }).then(r => r.info),
  localSelect: (token: string, page: number) => post('local', { action: 'select', token, page }),
  localPreview: async (token: string, page: number) => {
    const res = await request('local', { action: 'preview', token, page });
    if (!res.ok) throw new Error((await res.json()).error || '读取音轨失败');
    return res.blob();
  },
  cancel: (id: string) => post<{ ok: boolean }>('cancel', { id }),
  imgUrl: (u: string) => `${BASE}/img?u=${encodeURIComponent(u)}`,
  assetUrl: (name: string) => `${BASE}/asset?name=${encodeURIComponent(name)}`,
  scene: async (theme: import('./scene').Theme) => {
    const res = await fetch(`${BASE}/asset?name=scene-${theme}.json`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json() as Promise<import('./scene').SceneSpec>;
  },
};
