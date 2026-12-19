/** 用 esbuild 将此入口打包为 Node CLI。preview 只生成清单，apply 和 undo 使用同一份清单。 */
import { readFileSync, writeFileSync } from 'node:fs';
import { applyLibrary, planLibrary, undoLibrary } from '../src/organize';

const [action, root, manifest, titles] = process.argv.slice(2);
const readJSON = (file: string) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

if (!root || !manifest || !['preview', 'apply', 'undo'].includes(action)) {
  throw new Error('用法 node organize.cjs preview|apply|undo 歌库路径 清单.json [原视频标题.json]');
}

if (action === 'preview') {
  const plan = planLibrary(root, titles ? readJSON(titles) : {});
  writeFileSync(manifest, JSON.stringify(plan, null, 2), { flag: 'wx' });
  for (const change of plan.changes) console.log(change.folder, '→', change.newFolder, '/', change.newAudio);
  console.log('计划整理', plan.changes.length, '首。清单已保存到', manifest);
} else {
  const plan = readJSON(manifest);
  if (action === 'apply') applyLibrary(root, plan);
  else undoLibrary(root, plan);
  console.log(action === 'apply' ? '已整理' : '已复原', plan.changes.length, '首。');
}
