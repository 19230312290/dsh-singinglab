import { mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Studio } from '../src/studio';

let home: string;
let dir: string;
const dispose: Array<() => void> = [];
const readJson = async (path: string) => JSON.parse(await readFile(path, 'utf8'));

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'singinglab-settings-'));
  dir = join(home, 'dsh-singinglab');
  vi.stubEnv('DSH_HOME', home);
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('No network in studio tests'); }));
});

afterEach(async () => {
  dispose.splice(0).forEach(stop => stop());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

// A new plugin instance reads the same isolated DSH_HOME from disk.
async function start() {
  dispose.splice(0).forEach(stop => stop());
  vi.resetModules();
  const { apply } = await import('../src/index');
  const { runtime } = await import('../src/runtime');
  const routes = new Map<string, (request: Request) => Response | Promise<Response>>();
  apply({
    effect: init => dispose.push(init()),
    connection: { fetch: { register(route) {
      routes.set(route.path, route.fetch);
      return () => routes.delete(route.path);
    } } },
  });
  await runtime.ready;
  async function request(path: string, patch?: object) {
    const route = '/api/dsh-singinglab/' + path;
    const req = new Request('http://localhost' + route, patch && { method: 'POST', body: JSON.stringify(patch) });
    return (await routes.get(route)!(req)).json();
  }
  return { request, studio: runtime.studio! };
}

// Stub model availability only. The real catalog, role lookup, recipe builder and file writes run.
async function models(studio: Studio, onlyRvc = false) {
  vi.spyOn(studio.setup, 'ready').mockResolvedValue({ ok: true });
  vi.spyOn(studio.shelf, 'installed').mockImplementation(async id => !onlyRvc || id === 'rvc-base');
  await mkdir(studio.shelf.path('rvc-base'), { recursive: true });
  for (const file of Object.keys(studio.shelf.model('rvc-base')!.place!)) {
    await writeFile(studio.shelf.path('rvc-base', file), 'stub');
  }
}

describe('settings and queued songs', () => {
  it('keeps a selected voice whose Windows metadata starts with a BOM even when a newer voice exists', async () => {
    const { request, studio } = await start();
    await studio.voices.put('v5', '角色.pth', 'model', Buffer.from('a'));
    await studio.voices.put('other', '其他.pth', 'model', Buffer.from('b'));
    const meta = join(dir, 'voices', 'v5', 'voice.json');
    await writeFile(meta, '\uFEFF' + JSON.stringify({ name: '角色 v5', addedAt: 1 }));
    await studio.useVoice('v5');
    expect((await request('studio')).voice).toEqual('v5');
    expect(await studio.take('auto')).toMatchObject({ voice: 'v5', voiceName: '角色 v5' });
    await studio.voices.rename('v5', '新名字');
    expect((await studio.voices.get('v5'))?.name).toBe('新名字');
  });

  it('defaults to precise separation, then remembers both explicit states on restart', async () => {
    const initial = await start();
    expect((await initial.request('studio')).preciseSeparation).toBe(true);
    const off = await initial.request('settings', { preciseSeparation: false });
    expect(off).toMatchObject({ ok: true, dataDir: dir, settings: { preciseSeparation: false } });
    const reopened = await start();
    expect((await reopened.request('studio')).preciseSeparation).toBe(false);
    await Promise.all([
      reopened.request('settings', { preciseSeparation: true }),
      reopened.request('settings', { voiceFocus: false }),
    ]);
    expect(await (await start()).request('studio')).toMatchObject({ preciseSeparation: true, voiceFocus: false });
  });

  it('does not publish a failed save and still accepts the next change', async () => {
    const { request } = await start();
    // A directory at the destination forces the atomic rename to fail, even with elevated permissions.
    const path = join(dir, 'settings.json');
    await mkdir(path);
    expect(await request('settings', { preciseSeparation: false })).toMatchObject({ ok: false });
    expect((await request('studio')).preciseSeparation).toBe(true);
    await rmdir(path);
    expect((await request('settings', { preciseSeparation: false })).ok).toBe(true);
    expect((await readJson(path)).preciseSeparation).toBe(false);
  });

  it('renders from the serialized choice even after changing the default role, strength and recipe', async () => {
    const { request, studio } = await start();
    const a = await studio.voices.put('role-a', '甲.pth', 'model', Buffer.from('a'));
    const b = await studio.voices.put('role-b', '乙.pth', 'model', Buffer.from('b'));
    await studio.voices.put(b, '乙.index', 'index', Buffer.from('index'));
    await studio.useVoice(b);
    expect(await studio.take('mix', a)).toMatchObject({ voice: a, voiceName: '甲' });
    expect((await request('studio')).voice).toBe(b);
    const queued = await studio.take('mix');
    expect(queued).toMatchObject({ voice: b, voiceName: '乙', sourceMode: 'mix', preciseSeparation: true });
    await studio.useVoice(a);
    await request('settings', { voiceFocus: false, focusRate: .95, preciseSeparation: false, recipe: { id: 'fast' } });
    const restarted = (await start()).studio;
    await models(restarted);
    const plan = await restarted.plan(join(dir, 'queued'), JSON.parse(JSON.stringify(queued)));
    const cfg = await readJson(plan.config);
    expect(cfg).toMatchObject({
      voice: '乙', voiceId: b, rvcModel: join(dir, 'voices', b, 'model.pth'), rvcIndex: join(dir, 'voices', b, 'model.index'),
      recipe: 'recommended', voiceFocus: true, focusRate: queued!.focusRate, preciseSeparation: true, sourceMode: 'mix',
      separator: { checkpoint: expect.any(String) }, karaoke: { checkpoint: expect.any(String) },
    });
    const next = await restarted.plan(join(dir, 'next'), await restarted.take('auto'));
    expect(await readJson(next.config)).toMatchObject({ voiceId: a, recipe: 'fast', voiceFocus: false, preciseSeparation: false });
  });

  it('never falls back to another role when the chosen model is missing', async () => {
    const { studio, request } = await start();
    await studio.voices.put('role-a', '甲.pth', 'model', Buffer.from('a'));
    const b = await studio.voices.put('role-b', '乙.pth', 'model', Buffer.from('b'));
    const queued = await studio.take('auto', b);
    await studio.voices.remove(b);
    expect(await request('voice-use', { id: b })).toMatchObject({ ok: false });
    await expect(studio.take('mix', b)).rejects.toThrow();
    await expect(studio.plan(join(dir, 'missing'), queued)).rejects.toThrow();
  });

  it('can use a dry vocal with RVC alone while a mix still requires separation models', async () => {
    const { studio } = await start();
    await models(studio, true);
    await studio.voices.put('role-a', '甲.pth', 'model', Buffer.from('a'));
    const dry = await studio.take('acapella');
    expect(await studio.check(dry)).toBeNull();
    const cfg = await readJson((await studio.plan(join(dir, 'dry'), dry)).config);
    expect(cfg).toMatchObject({ sourceMode: 'acapella', preciseSeparation: false, voiceId: 'role-a' });
    for (const key of ['separator', 'karaoke', 'dereverb', 'whisperModel']) expect(cfg).not.toHaveProperty(key);
    const mixed = await studio.take('mix');
    expect((await studio.needs(mixed)).map(n => n.id)).toContain(studio.recipe().use.separate);
    await expect(studio.plan(join(dir, 'mixed'), mixed)).rejects.toThrow();
  });
});
