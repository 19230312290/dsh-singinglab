import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Library, localVersionId, versionId, type SongDetail } from './library';
import { sourceKey } from './songGroups';
import { organizeNewSong } from './organize';
import { parseVideoRef } from './bili';

const stems = new Set(['dry.flac', 'edit.json', 'raw.npy', 'plan.npy', 'orig.mp3', 'inst.mp3', 'vocals.mp3', 'lead.mp3', 'back.mp3']);
const creating = new Set<string>();

/** 只复制持久分轨，原文件与草稿不共享可写文件。原版由 Library 定位，不接受浏览器提供的路径。 */
export async function saveAsVersion<T>(
  library: Library, song: SongDetail, dir: string, voice: { voiceId: string; voice: string },
  isLearning: (id: string) => boolean, render: (draft: string) => Promise<T>,
) {
  const root = dirname(dir);
  const localOrigin = song.localOrigin ?? song.id;
  const page = song.page ?? 1;
  const id = song.bvid ? versionId(song.bvid, page, voice.voiceId) : localVersionId(localOrigin, voice.voiceId);
  const target = join(root, id);
  if (creating.has(target)) throw new Error('正在生成这个角色的版本，请稍候');
  const check = async () => {
    library.assertAvailable(id);
    const songs = await library.list();
    if (songs.some(s => s.id === id || (sourceKey(s) === sourceKey(song) && s.voiceId === voice.voiceId)))
      throw new Error('这个角色已有版本，请在歌库中打开，原版已保留');
    if (isLearning(id)) throw new Error('这个角色正在学，请稍后查看歌库');
    if (await lstat(target).then(() => true, err => { if (err.code !== 'ENOENT') throw err; return false; }))
      throw new Error('目标文件夹已存在，未覆盖任何文件');
  };
  creating.add(target);
  let draft: string | undefined;
  try {
    await check();
    const audio = await library.audioPath(song.id);
    if (!audio || dirname(audio) !== dir || !(await lstat(dir)).isDirectory() || !(await lstat(join(dir, 'edit'))).isDirectory())
      throw new Error('原版位置有变化，请重新打开');
    const original = await library.detail(song.id);
    if (!original || sourceKey(original) !== sourceKey(song) || original.voiceId !== song.voiceId)
      throw new Error('原版已变化，请重新打开');
    draft = await mkdtemp(join(root, '.version-'));
    await mkdir(join(draft, 'edit'));
    for (const name of ['recipe.json', 'song.json', 'mix.mp3']) {
      const from = name === 'mix.mp3' ? audio : join(dir, name);
      if (!(await lstat(from)).isFile()) throw new Error('分轨或配置不完整，无法另存');
      await copyFile(from, join(draft, name));
    }
    for (const file of await readdir(join(dir, 'edit'), { withFileTypes: true })) {
      if (!stems.has(file.name)) continue;
      if (!file.isFile()) throw new Error('分轨含无效文件，无法另存');
      await copyFile(join(dir, 'edit', file.name), join(draft, 'edit', file.name));
    }
    const result = await render(draft);
    const file = join(draft, 'song.json');
    const data = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
    if (song.bvid) {
      const ref = parseVideoRef(String(data.source ?? ''));
      if (ref && (ref.bvid !== song.bvid || (ref.page && ref.page !== page))) throw new Error('分轨的来源已变化');
      data.source = 'https://www.bilibili.com/video/' + song.bvid + '?p=' + page;
    } else data.localOrigin = localOrigin;
    await writeFile(file, JSON.stringify({ ...data, versionId: id, voiceId: voice.voiceId, voice: voice.voice }));
    await check();
    await rename(draft, target);
    draft = undefined;
    try { organizeNewSong(root, id); } catch { /* 成品可用，保留原目录名。 */ }
    return { id, result };
  } finally {
    creating.delete(target);
    if (draft) await rm(draft, { recursive: true, force: true });
  }
}
