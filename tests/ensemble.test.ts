import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { describeSong, outputs, verifyOutput, Ensemble } from '../src/ensemble';

let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'sl bridge-')));
  await mkdir(join(root, 'edit'));
  for (const f of ['inst.wav', 'dry.flac']) await writeFile(join(root, 'edit', f), f);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
const name = 'SingingLab-20260528-091211-abcdef12';
const hash = createHash('sha256').update('audio').digest('hex');
const project = 'a'.repeat(32);
async function setup() {
  const song = await describeSong('one', '同名', root, root);
  const folder = join(song.folder, 'exports', name);
  await mkdir(folder, { recursive: true });
  const media = { voice: { sha256: hash }, backing: { sha256: hash } };
  await writeFile(join(song.folder, 'binding.json'), JSON.stringify({ project, song: song.id,
    sources: song.sources, identity: hash, media: { voice: hash, backing: hash } }));
  await writeFile(join(song.folder, 'identity'), hash);
  await writeFile(join(song.folder, 'project.json'), JSON.stringify({ id: project, media }));
  const manifest = { project_id: project, source_sha256: { voice: hash, backing: hash }, mix: 'mix.wav',
    sha256: { 'mix.wav': hash }, frames: 16000, rate: 16000 };
  await writeFile(join(folder, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(join(folder, 'mix.wav'), 'audio');
  return { song, folder, manifest };
}

it('only links a checked, explicitly selected output from this song and project', async () => {
  const { song, folder, manifest } = await setup();
  expect((await outputs(song)).linked).toBe('');
  expect((await outputs(await describeSong('two', '同名', root, root))).exists).toBe(false);
  await expect(verifyOutput(song, '../' + name, hash, true)).rejects.toThrow();
  await verifyOutput(song, name, hash, true);
  expect((await outputs(song)).linked).toBe(name);
  const selected = join(song.folder, 'selected.json'), before = await readFile(selected, 'utf8');
  await writeFile(join(folder, 'mix.wav'), 'wrong');
  await expect(verifyOutput(song, name, hash, true)).rejects.toThrow(/改变/);
  await writeFile(join(folder, 'manifest.json'), JSON.stringify({ ...manifest, project_id: 'b'.repeat(32) }));
  expect(await outputs(song)).toMatchObject({ skipped: 2, results: [], linked: '' });
  expect(await readFile(selected, 'utf8')).toBe(before);
});

it('does not list or publish results if the project identity is corrupt', async () => {
  const { song } = await setup();
  await writeFile(join(song.folder, 'identity'), '1'.repeat(64));
  await expect(outputs(song)).rejects.toThrow(/绑定/);
  await expect(verifyOutput(song, name, hash, true)).rejects.toThrow(/绑定/);
});

it('rejects a changed source even with the same title, version ID and filename', async () => {
  await setup();
  await writeFile(join(root, 'edit/dry.flac'), 'new');
  await expect(outputs(await describeSong('one', '同名', root, root))).rejects.toThrow(/不匹配/);
  await expect(describeSong('../one', '同名', root, root)).rejects.toThrow();
});

it('rejects foreign origins and shutdown launches before inspecting the library', async () => {
  const dirOf = vi.fn();
  const endpoint = new Ensemble(root, '', { dirOf }, vi.fn(), vi.fn());
  const request = (site: string) => new Request('http://localhost/ensemble', { method: 'POST',
    headers: { 'sec-fetch-site': site, 'content-type': 'application/json' },
    body: JSON.stringify({ op: 'open', id: 'one' }) });
  expect((await endpoint.handle(request('cross-site'))).status).toBe(403);
  endpoint.close();
  expect((await endpoint.handle(request('same-origin'))).status).toBe(409);
  expect(dirOf).not.toHaveBeenCalled();
});
