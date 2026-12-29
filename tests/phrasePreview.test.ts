import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditWorker } from '../src/editor';
import { api } from '../src/ui/api';

afterEach(() => { vi.unstubAllGlobals(); });

describe('逐句试听', () => {
  it('下一次渲染要等到上一句读完，读失败后队列仍可用', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sl-phrase-'));
    const file = join(dir, 'phrase.wav'), script = join(dir, 'worker.cjs');
    const worker = new EditWorker(script);
    try {
      await writeFile(script, `
        require('node:readline').createInterface({input:process.stdin}).on('line', line => {
          const { id, file, label } = JSON.parse(line);
          require('node:fs').writeFileSync(file, label);
          console.log(JSON.stringify({ id, ok: true, label }));
        });
      `);
      const rt = { python: process.execPath, env: process.env };
      const preview = (label: string) => worker.call(rt, { file, label }, async reply => {
        if (label === 'fail') throw new Error('读取失败');
        await new Promise(resolve => setTimeout(resolve, 20));
        return { label: reply.label, bytes: await readFile(file, 'utf8') };
      });
      const a = preview('first'), b = preview('second');
      expect(await b).toEqual({ label: 'second', bytes: 'second' });
      expect(await a).toEqual({ label: 'first', bytes: 'first' });
      await expect(preview('fail')).rejects.toThrow('读取失败');
      expect(await preview('retry')).toEqual({ label: 'retry', bytes: 'retry' });
    } finally {
      worker.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('一条请求同时取回声音和这句的起止时间', async () => {
    const fetcher = vi.fn(async () => new Response(Uint8Array.of(10, 20), { headers: {
      'Content-Type': 'audio/wav', 'X-SingingLab-Start': '0', 'X-SingingLab-End': '3.5', 'X-SingingLab-Render-Sec': '0.8',
    } }));
    vi.stubGlobal('fetch', fetcher);
    const out = await api.editPhrase('demo', 0, 3, 'data', 0, true);
    expect(JSON.parse(fetcher.mock.calls[0][1].body).inlineAudio).toBe(true);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(out).toMatchObject({ start: 0, end: 3.5, renderSec: .8 });
    expect(new Uint8Array(out.audio!)).toEqual(Uint8Array.of(10, 20));
  });

  it('兼容旧宿主的 JSON 回复，错误或缺少时间时不播放上一句', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ ok: true, start: .2, end: 5, renderSec: 1 }))
      .mockResolvedValueOnce(Response.json({ ok: false, error: '角色不存在' }, { status: 400 }))
      .mockResolvedValueOnce(new Response('', { headers: { 'Content-Type': 'audio/wav' } })));
    const next = () => api.editPhrase('demo', 1, 4, 'data', 0, false);
    expect(await next()).toMatchObject({ start: .2, end: 5, renderSec: 1 });
    await expect(next()).rejects.toThrow('角色不存在');
    await expect(next()).rejects.toThrow(/试听/);
  });
});
