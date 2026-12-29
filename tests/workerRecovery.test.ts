import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EditWorker } from '../src/editor';

describe('修音进程恢复', () => {
  let dir: string, worker: EditWorker;
  const rt = { python: process.execPath, env: process.env };
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sl-worker-'));
    const script = join(dir, 'worker.cjs');
    await writeFile(script, `
      require('node:readline').createInterface({input:process.stdin}).on('line', line => {
        const { id, label } = JSON.parse(line);
        if (label === 'exit') process.exit(7);
        if (label === 'noise') console.log('null');
        setTimeout(() => console.log(JSON.stringify({ id, ok: true, label })), label === 'next' ? 80 : 0);
      });
    `);
    worker = new EditWorker(script);
  });
  afterEach(async () => {
    worker.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('找不到解释器时立即说明错误，修复路径后可以重新试听', async () => {
    const missing = { ...rt, python: join(dir, 'missing-python') };
    await expect(worker.call(missing, {})).rejects.toThrow(/启动|无法/);
    await expect(worker.call(rt, { label: 'retry' })).resolves.toMatchObject({ label: 'retry' });
  }, 4000);

  it('切换解释器后旧进程退出，不能误报新请求失败', async () => {
    const alternate = dirname(process.execPath) + sep + '.' + sep + basename(process.execPath);
    await worker.call(rt, { label: 'first' });
    await expect(worker.call({ ...rt, python: alternate }, { label: 'next' })).resolves.toMatchObject({ label: 'next' });
  });

  it('运行中意外退出只拒绝当次调用，排队的下一句重新启动', async () => {
    const broken = worker.call(rt, { label: 'exit' });
    const next = worker.call(rt, { label: 'next' });
    await expect(broken).rejects.toThrow(/7/);
    await expect(next).resolves.toMatchObject({ label: 'next' });
  });

  it('忽略非回包输出，卸载插件后排队的保存不能启动新进程', async () => {
    await expect(worker.call(rt, { label: 'noise' })).resolves.toMatchObject({ label: 'noise' });
    const pending = worker.call(rt, { label: 'next' });
    const save = worker.call(rt, { label: 'queued-save' });
    await Promise.resolve();
    worker.close();
    await Promise.all([expect(pending).rejects.toThrow(/关闭/), expect(save).rejects.toThrow(/关闭/)]);
  });
});
