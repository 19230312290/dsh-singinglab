import { afterEach, expect, it, vi } from 'vitest';
import { editorRelearnRequest, editorVersion, openEditorVersion } from '../src/ui/Editor';
import type { SongSummary } from '../src/ui/api';
import * as engine from '../src/ui/engine';

const first: SongSummary = {
  id: 'BV1abc234567-p12-v11111111111111111111', bvid: 'BV1abc234567', page: 12,
  voice: '同名角色', voiceId: 'modelA', title: '同一首歌', artist: '歌手', who: '翻唱者',
  durationSec: 90, keyShift: 1, hasLyrics: false, learnedAt: 1, vocalRoute: 'acapella',
};
const second = { ...first, id: first.id.replace(/1{20}$/, '2'.repeat(20)), voiceId: 'modelB' };

afterEach(() => { vi.restoreAllMocks(); });

it('opens an existing take only for the exact video, part and model, ignoring display names', () => {
  const others = [first, { ...second, bvid: 'BV2abc234567' }, { ...second, page: 1 },
    { ...second, voiceId: undefined }];
  expect(editorVersion(others, first, 'modelB')).toBeUndefined();
  expect(editorVersion([...others, second], first, 'modelB')).toBe(second);
  expect(editorVersion([second], { ...first, page: undefined }, 'modelB')).toBe(second);
  expect(editorVersion([second], { ...first, bvid: null }, 'modelB')).toBeUndefined();
});

it('requests missing stems for the same part, model and take and preserves a cappella routing', () => {
  expect(editorRelearnRequest(first)).toEqual({
    bvid: first.bvid, page: 12, voiceId: 'modelA', targetId: first.id, title: first.title,
    artist: first.artist, autoplay: false, relearn: true, sourceMode: 'acapella',
  });
  const old = { ...first, id: 'BV1abc234567-p12', vocalRoute: undefined };
  expect(editorRelearnRequest(old)).toMatchObject({ targetId: old.id, voiceId: 'modelA', page: 12, sourceMode: 'auto' });
});

it('never falls back to the default model or part for ambiguous legacy copies', () => {
  for (const patch of [{ bvid: null }, { page: 1 }, { page: 0 }, { page: undefined },
    { voiceId: undefined }, { voiceId: '' }, { id: 'copy-123' }, { id: 'BV1abc234567-p12-vbad' }]) {
    expect(editorRelearnRequest({ ...first, ...patch })).toBeNull();
  }
});

it('switches player and editor together without duplicating a queued take or stealing a later edit', () => {
  const state = { editing: first.id, current: first, queue: ['before', first.id, 'after'], index: 1 };
  const mock = { state, time: 31.5, playSong: vi.fn(), seek: vi.fn(), openEditor: vi.fn() };
  vi.spyOn(engine, 'getEngine').mockReturnValue(mock as unknown as engine.Engine);
  openEditorVersion(first.id, second.id);
  expect(mock.playSong).toHaveBeenCalledWith(second.id, ['before', first.id, second.id, 'after']);
  expect(mock.seek).toHaveBeenCalledWith(31.5);
  expect(mock.openEditor).toHaveBeenCalledWith(second.id);
  expect(mock.openEditor.mock.invocationCallOrder[0]).toBeGreaterThan(mock.playSong.mock.invocationCallOrder[0]);
  state.queue.push(second.id);
  openEditorVersion(first.id, second.id);
  expect(mock.playSong).toHaveBeenLastCalledWith(second.id, state.queue);
  state.editing = 'different-version';
  openEditorVersion(first.id, second.id);
  expect(mock.openEditor).toHaveBeenCalledTimes(2);
  expect(mock.playSong).toHaveBeenCalledTimes(2);
});
