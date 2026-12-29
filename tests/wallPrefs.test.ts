import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerWallPrefs } from '../src/wallPrefs';
import { decodeWalls, pickWall, prefsPath } from '../src/ui/wallSettings';

describe('wallpaper choices are private to each area and survive a new host', () => {
  let dir: string;
  let fetch: (r: Request) => Promise<Response>;
  const register = () => registerWallPrefs((_, __, handler) => { fetch = handler; }, dir);
  const request = (body?: unknown, headers = {}) => fetch(new Request('http://localhost' + prefsPath, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  }));
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'wall-prefs-')); register(); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('keeps independent crops and does not carry private author settings to a different project', () => {
    const old = decodeWalls({ hero: { id: 'a', x: -18, zoom: 1.5, muted: false, properties: { color: '#112233' } },
      player: { id: 'b', zoom: 1, x: 15 } });
    const next = pickWall(old, 'player', true, 'b', 'library');
    expect(next.hero).toMatchObject({ id: 'b', zoom: 1.5, x: -18, muted: true, properties: {} });
    expect(next.player).toMatchObject({ id: 'b', zoom: 1, x: 15 });
    expect(old.hero.id).toBe('a');
    expect(pickWall(next, 'hero', false, '', '').player).toEqual(next.player);
  });
  it('loads default without writing, ignores untrusted URLs, rejects stale writes after reopening', async () => {
    const { pair, revision } = await (await request()).json();
    expect(await readdir(dir)).toEqual([]);
    expect(pair.player.id).toBe('');
    Object.assign(pair.hero, { id: 'item', zoom: 99, muted: 'yes', project: { video: 'https://example.invalid' } });
    const r = await request({ pair, revision });
    expect(r.status).toBe(200);
    register();
    const saved = await (await request()).json();
    expect(saved.pair.hero).toMatchObject({ id: 'item', zoom: 3, muted: true });
    expect(saved.pair.hero.project).toBeUndefined();
    expect((await request({ pair, revision })).status).toBe(409);
    expect(await readdir(dir)).toEqual(['wallpapers.json']);
    expect(await (await request()).json()).toEqual(saved);
  });
  it('rejects cross-site and simple form writes, and keeps damaged settings intact', async () => {
    const pair = decodeWalls(null);
    expect((await request({ pair, revision: 0 }, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await request({ pair, revision: 0 }, { 'content-type': 'text/plain' })).status).toBe(403);
    const path = join(dir, 'wallpapers.json');
    await writeFile(path, '{bad');
    expect((await request({ pair, revision: 0 })).status).toBe(500);
    expect(await readFile(path, 'utf8')).toBe('{bad');
  });
  it('accepts at most one concurrent write with the same starting revision', async () => {
    const save = () => request({ pair: decodeWalls(null), revision: 0 });
    const replies = await Promise.all([save(), save()]);
    expect(replies.map(r => r.status).sort()).toEqual([200, 409]);
  });
});
