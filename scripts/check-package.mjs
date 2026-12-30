// Check the npm pack manifest without producing or publishing an archive.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const [pack] = JSON.parse(execFileSync(process.execPath, [
  process.env.npm_execpath, 'pack', '--dry-run', '--json', '--ignore-scripts',
], { cwd, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }));
const files = new Set(pack.files.map(f => f.path));
const required = [
  'lib/index.js', 'lib/agent.js', 'lib/client.js', 'package.json', 'cordis.patch.yml',
  'assets/catalog.json', 'assets/sing/edit_worker.py', 'assets/sing/phrase_voice.py',
  'lib/wall-scene.js', 'docs/wallpaper-licenses.md', 'docs/collections.md', 'docs/wallpapers.md',
  '.github/media/first-snow.gif', '.github/media/first-snow.png', 'CHANGELOG.md',
  'engine/requirements.txt', 'engine/NOTICE.md', 'engine/applio/LICENSE', 'engine/msst/LICENSE',
  'README.md', 'LICENSE', 'docs/guide.md', 'docs/vocal-editor.md', 'docs/first-snow.csv',
];
const missing = required.filter(file => !files.has(file));
const privateFiles = [...files].filter(f =>
  /(^|\/)(__pycache__|\.env(?:\..*)?|\.dsh|songs|voices|local-data|\.venv)(\/|$)/i.test(f) ||
  /\.(py[co]|pth|ckpt|onnx|safetensors|index|npy|flac|wav|mp3|mp4|m4a|mkv|aac|ogg|tgz|pem|key|bcc|lrc|srt|vtt|zip)$/i.test(f) ||
  (/\.csv$/i.test(f) && f !== 'docs/first-snow.csv'));
if (pkg.name !== 'dsh-singinglab' || pkg.version !== pack.version || missing.length || privateFiles.length) {
  console.error({ name: pkg.name, version: pack.version, missing, privateFiles });
  process.exitCode = 1;
} else {
  console.log('Package check passed', pack.filename, files.size, 'files');
}
