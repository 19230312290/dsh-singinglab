/**
 * dsh-singinglab 宿主端：歌库、音频、封面的路由。网页端（client.tsx）是播放器。
 *
 *   GET  /api/dsh-singinglab/library          歌库列表（摘要，新学的在前）
 *   GET  /api/dsh-singinglab/song?id=…        一首歌：歌词（逐字时间）、节拍、段落
 *   GET  /api/dsh-singinglab/audio?id=…       她唱的混音 mix.mp3，支持 Range（拖进度条）
 *   GET  /api/dsh-singinglab/cover?id=…       封面（B 站视频封面，第一次取时缓存到本地）
 *   GET  /api/dsh-singinglab/settings         设置；POST 同路径改设置
 *   POST /api/dsh-singinglab/search  {q}      在 B 站搜视频（q 是 BV 号或链接时直接给那个视频）
 *   POST /api/dsh-singinglab/learn   {bvid, page?, title, artist?, autoplay?, relearn?}   学一首（排队）；relearn = 会唱也重学
 *   GET  /api/dsh-singinglab/jobs             学歌进度：正在学的、排队的、最近学完的
 *   POST /api/dsh-singinglab/cancel  {id}     取消一首
 *   GET  /api/dsh-singinglab/studio           学歌准备好了没有、缺什么、环境/模型/声音/配方的状态
 *   POST /api/dsh-singinglab/prepare          一键准备：装环境、下当前配方要的模型（后台做，进度看 studio）
 *   POST /api/dsh-singinglab/recipe  {id, custom?}   换配方
 *   POST /api/dsh-singinglab/model   {id}     下一个模型
 *   POST /api/dsh-singinglab/import  {dirs}   从电脑里已有的文件导入模型
 *   POST /api/dsh-singinglab/voice?kind=model|index&name=…&id=…   上传声音文件（请求体就是文件）
 *   POST /api/dsh-singinglab/voice-import {path, name?}   从电脑上的路径导入声音
 *   POST /api/dsh-singinglab/voice-use {id} / voice-remove {id} / voice-rename {id, name}
 *
 * 修音页（一首歌学的时候留下了 edit/ 才能修，见 editor.ts）：
 *   GET  /api/dsh-singinglab/edit?id=…                 音高（测到的 raw、自动修过的 plan，base64 float32，10 ms 一帧）、调、做过的改动、歌词
 *   GET  /api/dsh-singinglab/edit-spec?id=…&layer=…    频谱图 PNG，学歌每一步的分轨：orig 原曲 / inst 伴奏 / vocals 人声（含和声）/ lead 主唱 / back 和声 / dry 干声
 *   GET  /api/dsh-singinglab/edit-audio?id=…&name=…    上面这些分轨的音频；accomp 伴奏 + 和声（&key= 移到这个调）；phrase 刚渲染的那一句
 *   POST /api/dsh-singinglab/edit-phrase {id, start, end, f0, key, ops?, vocalOnly?}   按分句角色和局部设置渲染，可只听人声
 *   POST /api/dsh-singinglab/edit-save   {id, f0, key, ops}           整首重新转、重新混音，换掉 mix.mp3
 *
 * 数据目录：DSH_HOME/dsh-singinglab。歌库目录默认是其中的 songs，设置里可以再加别的目录（只读）。
 */

import { createHash } from 'node:crypto';
import { decodeLyrics, LYRICS_BYTES, parseLyrics } from './lyricsText';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { registerWallpapers } from './wallpaper';
import { registerWallPrefs } from './wallPrefs';
import { Bili, BiliError, lookupBili } from './bili';
import { videoSource } from './videoSource';
import { Covers } from './covers';
import { EditWorker, b64, checkPitch, editDir, hasEdit, readEditState, readEditTracks, type EditOp } from './editor';
import { LocalAudio } from './localAudio';
import { isLocalSource } from './localSource';
import { Learner } from './learner';
import type { RecipeChoice } from './recipe';
import { loadCatalog } from './shelf';
import { sourceMode, Studio } from './studio';
import { pushCommand, runtime, setStarted } from './runtime';
import { compose } from './pitch';
import { Library, validId } from './library';
import { locateVersion } from './locateVersion';
import { Ensemble } from './ensemble';
import { registerLyricsImport } from './lyricsImport';
import { Trash } from './trash';
import { collectionStore } from './collectionStore';
import { saveAsVersion } from './editVersion';
import { checkEditOps, checkVoiceId, EditInputError, resolveVocalEdits } from './vocalEdits';

export const name = 'dsh-singinglab';
export const inject = ['connection'];

interface HostContext {
  effect(effect: () => () => void, label?: string): unknown;
  connection: { fetch: { register(route: { path: string; methods: string[]; requestBody: 'buffered'; fetch: (request: Request) => Response | Promise<Response> }): () => void } };
}

export interface Settings {
  /** 额外的歌库目录（只读），排在自己的 songs 后面 */
  libraries: string[];
  /** 学歌：装好 librosa、torch 的 Python */
  python: string;
  /** 学歌：sing.json（分离、拆主唱、去混响、RVC、whisper 模型的路径） */
  config: string;
  /** 学歌放到另一台机器：user@host:port；空 = 在本机学 */
  remote: string;
  /** 最长学几秒的歌 */
  maxSec: number;
  /** 学好的歌放哪（空 = <数据目录>/songs）。学歌程序在 Windows、DSH 在 WSL 时要放在两边都读得到的盘上 */
  songsDir: string;
  /** 学歌配方（默认「推荐」） */
  recipe: RecipeChoice;
  /** 用哪个声音（空 = 最新导入的那个） */
  voice: string | null;
  voiceFocus: boolean;
  focusRate: number;
  preciseSeparation: boolean;
  /** 模型镜像（我们在 ModelScope 上的），空 = 用目录里写的 */
  mirror: string;
}

const DEFAULTS: Settings = { libraries: [], python: '', config: '', remote: '', maxSec: 600, songsDir: '', recipe: { id: 'recommended' }, voice: null, voiceFocus: true, focusRate: 0.85, preciseSeparation: true, mirror: '' };

const dataDir = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'dsh-singinglab');
/** lib/index.js 旁边的 ../assets */
const assetsDir = fileURLToPath(new URL('../assets/', import.meta.url));
/** 学歌引擎（Applio / MSST 的推理代码）：lib/index.js 旁边的 ../engine */
const engineDir = fileURLToPath(new URL('../engine/', import.meta.url));
const ASSET_TYPES: Record<string, string> = {
  '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
};
const settingsFile = join(dataDir, 'settings.json');

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

function normalize(raw: any): Settings {
  const str = (v: unknown, d: string) => (typeof v === 'string' ? v.trim() : d);
  return {
    libraries: Array.isArray(raw?.libraries) ? raw.libraries.filter((d: unknown) => typeof d === 'string' && d.trim()) : DEFAULTS.libraries,
    python: str(raw?.python, DEFAULTS.python),
    config: str(raw?.config, DEFAULTS.config),
    remote: str(raw?.remote, DEFAULTS.remote),
    maxSec: Number(raw?.maxSec) > 0 ? Number(raw.maxSec) : DEFAULTS.maxSec,
    songsDir: str(raw?.songsDir, DEFAULTS.songsDir),
    recipe: raw?.recipe && typeof raw.recipe.id === 'string' ? { id: raw.recipe.id, ...(raw.recipe.custom ? { custom: raw.recipe.custom } : {}) } : DEFAULTS.recipe,
    voiceFocus: raw?.voiceFocus !== false,
    preciseSeparation: raw?.preciseSeparation !== false,
    focusRate: Number.isFinite(raw?.focusRate) ? Math.min(.95, Math.max(.75, raw.focusRate)) : DEFAULTS.focusRate,
    voice: typeof raw?.voice === 'string' && raw.voice ? raw.voice : null,
    mirror: str(raw?.mirror, DEFAULTS.mirror),
  };
}

async function readSettings(): Promise<Settings> {
  try {
    // Windows PowerShell 写的文件常带 BOM
    return normalize(JSON.parse((await readFile(settingsFile, 'utf8')).replace(/^\uFEFF/, '')));
  } catch {
    return { ...DEFAULTS };
  }
}

const songsDirOf = (s: Settings) => s.songsDir || join(dataDir, 'songs');
const libraryDirs = (s: Settings) => [songsDirOf(s), ...s.libraries];

/** 音频按 Range 回一段；浏览器拖进度条、边下边放都靠它 */
async function serveFile(request: Request, file: string, type: string, cache = 'private, max-age=3600'): Promise<Response> {
  const size = (await stat(file)).size;
  const range = request.headers.get('range')?.match(/^bytes=(\d*)-(\d*)$/);
  const base = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': cache };
  if (!range || (range[1] === '' && range[2] === '')) {
    return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, { headers: { ...base, 'content-length': String(size) } });
  }
  let start = range[1] === '' ? size - Number(range[2]) : Number(range[1]);
  let end = range[1] === '' || range[2] === '' ? size - 1 : Math.min(Number(range[2]), size - 1);
  start = Math.max(0, start);
  if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
  return new Response(Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream, {
    status: 206,
    headers: { ...base, 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${size}` },
  });
}

export function apply(ctx: HostContext): void {
  let settings: Settings = { ...DEFAULTS };
  const trash = new Trash(dataDir);
  const library = new Library(libraryDirs(settings), join(dataDir, 'local-identities'), trash.has);
  const covers = new Covers(join(dataDir, 'covers'));
  const bili = new Bili();
  const local = new LocalAudio(join(dataDir, 'local-audio'), join(dataDir, 'engine', 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'));
  ctx.effect(() => () => local.close(), 'dsh-singinglab local imports');
  let learner: Learner | null = null;
  let studio: Studio | null = null;
  // 按到达顺序合并增量。写入成功后才对外发布，磁盘失败不会把内存中的开关变成「已保存」。
  let saving = Promise.resolve();
  const save = (patch: Partial<Settings>) => {
    const operation = saving.then(async () => {
      const next = normalize({ ...settings, ...patch });
      await mkdir(dataDir, { recursive: true });
      const temp = settingsFile + '.' + process.pid + '.tmp';
      try {
        await writeFile(temp, JSON.stringify(next, null, 2));
        await rename(temp, settingsFile);
      } finally {
        await rm(temp, { force: true }).catch(() => {});
      }
      settings = next;
    });
    saving = operation.catch(() => {});
    return operation;
  };
  const ready = (async () => {
    await trash.load();
    settings = await readSettings();
    await mkdir(songsDirOf(settings), { recursive: true }).catch(() => {});
    library.setDirs(libraryDirs(settings));
    studio = new Studio(await loadCatalog(join(assetsDir, 'catalog.json')), dataDir, engineDir, () => settings, () => {}, (voice) => save({ voice }));
    const st = studio;
    learner = new Learner(bili, {
      local,
      assertWritable: trash.assertWritable,
      songsDir: songsDirOf(settings),
      stateFile: join(dataDir, 'jobs.json'),
      script: join(assetsDir, 'sing', 'prepare.py'),
      maxSec: () => settings.maxSec,
      manualPlan: () => st.manualPlan(),
      check: (take) => st.check(take),
      plan: (out, take) => st.plan(out, take),
      onChange: () => {},
    });
    Object.assign(runtime, { studio, learner, library, bili });
    setStarted();
  })();
  runtime.ready = ready;
  ctx.effect(() => () => learner?.close(), 'dsh-singinglab learner');
  const worker = new EditWorker(join(assetsDir, 'sing', 'edit_worker.py'));
  ctx.effect(() => () => worker.close(), 'dsh-singinglab edit worker');

  const route = (path: string, methods: string[], fetch: (request: Request) => Response | Promise<Response>) =>
    ctx.effect(() => ctx.connection.fetch.register({
      path, methods, requestBody: 'buffered',
      fetch: async (request) => {
        await ready;
        try {
          if (/\/(edit(?:-.*)?|learn|collections|lyrics(?:-.*)?|local-.*|settings)$/.test(path) &&
            (request.method === 'POST' || path.includes('/edit'))) return await trash.protect(async () => fetch(request));
          return await fetch(request);
        } catch (err) {
          return json({ ok: false, error: (err as Error).message }, err instanceof EditInputError ? 400 : 500);
        }
      },
    }), `dsh-singinglab ${path}`);
  const idOf = (request: Request) => new URL(request.url).searchParams.get('id');

  registerWallpapers(route, fileURLToPath(new URL('./wall-scene.js', import.meta.url)));
  registerWallPrefs(route, dataDir);
  const lyrics = registerLyricsImport(route, dataDir, library);
  // Opt in only from an isolated, local Windows test profile.
  const ensemble = process.platform === 'win32' && process.env.SINGINGLAB_ENSEMBLE === '1' &&
    process.env.DSH_HOME && resolve(process.env.DSH_HOME).toLowerCase() !== resolve(homedir(), '.dsh').toLowerCase()
    ? new Ensemble(join(dataDir, 'ensemble'), join(assetsDir, 'sing', 'ensemble_bridge.py'),
      library, id => lyrics.detail(id), serveFile) : undefined;
  if (ensemble) {
    route('/api/dsh-singinglab/ensemble', ['POST'], request => ensemble.handle(request));
    ctx.effect(() => () => ensemble.close(), 'dsh-singinglab ensemble');
  }
  const collections = collectionStore(dataDir);
  route('/api/dsh-singinglab/library', ['GET'], async () => {
    const [songs, snapshot] = await Promise.all([lyrics.list(), collections.load()]);
    return json({ ok: true, ensembleEnabled: ensemble && true, ensembleActive: ensemble?.active, songs, ...snapshot, trashToken: trash.latest,
      ...(trash.warning && { collectionLocked: true, collectionWarning: trash.warning }) });
  });
  route('/api/dsh-singinglab/trash', ['POST'], async request => {
    const site = request.headers.get('sec-fetch-site');
    if ((site && site !== 'same-origin') || !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? ''))
      return json({ ok: false, error: '请从歌库打开回收站' }, 403);
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') return json({ ok: false, error: '请重新选择歌曲' }, 400);
    const result = await trash.change(body, library, collections.load, () => learner!.jobs);
    return json({ ok: true, ...result });
  });
  route('/api/dsh-singinglab/collections', ['POST'], async request => {
    if (request.headers.get('sec-fetch-site') === 'cross-site' ||
      !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? ''))
      return json({ ok: false, error: '请在歌库页面保存整理记录' }, 403);
    const body = await request.json().catch(() => null);
    try {
      return json({ ok: true, collections: await collections.save(body?.collections) });
    } catch (err) {
      return json({ ok: false, error: (err as Error).message }, 400);
    }
  });

  route('/api/dsh-singinglab/song', ['GET'], async (request) => {
    const id = idOf(request);
    if (!validId(id)) return json({ ok: false, error: 'bad id' }, 400);
    const song = await lyrics.detail(id);
    return song ? json({ ok: true, song }) : json({ ok: false, error: '歌库里没有这首' }, 404);
  });

  route('/api/dsh-singinglab/locate', ['POST'], request => locateVersion(request, library));

  route('/api/dsh-singinglab/audio', ['GET'], async (request) => {
    const id = idOf(request);
    if (!validId(id)) return json({ ok: false, error: 'bad id' }, 400);
    const file = await library.audioPath(id);
    // 修音保存后 mix.mp3 会换：不让浏览器拿旧的缓存
    return file ? serveFile(request, file, 'audio/mpeg', 'no-cache') : json({ ok: false, error: '没有音频' }, 404);
  });

  // ── 修音页 ──
  // 按未编辑的基频匹配本机时间稿，同源的不同角色共用。只读，不改播放页或歌曲原始歌词。
  async function localCues(raw: Float32Array, seconds: number) {
    const key = createHash('sha256').update(raw).digest('hex');
    const path = join(dataDir, 'edit-cues', key + '.bcc');
    try {
      const entry = await stat(path);
      if (!entry.isFile() || entry.size > LYRICS_BYTES) return [];
      return parseLyrics(decodeLyrics(await readFile(path)), seconds).lines;
    } catch { return []; } // 缺失或格式错误时按实际发声自动分句。
  }
  /** 能修的歌：在自己的歌库目录里（别的目录只读），学的时候留下了 edit/ */
  const editable = async (id: string | null) => {
    if (!validId(id)) throw new Error('bad id');
    const dir = await library.dirOf(id);
    if (!dir) throw new Error('歌库里没有这首');
    if (dirname(resolve(dir)) !== resolve(songsDirOf(settings))) throw new Error('这首在只读的歌库目录里，修不了');
    if (!(await hasEdit(dir))) throw Object.assign(new Error('这首是以前学的，没留下修音要用的分轨：重学一遍就能修'), { relearn: true });
    return { dir, edit: editDir(dir), rt: await studio!.editRuntime(dir) };
  };
  const f0In = (s: unknown) => (typeof s === 'string' && s.length < 4_000_000 ? s : null);
  /** 音高已由网页合成；逐句人声只接收可撤销的参数记录，路径和模型由本机声音库决定。 */
  type EditRequest = { id?: string; f0?: string; key?: number; ops?: EditOp[]; voiceFocus?: boolean; voiceId?: string; focusRate?: number };
  const editVoices = async (body: EditRequest, managed: boolean, ops: EditOp[], frames: number, preview?: { start: number; end: number }) => {
    if ('override' in body || 'vocalEdits' in body || 'rvcModel' in body || 'rvcIndex' in body)
      throw new EditInputError('修音不能直接指定声音模型路径，请从声音库选择角色');
    checkVoiceId(body.voiceId);
    checkEditOps(ops, frames);
    // 保留绝对帧，前后各 0.6 秒与 Python 的 PAD 保持一致。别处失效的角色不阻塞这一句的试听。
    const edits = resolveVocalEdits(ops, frames).filter(e => !preview ||
      (e.b > Math.floor((preview.start - .6) * 100) && e.a < Math.ceil((preview.end + .6) * 100)));
    const needsVoices = !!body.voiceId || edits.some(e => !!e.voiceId);
    if (needsVoices && !managed) throw new EditInputError('手动模式不能在修音页更换模型');
    const voices = new Map((needsVoices ? await studio!.voices.list() : []).map(v => [v.id, v]));
    const rate = body.focusRate;
    const getVoice = (id: string, start?: number) => {
      const v = voices.get(id);
      if (!v) throw new EditInputError((start === undefined ? '整首' : (start / 100).toFixed(2) + ' 秒') + '选中的角色已移除，请重新选择');
      return { voice: v.name, voiceId: v.id, rvcModel: v.model, rvcIndex: v.index ?? '', indexRate: v.indexRate ?? .3,
        focusRate: typeof rate === 'number' && rate >= .75 && rate <= .95 ? rate : settings.focusRate };
    };
    return {
      override: body.voiceId ? getVoice(body.voiceId) : undefined,
      vocalEdits: edits.map(({ kind, ...e }) => e.voiceId ? { ...e, override: getVoice(e.voiceId, e.a) } : e),
    };
  };
  const framesOf = (f0: string) => {
    const buf = Buffer.from(f0, 'base64');
    if (!buf.length || buf.length % 4 !== 0) throw new EditInputError('音高数据不完整，请重新打开修音页');
    return checkPitch(new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4)).length;
  };
  /** 学歌每一步的分轨（按流水线的顺序）；以前学的歌可能只有其中几轨 */
  const STEMS: Array<[string, string, string]> = [
    ['orig', 'orig.mp3', 'audio/mpeg'], ['inst', 'inst.mp3', 'audio/mpeg'], ['vocals', 'vocals.mp3', 'audio/mpeg'],
    ['lead', 'lead.mp3', 'audio/mpeg'], ['back', 'back.mp3', 'audio/mpeg'], ['dry', 'dry.flac', 'audio/flac'],
  ];
  const stemsIn = async (edit: string) => (await Promise.all(STEMS.map(async ([k, f]) => ((await stat(join(edit, f)).then(() => true, () => false)) ? k : null)))).filter((k): k is string => !!k);

  // 大肥鱼修音用：和修音页同一份数据、同一个常驻进程
  runtime.pitch = {
    async open(id) {
      const { dir } = await editable(id);
      const [{ raw, plan, state }, song] = await Promise.all([readEditTracks(dir), lyrics.detail(id)]);
      if (!song) throw new Error('这首的音高读不到');
      return { song, raw, plan, state };
    },
    save: (id, ops, key) => trash.protect(async () => {
      const { dir, edit, rt } = await editable(id);
      const { raw, plan, state } = await readEditTracks(dir);
      const k = Math.max(-24, Math.min(24, Math.round(key)));
      const { vocalEdits } = await editVoices({ focusRate: rt.focusRate }, rt.managed, ops, (plan ?? raw).length);
      await library.rememberLocalId(id, dir);
      const out = await worker.call(rt, { cmd: 'saveEdit', dir: edit, cfg: rt.cfg, f0: b64(checkPitch(compose(raw, plan, ops))),
        editState: { ...state, key: k, ops }, vocalEdits });
      pushCommand({ type: 'edited', songId: id });
      return { sec: out.sec };
    }),
  };

  route('/api/dsh-singinglab/edit', ['GET'], async (request) => {
    const id = idOf(request);
    try {
      const { dir, edit, rt } = await editable(id);
      // 未拆和声的旧歌可能还没有 raw.npy，由 info 在首次打开时补测。
      const info = await worker.call(rt, { cmd: 'info', dir: edit, cfg: rt.cfg });
      const [{ raw, plan, state }, song] = await Promise.all([readEditTracks(dir), lyrics.detail(id!)]);
      // 后台先把声音模型、移好调的伴奏准备好（排在队里，第一句试听会等它）
      const voices = rt.managed ? await studio!.voices.list() : [];
      const selected = voices.find(v => v.id === song?.voiceId && v.model === rt.model)
        ?? (!song?.voiceId ? voices.find(v => v.model === rt.model) : undefined);
      const missing = rt.managed && !selected && !await stat(rt.model).then(st => st.isFile(), () => false);
      if (!missing) void worker.call(rt, { cmd: 'warm', dir: edit, cfg: rt.cfg, key: state.key, voiceFocus: state.voiceFocus }).catch(() => {});
      return json({
        voices: voices.map(({ id, name, index }) => ({ id, name, index: !!index })),
        supportsVersions: true, supportsVocalEdits: true, voiceId: selected?.id ?? '', voiceName: rt.voice, voiceMissing: missing,
        focusRate: rt.focusRate ?? .75, defaultRate: settings.focusRate, defaultVoice: settings.voice,
        ok: true, id, title: song?.title ?? id, artist: song?.artist ?? '', durationSec: info.durationSec, frames: info.frames,
        raw: b64(raw), plan: plan ? b64(plan) : null, state, lyrics: song?.lyrics?.length ? song.lyrics : await localCues(raw, info.durationSec),
        layers: await stemsIn(edit),
      });
    } catch (err) {
      return json({ ok: false, error: (err as Error).message, relearn: !!(err as { relearn?: boolean }).relearn }, 409);
    }
  });

  route('/api/dsh-singinglab/edit-spec', ['GET'], async (request) => {
    const layer = new URL(request.url).searchParams.get('layer') ?? 'vocals';
    if (!STEMS.some(([k]) => k === layer)) return json({ ok: false, error: 'bad layer' }, 400);
    const { edit, rt } = await editable(idOf(request));
    const out = await worker.call(rt, { cmd: 'spec', dir: edit, layer });
    return new Response(await readFile(out.file) as Uint8Array<ArrayBuffer>, { headers: { 'content-type': 'image/png', 'cache-control': 'private, max-age=600' } });
  });

  route('/api/dsh-singinglab/edit-audio', ['GET'], async (request) => {
    const q = new URL(request.url).searchParams;
    const { edit, rt } = await editable(idOf(request));
    const name = q.get('name');
    const stem = STEMS.find(([k]) => k === name);
    if (stem) return serveFile(request, join(edit, stem[1]), stem[2]);
    if (name === 'phrase') return serveFile(request, join(edit, 'phrase.wav'), 'audio/wav', 'no-store');
    if (name === 'accomp') {
      const out = await worker.call(rt, { cmd: 'accomp', dir: edit, voiceFocus: q.get('focus') === '1', key: Number(q.get('key')) || 0 });
      return serveFile(request, out.file, 'audio/mpeg');
    }
    return json({ ok: false, error: 'bad name' }, 400);
  });

  route('/api/dsh-singinglab/edit-phrase', ['POST'], async (request) => {
    const body = await request.json().catch(() => ({})) as EditRequest & { start?: number; end?: number; vocalOnly?: boolean; inlineAudio?: boolean };
    const { dir, edit, rt } = await editable(body.id ?? null);
    const f0 = f0In(body.f0);
    const start = Number(body.start), end = Math.min(Number(body.end), start + 60);
    if (!f0 || !Number.isFinite(start) || start < 0 || !(end > start)) return json({ ok: false, error: '要渲染哪一段？' }, 400);
    const ops = body.ops === undefined ? (await readEditState(dir)).ops : body.ops;
    const voices = await editVoices(body, rt.managed, ops, framesOf(f0), { start, end });
    return worker.call(rt, { cmd: 'phrase', dir: edit, cfg: rt.cfg, ...voices, voiceFocus: body.voiceFocus === true,
      start, end, f0, key: Number(body.key) || 0, vocalOnly: body.vocalOnly === true }, async out => {
      if (body.inlineAudio !== true)
        return json({ ok: true, start: out.start, end: out.end, renderSec: out.renderSec });
      // 旧客户端仍能读取最近一次的 phrase.wav。新客户端直接收到自己这一句的快照。
      const audio = await readFile(join(edit, 'phrase.wav'));
      return new Response(audio as Uint8Array<ArrayBuffer>, { headers: {
        'content-type': 'audio/wav', 'cache-control': 'no-store',
        'x-singinglab-start': String(out.start), 'x-singinglab-end': String(out.end),
        'x-singinglab-render-sec': String(out.renderSec),
      } });
    });
  });

  route('/api/dsh-singinglab/edit-save', ['POST'], async (request) => {
    const body = await request.json().catch(() => ({})) as EditRequest & { newVersion?: boolean };
    const { dir, rt } = await editable(body.id ?? null);
    const f0 = f0In(body.f0);
    if (!f0) return json({ ok: false, error: '没有音高' }, 400);
    const key = Math.max(-24, Math.min(24, Math.round(Number(body.key) || 0)));
    const frames = framesOf(f0);
    const state = await readEditState(dir, frames);
    const voiceFocus = typeof body.voiceFocus === 'boolean' ? body.voiceFocus : state.voiceFocus;
    const song = await library.detail(body.id!);
    if (!song) throw new Error('歌曲位置已变化，请重新打开');
    const ops = body.ops === undefined ? state.ops : body.ops;
    const { override, vocalEdits } = await editVoices(body, rt.managed, ops, frames);
    const render = async (dest: string) => {
      const cfg = dest === dir ? rt.cfg : join(dest, 'recipe.json');
      const out = await worker.call(rt, { cmd: 'saveEdit', dir: editDir(dest), cfg, override, f0,
        editState: { ...state, key, voiceFocus, ops }, vocalEdits });
      return { sec: out.sec, editedAt: out.editedAt };
    };
    if (body.newVersion && !override) throw new Error('请重新选择要新学的角色');
    if (override && (body.newVersion || override.rvcModel !== rt.model || (song.voiceId && song.voiceId !== override.voiceId))) {
      const saved = await saveAsVersion(library, song, dir, override,
        id => learner!.jobs.some(j => j.id === id && (j.state === 'queued' || j.state === 'running')), render);
      return json({ ok: true, songId: saved.id, ...saved.result });
    }
    await library.rememberLocalId(song.id, dir);
    return json({ ok: true, songId: song.id, ...await render(dir) });
  });

  route('/api/dsh-singinglab/cover', ['GET'], async (request) => {
    const id = idOf(request);
    if (!validId(id)) return json({ ok: false, error: 'bad id' }, 400);
    const song = await lyrics.detail(id);
    // 还在学的歌（歌库里还没有）也给封面：id 就是 <BV号>-p<分P>
    const bvid = song?.bvid ?? /^(BV[0-9A-Za-z]{10})-p\d+(?:-v[0-9a-f]{20})?$/.exec(id)?.[1] ?? null;
    const bytes = bvid ? await covers.get(bvid) : null;
    if (!bytes) return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });
    return new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400' } });
  });

  // 插件自带的美术（场景插画、scene.json），在包里的 assets 目录
  route('/api/dsh-singinglab/asset', ['GET'], async (request) => {
    const name = new URL(request.url).searchParams.get('name');
    if (!name || !/^[\w.-]{1,80}$/.test(name) || name.startsWith('.')) return json({ ok: false, error: 'bad name' }, 400);
    const file = join(assetsDir, name);
    if (!(await stat(file).then((s) => s.isFile(), () => false))) return json({ ok: false, error: '没有这个文件' }, 404);
    const type = ASSET_TYPES[name.slice(name.lastIndexOf('.')).toLowerCase()] ?? 'application/octet-stream';
    return new Response(await readFile(file), { headers: { 'content-type': type, 'cache-control': 'private, max-age=600' } });
  });

  route('/api/dsh-singinglab/settings', ['GET', 'POST'], async (request) => {
    if (request.method === 'POST') {
      const body = await request.json().catch(() => ({})) as Partial<Settings>;
      await save(body);
      library.setDirs(libraryDirs(settings));
    }
    return json({ ok: true, settings, dataDir, missing: await studio!.check() });
  });

  // B 站搜索结果的封面：由这边去取（只认 B 站图床），浏览器直连图床时常拿不到
  route('/api/dsh-singinglab/img', ['GET'], async (request) => {
    const u = new URL(request.url).searchParams.get('u') ?? '';
    if (!/^https:\/\/i\d\.hdslb\.com\/bfs\/[\w/.-]+\.(?:jpe?g|png|webp)$/i.test(u)) return json({ ok: false, error: 'bad url' }, 400);
    const res = await fetch(`${u}@480w_300h_1c.jpg`, { headers: { Referer: 'https://www.bilibili.com/' }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!res?.ok) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(await res.arrayBuffer()), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400' } });
  });

  route('/api/dsh-singinglab/search', ['POST'], async (request) => {
    const body = await request.json().catch(() => ({})) as { q?: string; page?: number };
    try {
      return json({ ok: true, ...await lookupBili(bili, String(body.q ?? ''), body.page) });
    } catch (err) {
      return json({ ok: false, error: err instanceof BiliError ? err.message : '暂时无法查询 B 站，请稍后重试。' }, 400);
    }
  });

  route('/api/dsh-singinglab/local-chunk', ['POST'], async request => {
    if (request.headers.get('sec-fetch-site') === 'cross-site') return json({ ok: false, error: '请从歌库导入' }, 403);
    const params = new URL(request.url).searchParams;
    local.append(params.get('token') || '', Number(params.get('offset')), new Uint8Array(await request.arrayBuffer()));
    return json({ ok: true });
  });

  route('/api/dsh-singinglab/local', ['POST'], async request => {
    if (request.headers.get('sec-fetch-site') === 'cross-site' ||
        !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) return json({ ok: false, error: '请从歌库导入' }, 403);
    const { action, token, name, size, page } = await request.json();
    switch (action) {
      case 'begin': return json({ ok: true, token: local.begin(name, size) });
      case 'probe': return json({ ok: true, info: await local.probe(token) });
      case 'preview': {
        const bytes = await local.preview(token, page);
        return new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { 'content-type': 'audio/wav', 'cache-control': 'no-store' } });
      }
      case 'select': await local.select(token, page, settings.maxSec); break;
      case 'release': local.release(token); break;
      default: return json({ ok: false, error: '请重新打开本地导入' }, 400);
    }
    return json({ ok: true });
  });

  route('/api/dsh-singinglab/retry', ['POST'], async request => {
    if (request.headers.get('sec-fetch-site') === 'cross-site') return json({ ok: false, error: '请从学歌记录重试' }, 403);
    const { id } = await request.json();
    return json({ ok: true, job: learner!.retry(id) });
  });

  route('/api/dsh-singinglab/learn', ['POST'], async (request) => {
    if (request.headers.get('sec-fetch-site') === 'cross-site') return json({ ok: false, error: '请从歌库开始学歌' }, 403);
    const body = await request.json().catch(() => ({})) as { bvid?: string; page?: number; title?: string; artist?: string; autoplay?: boolean; relearn?: boolean; targetId?: string; voiceId?: string; sourceMode?: string; localToken?: string; sourceTitle?: string };
    const bvid = String(body.bvid ?? '');
    const offline = isLocalSource(bvid);
    const ref = offline ? { bvid, page: body.page } : videoSource(bvid);
    if (!ref || !learner) return json({ ok: false, error: '请重新选择音源' }, 400);
    if (offline && (!Number.isSafeInteger(body.page) || body.page! < 1 || body.page! > 9999)) return json({ ok: false, error: '请选择音轨' }, 400);
    if (!offline && body.page !== undefined && (!Number.isSafeInteger(body.page) || body.page < 1 ||
        (ref.page !== undefined && ref.page !== body.page))) return json({ ok: false, error: '请重新确认分 P' }, 400);
    const mode = sourceMode(body.sourceMode);
    const take = await studio!.take(mode, body.voiceId, offline);
    const lack = await studio!.check(take);
    if (lack) return json({ ok: false, error: lack, needs: await studio!.needs(take) }, 409);
    if (body.relearn && !body.targetId) return json({ ok: false, error: '请在新版歌库中确认要重学的具体版本' }, 409);
    const job = learner.learn({ take, localToken: offline ? body.localToken : undefined,
      sourceTitle: offline ? String(body.sourceTitle || '').slice(0, 255) : undefined, sourceMode: body.sourceMode ? mode : undefined, bvid: ref.bvid, page: body.page ?? ref.page, title: String(body.title ?? ''), artist: body.artist, autoplay: body.autoplay !== false, relearn: body.relearn === true, targetId: body.targetId });
    return json({ ok: true, job });
  });

  route('/api/dsh-singinglab/jobs', ['GET'], async (request) => {
    // 网页带上它已经执行过的最后一条指令编号，这里只给新的（她说「放这首」）
    const after = Number(new URL(request.url).searchParams.get('after') ?? 0);
    return json({ ok: true, ensembleActive: ensemble?.active, jobs: learner?.jobs ?? [], hiddenIds: trash.hiddenIds, missing: await studio!.check(), commands: runtime.commands.filter((c) => c.id > after) });
  });

  // ── 学歌准备 ──
  route('/api/dsh-singinglab/studio', ['GET'], async () => json({ ok: true, supportsVersions: true, ...(await studio!.status()) }));

  route('/api/dsh-singinglab/prepare', ['POST'], async () => {
    void studio!.prepare();
    return json({ ok: true, started: true });
  });

  route('/api/dsh-singinglab/recipe', ['POST'], async (request) => {
    const body = await request.json().catch(() => ({})) as RecipeChoice;
    if (typeof body.id !== 'string') return json({ ok: false, error: '要哪个配方？' }, 400);
    await save({ recipe: body });
    return json({ ok: true, recipe: studio!.recipe(), needs: await studio!.needs() });
  });

  route('/api/dsh-singinglab/model', ['POST'], async (request) => {
    const body = await request.json().catch(() => ({})) as { id?: string };
    if (!body.id || !studio!.shelf.model(body.id)) return json({ ok: false, error: '货架上没有这个模型' }, 404);
    void studio!.shelf.download(body.id, studio!.mirror).catch(() => {});
    return json({ ok: true, started: true });
  });

  route('/api/dsh-singinglab/import', ['POST'], async (request) => {
    const body = await request.json().catch(() => ({})) as { dirs?: string[] };
    const dirs = (body.dirs ?? []).filter((d) => typeof d === 'string' && d.trim());
    if (!dirs.length) return json({ ok: false, error: '要从哪个文件夹导入？' }, 400);
    return json({ ok: true, imported: await studio!.shelf.importFrom(dirs) });
  });

  route('/api/dsh-singinglab/voice', ['POST'], async (request) => {
    const q = new URL(request.url).searchParams;
    const kind = q.get('kind') === 'index' ? 'index' : 'model';
    const name = (q.get('name') ?? 'voice').slice(0, 80);
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length < 1000) return json({ ok: false, error: '文件是空的' }, 400);
    const id = await studio!.voices.put(q.get('id'), name, kind, bytes);
    if (kind === 'model' && !settings.voice) await save({ voice: id });
    return json({ ok: true, id });
  });

  route('/api/dsh-singinglab/voice-import', ['POST'], async (request) => {
    const body = await request.json().catch(() => ({})) as { path?: string; name?: string };
    if (!body.path) return json({ ok: false, error: '模型文件在哪？' }, 400);
    const id = await studio!.voices.importPath(body.path, body.name);
    await studio!.useVoice(id);
    return json({ ok: true, id });
  });

  route('/api/dsh-singinglab/voice-use', ['POST'], async (request) => {
    const body = await request.json().catch(() => ({})) as { id?: string };
    await studio!.useVoice(body.id ?? '');
    return json({ ok: true, voice: settings.voice });
  });

  route('/api/dsh-singinglab/voice-remove', ['POST'], async (request) => {
    const body = await request.json().catch(() => ({})) as { id?: string };
    if (body.id) await studio!.voices.remove(body.id);
    if (settings.voice === body.id) await save({ voice: null });
    return json({ ok: true });
  });

  route('/api/dsh-singinglab/voice-rename', ['POST'], async (request) => {
    const body = await request.json().catch(() => ({})) as { id?: string; name?: string };
    if (body.id && body.name) await studio!.voices.rename(body.id, body.name);
    return json({ ok: true });
  });

  route('/api/dsh-singinglab/cancel', ['POST'], async (request) => {
    const body = await request.json().catch(() => ({})) as { id?: string };
    return json({ ok: !!learner?.cancel(String(body.id ?? '')) });
  });
}
