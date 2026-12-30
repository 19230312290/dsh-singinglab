/**
 * 学歌工作室：把「环境」「模型货架」「声音」「配方」合在一起，对外只回答三件事：
 *   status()     现在能不能学、缺什么、每一项的状态（页面和她都看这个）
 *   prepare()    一键把缺的都补上：装环境 → 下当前配方要的模型。不用用户做任何选择
 *   plan(out)    学一首歌时用什么跑（给 Learner）
 * 手动模式（设置里填了 python 和 sing.json）给愿意折腾的人：用他自己的环境，不走这些。
 */

import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildConfig, modelsFor, resolveRecipe, type RecipeChoice } from './recipe';
import { Setup } from './setup';
import { Shelf, type Catalog } from './shelf';
import { Voices } from './voices';
import type { Plan } from './learner';

export interface StudioSettings {
  python: string;
  config: string;
  remote: string;
  recipe: RecipeChoice;
  voice: string | null;
  voiceFocus: boolean;
  focusRate: number;
  preciseSeparation: boolean;
  /** 我们自己的模型镜像（ModelScope 上），空 = 用目录里写的 */
  mirror: string;
}

export type SourceMode = 'auto' | 'mix' | 'acapella';
export interface Take {
  sourceMode: SourceMode;
  voice: string;
  voiceName: string;
  voiceFocus: boolean;
  focusRate: number;
  preciseSeparation: boolean;
  recipe: RecipeChoice;
}

export function sourceMode(value: unknown): SourceMode {
  if (value === undefined || value === 'auto') return 'auto';
  if (value === 'mix' || value === 'acapella') return value;
  throw new Error('请选择自动判断、有伴奏或纯清唱');
}

export interface Need { kind: 'env' | 'model' | 'voice'; id?: string; name: string; bytes?: number }

export class Studio {
  readonly setup: Setup;
  readonly shelf: Shelf;
  readonly voices: Voices;
  preparing = false;
  prepareError: string | null = null;

  constructor(readonly catalog: Catalog, dataDir: string, engineSrc: string, private readonly settings: () => StudioSettings, onChange: () => void,
    private readonly selectVoice: (id: string) => Promise<void>) {
    this.setup = new Setup(join(dataDir, 'engine'), engineSrc, onChange);
    this.shelf = new Shelf(catalog, join(dataDir, 'models'), onChange);
    this.voices = new Voices(join(dataDir, 'voices'));
  }

  get manual(): boolean {
    const s = this.settings();
    return !!(s.python && s.config);
  }

  get mirror(): string {
    return this.settings().mirror || this.catalog.mirror || '';
  }

  recipe() {
    return resolveRecipe(this.catalog, this.settings().recipe);
  }

  async useVoice(id: string) {
    if (!id || !await this.voices.get(id)) throw new Error('没有找到这个角色，请重新选择声音');
    await this.selectVoice(id);
  }

  // 排队到开始转换之间可能切换角色或重启。只记录选择，不让请求指定模型文件路径。
  async take(mode: SourceMode, voiceId?: string, offline = false): Promise<Take | undefined> {
    if (this.manual) {
      if (voiceId) throw new Error('手动模式请在自己的配置文件中选择声音');
      return undefined;
    }
    const s = this.settings();
    const v = await this.voices.get(voiceId ?? s.voice);
    if (!v) throw new Error('还没有可用的角色声音，请在学歌设置里选择或导入');
    // A local file never needs online lyric matching or its ASR model.
    const recipe = offline ? { id: 'custom', custom: { ...resolveRecipe(this.catalog, s.recipe).use, lyrics: null } } : s.recipe;
    return { sourceMode: mode, recipe, voice: v.id, voiceName: v.name,
      voiceFocus: s.voiceFocus, focusRate: s.focusRate, preciseSeparation: s.preciseSeparation };
  }

  /** 还缺什么（按要补的顺序） */
  async needs(take?: Take): Promise<Need[]> {
    if (!take && this.manual) return [];
    const s = take ?? this.settings();
    const out: Need[] = [];
    if (!(await this.setup.ready()).ok) out.push({ kind: 'env', name: '学歌环境（Python + PyTorch，约 5 GB）', bytes: 5e9 });
    for (const id of modelsFor(resolveRecipe(this.catalog, s.recipe).use, take?.sourceMode === 'acapella')) {
      if (!(await this.shelf.installed(id))) out.push({ kind: 'model', id, name: this.shelf.model(id)?.name ?? id, bytes: this.shelf.bytes(id) });
    }
    if (!await this.voices.get(s.voice)) out.push({ kind: 'voice', name: s.voice ? '选中的角色已移除，请重新选择' : '角色声音（RVC 模型 .pth）' });
    return out;
  }

  /** 给 Learner：一句话说缺什么 */
  async check(take?: Take): Promise<string | null> {
    const n = await this.needs(take);
    if (!n.length) return null;
    const first = n[0];
    if (first.kind === 'voice' && n.length === 1) return '还没有她的声音，请在「学歌设置」重新选择或导入角色';
    return `学歌还没准备好：还缺${n.map((x) => x.name).join('、')}。在「学歌设置」点「一键准备」就行`;
  }

  /** 一键准备：缺什么补什么，不问用户 */
  async prepare(): Promise<void> {
    if (this.preparing) return;
    this.preparing = true;
    this.prepareError = null;
    try {
      if (!(await this.setup.ready()).ok) await this.setup.install();
      for (const id of modelsFor(this.recipe().use)) await this.shelf.download(id, this.mirror);
    } catch (err) {
      this.prepareError = (err as Error).message;
    } finally {
      this.preparing = false;
    }
  }

  /** 跑学歌程序的环境变量：插件自己的环境要带上 ffmpeg 所在的 bin 目录 */
  private env(managed: boolean): NodeJS.ProcessEnv {
    const baseEnv = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' };
    if (!managed) return baseEnv;
    const sep = process.platform === 'win32' ? ';' : ':';
    return { ...baseEnv, KMP_DUPLICATE_LIB_OK: 'TRUE', HF_HUB_OFFLINE: '1', PATH: `${join(this.setup.root, 'bin')}${sep}${process.env.PATH ?? ''}` };
  }

  /** 修音页的常驻进程用什么跑：学这首歌时的配置（配方模式在歌的目录里有 recipe.json；手动模式用设置里的 sing.json） */
  async editRuntime(songDir: string) {
    const own = join(songDir, 'recipe.json');
    const managed = await stat(own).then((st) => st.isFile(), () => false);
    const cfgPath = managed ? own : this.settings().config;
    if (!cfgPath) throw new Error('找不到学这首歌时用的配置，修不了');
    const cfg = JSON.parse((await readFile(cfgPath, 'utf8')).replace(/^\uFEFF/, ''));
    const python = String(cfg.rvcPython || (managed ? this.setup.python : this.settings().python));
    return { python, env: this.env(managed), cfg: cfgPath, managed, voice: cfg.voice, model: cfg.rvcModel,
      focusRate: cfg.focusRate };
  }

  manualPlan(): Plan | undefined {
    if (!this.manual) return;
    const { python, config, remote } = this.settings();
    return { python, config, key: null, remote, env: this.env(false), recipe: 'manual' };
  }

  async plan(out: string, take?: Take): Promise<Plan> {
    const settings = this.settings();
    if (!take && this.manual) return this.manualPlan()!;
    const s = take ?? settings;
    const mode = take?.sourceMode ?? 'auto';
    const recipe = resolveRecipe(this.catalog, s.recipe);
    const voice = await this.voices.get(s.voice);
    const { config, key } = await buildConfig(this.catalog, recipe.use, this.shelf, this.setup, voice, mode === 'acapella');
    await mkdir(out, { recursive: true });
    const file = join(out, 'recipe.json');
    await writeFile(file, JSON.stringify({
      recipe: recipe.id, voice: voice?.name, voiceId: voice?.id, voiceFocus: s.voiceFocus,
      focusRate: s.focusRate, sourceMode: mode,
      preciseSeparation: mode !== 'acapella' && !!recipe.use.karaoke && s.preciseSeparation, ...config,
    }, null, 2));
    return { python: this.setup.python, config: file, key, remote: '', recipe: recipe.id, env: this.env(true) };
  }

  async status() {
    const recipe = this.recipe();
    const [models, needs, voices] = await Promise.all([this.shelf.status(), this.needs(), this.voices.list()]);
    const selected = this.settings().voice;
    return {
      mode: this.manual ? 'manual' : 'recipe',
      ready: !needs.length,
      needs,
      preparing: this.preparing || this.setup.running,
      prepareError: this.prepareError,
      env: { ready: (await this.setup.ready()).ok, steps: this.setup.steps, gpu: this.setup.gpu },
      recipe,
      recipes: this.catalog.recipes,
      steps: this.catalog.steps,
      models: this.catalog.models.map((m) => ({ ...m, files: undefined, msst: undefined, place: undefined, ...models.find((x) => x.id === m.id) })),
      voiceFocus: this.settings().voiceFocus,
      focusRate: this.settings().focusRate,
      preciseSeparation: this.settings().preciseSeparation,
      voices: voices.map(({ id, name, index }) => ({ id, name, index: !!index })),
      voice: (selected ? voices.find(v => v.id === selected) : voices[0])?.id ?? null,
      mirror: !!this.mirror,
    };
  }
}
