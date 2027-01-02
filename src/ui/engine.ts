/**
 * 播放器引擎：页面外的单例。面板关掉、切去聊天，歌照样放；回到面板接着显示。
 * 一个 <audio> 放歌；第一次播放时接上 WebAudio 分析器，给背景和光晕读低频能量。
 */

import { api, type Job, type SongDetail, type SongSummary } from './api';
import { catalog, emptyCollections, type Collections } from '../collections';

export type Repeat = 'off' | 'all' | 'one';

export interface PlayerState {
  ensembleEnabled?: boolean;
  ensembleActive?: boolean;
  songs: SongSummary[];
  collections: Collections;
  collectionWarning?: string;
  collectionLocked?: boolean;
  savingCollections?: boolean;
  trashToken: string | null;
  queue: string[];
  index: number;
  current: SongDetail | null;
  loading: boolean;
  playing: boolean;
  duration: number;
  volume: number;
  shuffle: boolean;
  repeat: Repeat;
  error: string | null;
  /** 学歌任务（正在学、排队、最近学完） */
  jobs: Job[];
  /** 学歌还缺什么设置；null = 能学 */
  learnMissing: string | null;
  /** 一条提示（学会了、没学成） */
  toast: { id: number; text: string; songId?: string } | null;
  /** 要打开「学歌设置」（点了学歌但还没准备好） */
  studioOpen: boolean;
  studioRevision: number;
  /** 要打开修音页的那首歌 */
  editing: string | null;
  /** 大肥鱼在对话里改了哪首的音高（修音页开着那首就刷新） */
  edited: { songId: string; at: number } | null;
  /** 「唱歌」面板是否挂载在前台；不在时由全局迷你播放条提供暂停键 */
  panelOpen: boolean;
}

/** 人在别的页面（比如对话里等学歌）时，迷你播放条要显示的曲目；加载中先用队列里那首占位，避免切歌时闪一下 */
export function dockSong(s: Pick<PlayerState, 'current' | 'panelOpen' | 'loading' | 'songs' | 'queue' | 'index'>): SongSummary | null {
  if (s.panelOpen) return null;
  if (s.current) return s.current;
  if (!s.loading) return null;
  return s.songs.find((x) => x.id === s.queue[s.index]) ?? null;
}

type Listener = () => void;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const bookmarkKey = 'dsh-singinglab.lastSong';
const matchesJob = (job: Job, ids: Set<string>) => ids.has(job.id) || !!job.targetId && ids.has(job.targetId);

function readVolume(): number {
  try {
    const v = Number(localStorage.getItem('dsh-singinglab.volume'));
    return Number.isFinite(v) && v > 0 ? clamp(v, 0, 1) : 0.8;
  } catch {
    return 0.8;
  }
}

class Engine {
  readonly audio: HTMLAudioElement;
  ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private bins: Uint8Array<ArrayBuffer> | null = null;
  private listeners = new Set<Listener>();
  private loadSeq = 0;
  private request?: AbortController;
  private audioUrl?: string;
  private pendingTime: number | null = null;
  private ensembleHold = false;
  private ensemblePending = false;
  private ensembleEpoch = 0;
  private playOnLoad = false;
  private librarySeq = 0;
  private originalQueue: string[] = [];
  private scopedQueue = false;
  private checkedBookmark = false;
  private restoring = false;
  private savedSecond = -1;
  private removing = new Set<string>();
  state: PlayerState = {
    collections: emptyCollections(), trashToken: null,
    songs: [], queue: [], index: -1, current: null, loading: false, playing: false,
    duration: 0, volume: readVolume(), shuffle: false, repeat: 'all', error: null,
    jobs: [], learnMissing: null, toast: null, studioOpen: false, studioRevision: 0, editing: null, edited: null, panelOpen: false,
  };
  private jobTimer = 0;
  private jobSeq = 0;
  private seenDone = new Set<string>();
  private jobsLoaded = false;
  private lastCommand = -1;

  constructor() {
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.audio.volume = this.state.volume;
    this.audio.addEventListener('play', () => {
      if (this.ensembleBlocked) this.pause();
      else this.set({ playing: true });
    });
    this.audio.addEventListener('pause', () => { this.set({ playing: false }); this.bookmark(); });
    this.audio.addEventListener('timeupdate', () => {
      if (Math.floor(this.time) !== this.savedSecond) this.bookmark();
    });
    window.addEventListener?.('pagehide', () => this.bookmark());
    this.audio.addEventListener('durationchange', () => {
      if (Number.isFinite(this.audio.duration)) this.set({ duration: this.audio.duration });
    });
    this.audio.addEventListener('loadedmetadata', () => {
      if (this.audio.readyState >= 1) this.restoring = false;
      if (this.pendingTime !== null && this.audio.readyState >= 1) this.seek(this.pendingTime);
      else this.bookmark();
    });
    this.audio.addEventListener('ended', () => { if (this.audio.ended) this.onEnded(); });
    this.audio.addEventListener('error', () => {
      if (this.restoring && this.state.current) this.failedRestore();
      else if (this.state.current) this.set({ error: '这首放不出来（音频读不到）', playing: false });
    });
  }

  /** 「唱歌」面板挂载/卸载时同步；全局迷你播放条据此让位或出现 */
  setPanelOpen(open: boolean): void {
    if (this.state.panelOpen !== open)
      this.set(open ? { panelOpen: true } : { panelOpen: false, studioOpen: false });
  }

  /** 学歌状态：有在学的每 1.5 秒问一次，没有就 8 秒一次 */
  private pollJobs = async (): Promise<void> => {
    const epoch = this.ensembleEpoch;
    const seq = ++this.jobSeq;
    clearTimeout(this.jobTimer);
    try {
      const { jobs: allJobs, missing, commands, hiddenIds, ensembleActive } = await api.jobs(Math.max(0, this.lastCommand));
      if (seq !== this.jobSeq) return;
      if (epoch === this.ensembleEpoch && ensembleActive !== undefined) this.setEnsembleActive(ensembleActive);
      const hidden = new Set<string>(hiddenIds);
      const jobs = allJobs.filter(j => !matchesJob(j, hidden));
      // 回收站中的旧任务也要记为已读，否则还原会被误判成刚学完并触发自动播放。
      for (const j of allJobs) {
        if (matchesJob(j, hidden)) this.seenDone.add(j.id);
        else if (j.state === 'queued' || j.state === 'running') this.seenDone.delete(j.id);
      }
      // 她在对话里说「放这首」：第一次轮询只记下编号，不执行以前的
      const first = this.lastCommand < 0;
      for (const c of commands) {
        if (!first && !hidden.has(c.songId) && c.type === 'play') {
          await this.refresh();
          if (seq !== this.jobSeq) return;
          void this.playSong(c.songId);
        }
        if (!first && !hidden.has(c.songId) && c.type === 'edited') { this.reloadSong(c.songId); this.set({ edited: { songId: c.songId, at: Date.now() } }); }
        this.lastCommand = Math.max(this.lastCommand, c.id);
      }
      if (this.lastCommand < 0) this.lastCommand = 0;
      const fresh = jobs.filter((j) => j.state === 'done' && !this.seenDone.has(j.id));
      const failed = jobs.filter((j) => j.state === 'failed' && !this.seenDone.has(j.id));
      for (const j of failed) this.seenDone.add(j.id);
      this.set({ jobs, learnMissing: missing });
      // 第一次拉到的是以前的记录，不提示
      if (this.jobsLoaded) {
        for (const j of failed) this.notify(`《${j.title}》没学成：${j.reason ?? ''}`);
        if (fresh.length) {
          await this.refresh();
          if (seq !== this.jobSeq) return;
          const last = fresh[fresh.length - 1];
          if (last.autoplay) this.playLearned(last.id, last.title);
          else this.notify(`学会了《${last.title}》`, last.id);
        }
      }
      for (const j of fresh) this.seenDone.add(j.id);
      this.jobsLoaded = true;
    } catch { /* 下次再问 */ }
    if (seq !== this.jobSeq) return;
    const active = this.state.ensembleActive || this.state.jobs.some((j) => j.state === 'running' || j.state === 'queued');
    this.jobTimer = window.setTimeout(this.pollJobs, active ? 1500 : 8000);
  };

  notify(text: string, songId?: string): void {
    this.set({ toast: { id: Date.now(), text, ...(songId ? { songId } : {}) } });
  }

  /** 学会了：没在放歌就直接放；正在放就排到下一首，提示一下 */
  private playLearned(id: string, title: string): void {
    if (this.scopedQueue) {
      if (!this.originalQueue.includes(id)) this.notify('学会了《' + title + '》，点这里就能听', id);
      else if (!this.state.playing) this.jump(id);
      else this.playNext(id);
      return;
    }
    if (!this.state.playing) {
      void this.playSong(id);
      this.notify(`学会了《${title}》，唱给你听`);
      return;
    }
    this.playNext(id);
    this.notify(`学会了《${title}》，这首放完就唱`, id);
  }

  /** 插到当前这首后面 */
  playNext(id: string): void {
    if (this.removing.has(id)) return;
    const current = this.state.queue[this.state.index];
    if (current === id) return;
    const insert = (order: string[]) => {
      const result = order.filter(x => x !== id);
      result.splice(result.indexOf(current) + 1, 0, id);
      return result;
    };
    this.originalQueue = insert(this.originalQueue);
    const queue = insert(this.state.queue);
    this.set({ queue, index: Math.max(0, queue.indexOf(current)) });
  }

  async learn(req: Parameters<typeof api.learn>[0]): Promise<boolean> {
    try {
      const job = await api.learn({ ...req, autoplay: true });
      this.notify(`已安排${job.take?.voiceName ?? ''}演唱《${req.title}》`);
      void this.pollJobs();
      return true;
    } catch (err) {
      const msg = (err as Error).message;
      this.notify(msg);
      return false;
    }
  }

  openStudio(): void {
    this.set({ studioOpen: true });
  }

  closeStudio(): void {
    this.set({ studioOpen: false, studioRevision: this.state.studioRevision + 1 });
  }

  openEditor(id: string | null): void {
    if (id && this.ensembleBlocked) { this.notify('请先从多人演唱返回歌库。'); return; }
    if (id && this.removing.has(id)) { this.notify('正在移入回收站，请稍后再试'); return; }
    if (id) { this.playOnLoad = false; this.audio.pause(); } // 修音页自己试听，播放器先停
    this.set({ editing: id });
  }

  /** 修音保存后歌库里的 mix.mp3 换了：正在放这首就从原来的位置接着放新的 */
  reloadSong(id: string): void {
    if (this.state.current?.id !== id || this.removing.has(id)) return;
    void this.load(id, this.state.loading ? this.playOnLoad : !this.audio.paused, this.time);
  }

  async retryJob(id: string): Promise<void> {
    try {
      await api.retry(id);
      void this.pollJobs();
    } catch (err) { this.notify((err as Error).message); }
  }

  async cancelJob(id: string): Promise<void> {
    await api.cancel(id).catch(() => {});
    void this.pollJobs();
  }

  startJobs(): void {
    if (!this.jobTimer) void this.pollJobs();
  }

  subscribe = (fn: Listener) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getState = () => this.state;

  private set(patch: Partial<PlayerState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  get time(): number {
    return this.pendingTime ?? this.audio.currentTime;
  }

  private bookmark() {
    const id = this.state.current?.id;
    const time = this.time;
    if (!id || this.state.loading || !this.audio.readyState || !Number.isFinite(time)) return;
    this.savedSecond = Math.floor(time);
    try { localStorage.setItem(bookmarkKey, JSON.stringify({ id, time })); } catch { /* 存储不可用时只记本次会话 */ }
  }

  // 只在首次打开面板并拿到有效歌库后恢复。切换页面和刷新都不碰已有的播放队列。
  private restoreBookmark() {
    if (this.checkedBookmark || !this.state.panelOpen || this.loadSeq || this.state.queue.length || this.removing.size) return;
    this.checkedBookmark = true;
    try {
      const last = JSON.parse(localStorage.getItem(bookmarkKey) || 'null');
      if (typeof last?.id !== 'string' || !Number.isFinite(last.time) || last.time < 0) return;
      if (!this.state.songs.some(s => s.id === last.id)) return;
      this.startQueue(last.id);
      void this.load(last.id, false, last.time, true);
    } catch { /* 忽略已损坏或不可读的记录 */ }
  }

  private failedRestore() {
    this.restoring = false;
    this.pendingTime = null;
    this.originalQueue = [];
    this.audio.removeAttribute('src');
    if (this.audioUrl) URL.revokeObjectURL(this.audioUrl);
    this.audioUrl = undefined;
    this.set({ queue: [], index: -1, current: null, playing: false, loading: false, duration: 0,
      error: '上次播放的歌曲暂时打不开' });
  }

  async refresh(): Promise<void> {
    const epoch = this.ensembleEpoch;
    const seq = ++this.librarySeq;
    const before = this.state.collections;
    try {
      const { songs, collections, collectionWarning, collectionLocked, trashToken, ensembleEnabled, ensembleActive } = await api.library();
      if (seq !== this.librarySeq) return;
      // 切回窗口时的旧请求可能比保存结果更晚返回。
      const latest = this.state.collections;
      const saved = latest !== before && latest.revision > (collections?.revision ?? 0) ? latest : collections ?? emptyCollections();
      if (epoch === this.ensembleEpoch && ensembleActive !== undefined) this.setEnsembleActive(ensembleActive);
      this.set({ songs, ensembleEnabled, collections: catalog(songs, saved).data, collectionWarning, collectionLocked, trashToken: trashToken ?? null, error: null });
      this.restoreBookmark();
    } catch (err) {
      if (seq !== this.librarySeq) return;
      this.set({ error: `歌库读不出来：${(err as Error).message}` });
    }
  }

  /** 后端提交成功才释放播放器。处理中只锁定本批版本，其他歌曲可以继续听。 */
  async moveToTrash(scope: 'song' | 'version', key: string, ids: string[], revision: number, stamps?: string[]): Promise<void> {
    const s = this.state;
    if (s.savingCollections) throw new Error('正在整理歌库，请稍后再试');
    if (s.collectionLocked) throw new Error(s.collectionWarning || '歌库暂时无法修改');
    const targets = new Set(ids);
    const available = new Set(s.songs.map(song => song.id));
    if (!targets.size || targets.size !== ids.length || revision !== s.collections.revision ||
      ids.some(id => !available.has(id))) throw new Error('歌库内容已变化，请刷新后重新确认');
    if (s.editing && targets.has(s.editing)) throw new Error('请先关闭这个版本的修音页');
    if (s.jobs.some(j => (j.state === 'queued' || j.state === 'running') && matchesJob(j, targets)))
      throw new Error('正在学这首歌，请等任务完成或先取消任务');
    if (s.loading && targets.has(s.queue[s.index])) throw new Error('歌曲还在加载，请稍后再试');
    if (s.current && targets.has(s.current.id) && (s.playing || !this.audio.paused))
      throw new Error('请先暂停正在播放的歌曲');

    this.removing = targets;
    this.set({ savingCollections: true });
    try {
      const { token } = await api.trash({ scope, key, ids: [...targets], revision, stamps });
      this.dropVersions(targets, token);
      if (this.jobSeq) void this.pollJobs();
      await this.refresh();
    } finally {
      this.removing.clear();
      this.set({ savingCollections: false });
    }
  }

  private dropVersions(targets: Set<string>, token: string) {
    ++this.librarySeq; // 删除前发出的慢查询不能把歌曲重新放回列表。
    const s = this.state;
    const selected = s.current?.id ?? s.queue[s.index];
    for (const id of targets) this.seenDone.add(id);
    for (const j of s.jobs) if (matchesJob(j, targets)) this.seenDone.add(j.id);
    const patch: Partial<PlayerState> = {
      songs: s.songs.filter(song => !targets.has(song.id)), jobs: s.jobs.filter(j => !matchesJob(j, targets)), trashToken: token,
    };
    if (s.toast?.songId && targets.has(s.toast.songId)) patch.toast = null;
    if (selected && targets.has(selected)) {
      ++this.loadSeq;
      this.request?.abort();
      this.restoring = this.playOnLoad = this.scopedQueue = false;
      this.pendingTime = null;
      this.originalQueue = [];
      this.audio.removeAttribute('src');
      this.audio.load();
      if (this.audioUrl) URL.revokeObjectURL(this.audioUrl);
      this.audioUrl = undefined;
      Object.assign(patch, { current: null, loading: false, playing: false, duration: 0, queue: [], index: -1, error: null });
    } else {
      const keep = (id: string) => !targets.has(id);
      this.originalQueue = this.originalQueue.filter(keep);
      patch.queue = s.queue.filter(keep);
      patch.index = patch.queue.indexOf(selected);
    }
    try {
      const last = JSON.parse(localStorage.getItem(bookmarkKey) || 'null');
      if (targets.has(last?.id)) localStorage.removeItem(bookmarkKey);
    } catch { /* 旧记录会在下次读取歌库时校验 */ }
    this.set(patch);
  }

  async restoreTrash(token: string): Promise<void> {
    if (this.state.savingCollections) throw new Error('正在整理歌库，请稍后再试');
    if (this.state.collectionLocked) throw new Error(this.state.collectionWarning || '歌库暂时无法修改');
    if (!token || token !== this.state.trashToken) throw new Error('回收站内容已变化，请刷新后再试');
    this.set({ savingCollections: true });
    try {
      await api.restoreTrash(token);
      this.set({ trashToken: null });
      if (this.jobSeq) void this.pollJobs();
      await this.refresh();
    } finally { this.set({ savingCollections: false }); }
  }

  async organize(edit: (draft: Collections) => void, revision = this.state.collections.revision): Promise<void> {
    if (this.state.collectionLocked) throw new Error(this.state.collectionWarning);
    if (this.state.savingCollections) throw new Error('上次整理正在保存，请稍后再试');
    if (this.state.collections.revision !== revision) throw new Error('内容已更新，请重新打开后再试');
    const draft = structuredClone(this.state.collections);
    edit(draft);
    this.set({ savingCollections: true });
    try {
      const saved = await api.saveCollections(draft);
      if (this.state.collections.revision <= saved.revision)
        this.set({ collections: catalog(this.state.songs, saved).data, collectionWarning: undefined });
    } finally { this.set({ savingCollections: false }); }
  }

  /** 只更新歌词。切歌后迟到的响应不能替换正在播放的歌。 */
  async refreshLyrics(id: string): Promise<void> {
    const song = await api.song(id);
    const current = this.state.current;
    this.set({
      songs: this.state.songs.map((s) => s.id === id ? { ...s, hasLyrics: song.hasLyrics } : s),
      ...(current?.id === id ? { current: { ...current, lyrics: song.lyrics, hasLyrics: song.hasLyrics } } : {}),
    });
  }

  /** 低频能量 0..1（没接上分析器时是 0） */
  energy(): number {
    if (!this.analyser || !this.bins || !this.state.playing) return 0;
    this.analyser.getByteFrequencyData(this.bins);
    let sum = 0;
    const n = Math.min(12, this.bins.length);
    for (let i = 1; i < n; i++) sum += this.bins[i];
    return sum / ((n - 1) * 255);
  }

  /** 整个频谱 0..1，给小的频谱条用 */
  spectrum(out: Float32Array): void {
    if (!this.analyser || !this.bins || !this.state.playing) {
      out.fill(0);
      return;
    }
    this.analyser.getByteFrequencyData(this.bins);
    const usable = Math.floor(this.bins.length * 0.7);
    for (let i = 0; i < out.length; i++) {
      // 对数分布：低频多给几格
      const a = Math.floor(Math.pow(i / out.length, 1.8) * usable);
      const b = Math.max(a + 1, Math.floor(Math.pow((i + 1) / out.length, 1.8) * usable));
      let m = 0;
      for (let j = a; j < b; j++) m = Math.max(m, this.bins[j]);
      out[i] = m / 255;
    }
  }

  private wire() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    try {
      this.ctx = new AudioContext();
      const src = this.ctx.createMediaElementSource(this.audio);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.78;
      this.bins = new Uint8Array(this.analyser.frequencyBinCount);
      src.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
    } catch {
      this.ctx = null;
      this.analyser = null;
    }
  }

  /** 从某首开始放；queue 不给就用整个歌库当前的顺序 */
  async playSong(id: string, queue?: string[]): Promise<void> {
    if (this.removing.has(id)) return;
    // 显式给出的队列也可能来自修音页换版本，不能在切换随机播放时丢掉范围。
    this.startQueue(id, queue, !!queue);
    await this.load(id, true);
  }

  /** 从当前分类重新建队。点中正在听的版本时保留音频和播放位置。 */
  playCollection(id: string, queue: string[], shuffle: boolean, scoped: boolean) {
    if (this.removing.has(id)) return;
    this.startQueue(id, queue, scoped, shuffle);
    if (this.state.current?.id !== id) void this.load(id, true);
    else if (!this.state.playing && !this.state.loading) this.toggle();
  }

  private startQueue(id: string, queue?: string[], scoped = false, shuffle = this.state.shuffle) {
    const order = queue ?? this.state.songs.map((s) => s.id);
    this.originalQueue = order.includes(id) ? [...order] : [id, ...order];
    this.scopedQueue = scoped;
    const q = shuffle ? shuffled(this.originalQueue, id) : [...this.originalQueue];
    this.set({ shuffle, queue: q, index: q.indexOf(id) });
  }

  private async load(id: string, autoplay: boolean, resumeAt?: number, restoring = false): Promise<void> {
    const seq = ++this.loadSeq;
    this.restoring = restoring;
    this.request?.abort();
    const { signal } = this.request = new AbortController();
    if (autoplay) this.wire();
    if (!this.audio.paused) this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    if (this.audioUrl) URL.revokeObjectURL(this.audioUrl);
    this.audioUrl = undefined;
    this.playOnLoad = autoplay && !this.ensembleBlocked;
    this.pendingTime = resumeAt ?? null;
    const current = this.state.current?.id === id ? this.state.current : null;
    const duration = current?.durationSec ?? this.state.songs.find(s => s.id === id)?.durationSec ?? 0;
    this.set({ current, duration, loading: true, playing: false, error: null });
    try {
      // 部分宿主会把 Range 请求转成整首的 200，直接给 audio 播放时一拖就回到 0。
      // 一次取完当前这首 MP3，让浏览器直接在本地 Blob 上定位。
      const [song, audio] = await Promise.all([
        api.song(id),
        fetch(api.audioUrl(id), { cache: 'no-store', signal }).then(r => {
          if (!r.ok) throw new Error('无法读取歌曲音频');
          return r.blob();
        }),
      ]);
      if (seq !== this.loadSeq) return;
      if (!audio.size) throw new Error('音频文件是空的');
      this.audioUrl = URL.createObjectURL(audio);
      this.audio.src = this.audioUrl;
      this.set({ current: song, loading: false, duration: song.durationSec });
      if (this.playOnLoad && !this.state.editing) {
        if (!autoplay) this.wire();
        void this.audio.play().catch(() => {});
      }
    } catch (err) {
      if (seq !== this.loadSeq) return;
      this.pendingTime = null;
      this.request.abort();
      if (this.restoring) { this.failedRestore(); return; }
      this.set({ loading: false, error: `这首读不出来：${(err as Error).message}` });
    }
  }

  /** 在当前队列里跳到某首（不在队列里就从它开始按歌库顺序放） */
  jump(id: string): void {
    if (this.removing.has(id)) return;
    const i = this.state.queue.indexOf(id);
    if (i < 0) { void this.playSong(id); return; }
    this.set({ index: i });
    void this.load(id, true);
  }

  /** 同时取消尚未完成的加载所预约的自动播放。 */
  pause(): void {
    this.playOnLoad = false;
    this.audio.pause();
  }

  get ensembleBlocked() { return this.ensemblePending || this.ensembleHold || this.state.ensembleActive; }

  async launchEnsemble(id: string) {
    if (this.ensemblePending || this.state.editing) throw new Error('请先结束当前操作。');
    this.ensemblePending = true;
    this.pause();
    try {
      const status = await api.ensembleStatus(id, true);
      this.setEnsembleActive(status.running);
      return status;
    } finally { this.ensemblePending = false; }
  }

  holdEnsemble(hold: boolean): void {
    this.ensembleHold = hold;
    if (hold) this.pause();
  }

  setEnsembleActive(active: boolean): void {
    this.ensembleEpoch++;
    if (active) this.pause();
    if (this.state.ensembleActive !== active) this.set({ ensembleActive: active });
  }

  toggle(): void {
    if (this.ensembleBlocked) { this.notify('请先从多人演唱返回歌库。'); return; }
    if (this.removing.has(this.state.queue[this.state.index])) return;
    if (this.state.loading) { this.playOnLoad = !this.playOnLoad; return; }
    if (!this.audioUrl && this.state.queue[this.state.index]) {
      void this.load(this.state.queue[this.state.index], true);
      return;
    }
    if (!this.state.current) {
      const first = this.state.songs[0];
      if (first) void this.playSong(first.id);
      return;
    }
    this.wire();
    if (this.audio.paused) void this.audio.play().catch(() => {});
    else this.audio.pause();
  }

  seek(sec: number): void {
    if (!Number.isFinite(sec)) return;
    if (this.state.loading || this.audio.readyState < 1) {
      this.pendingTime = Math.max(0, sec);
      return;
    }
    this.pendingTime = null;
    const d = Number.isFinite(this.audio.duration) ? this.audio.duration : this.state.duration;
    this.audio.currentTime = clamp(sec, 0, Math.max(0, d - 0.05));
    this.bookmark();
  }

  step(delta: 1 | -1): void {
    const { queue, index } = this.state;
    if (!queue.length) return;
    if (delta === -1 && this.audio.currentTime > 3) {
      this.seek(0);
      return;
    }
    const next = (index + delta + queue.length) % queue.length;
    if (this.removing.has(queue[next])) return;
    this.set({ index: next });
    void this.load(queue[next], true);
  }

  setVolume(v: number): void {
    const volume = clamp(v, 0, 1);
    this.audio.volume = volume;
    try { localStorage.setItem('dsh-singinglab.volume', String(volume)); } catch { /* 存不了就算了 */ }
    this.set({ volume });
  }

  toggleShuffle(): void {
    const shuffle = !this.state.shuffle;
    const cur = this.state.queue[this.state.index];
    const base = this.originalQueue;
    const queue = cur ? (shuffle ? shuffled(base, cur) : base) : this.state.queue;
    this.set({ shuffle, queue, index: cur ? queue.indexOf(cur) : this.state.index });
  }

  cycleRepeat(): void {
    const order: Repeat[] = ['all', 'one', 'off'];
    this.set({ repeat: order[(order.indexOf(this.state.repeat) + 1) % order.length] });
  }

  private onEnded(): void {
    if (this.ensembleBlocked) return;
    const { repeat, index, queue } = this.state;
    if (repeat === 'one') {
      this.seek(0);
      void this.audio.play().catch(() => {});
      return;
    }
    if (repeat === 'off' && index >= queue.length - 1) return;
    this.step(1);
  }
}

/** 打乱，但让 first 排第一 */
function shuffled(ids: string[], first: string): string[] {
  const rest = ids.filter((x) => x !== first);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return [first, ...rest];
}

let engine: Engine | null = null;
export const getEngine = (): Engine => {
  if (!engine) {
    engine = new Engine();
    // 调试用：控制台里 __singinglab.audio / .state 能直接看
    (window as unknown as { __singinglab: Engine }).__singinglab = engine;
  }
  return engine;
};
export type { Engine };
