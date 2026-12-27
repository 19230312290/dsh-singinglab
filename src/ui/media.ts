/** 画面只按歌曲 id 保存在当前设备，不把用户的文件送到网络上。 */
export interface SceneMedia {
  kind: 'image' | 'video' | 'bili';
  name: string;
  blob?: Blob;
  fit: 'contain' | 'cover';
  lyrics: boolean;
  offset: number;
  danmaku?: boolean;
}

export function biliSource(value: string) {
  const match = /\b(BV[0-9a-zA-Z]{10})\b/i.exec(value);
  if (!match) return null;
  const id = 'BV' + match[1].slice(2);
  const part = /[?&](?:p|page)=([^&#\s]*)/.exec(value)?.[1] ?? '1';
  if (!/^\d+$/.test(part)) return null;
  const page = Number(part);
  if (!Number.isSafeInteger(page) || page < 1 || page > 9999) return null;
  return { id, page };
}

/** 只保留视频和分 P，不存粘贴的分享文案或跟踪参数。旧歌有时只在目录 id 里保留分 P。 */
export function biliName(value: string) {
  const source = biliSource(value);
  return source ? source.id + '?p=' + source.page : '';
}

export function songVideo(song: { source: string; id: string; bvid: string | null; page?: number }) {
  if (song.bvid && song.page) return biliName(song.bvid + '?p=' + song.page);
  if (/\bBV[0-9a-zA-Z]{10}\b/i.test(song.source)) return biliName(song.source);
  const part = /^(BV[0-9a-zA-Z]{10})-p(\d+)(?:-v[0-9a-f]{20})?$/i.exec(song.id);
  if (part) return biliName(part[1] + '?p=' + part[2]);
  return biliName(song.bvid ?? '');
}

/** 官方播放器只接受从零开始的整秒，本地 MV 可以推迟开始。 */
export function videoOffset(sec: number, online: boolean) {
  if (!Number.isFinite(sec)) return 0;
  const n = Math.min(3600, Math.max(online ? 0 : -600, sec));
  return online ? Math.round(n) : Math.round(n * 100) / 100;
}

const videoTime = (time: number) => String(Number.isFinite(time) ? Math.max(0, Math.floor(time)) : 0);

/** 在官方页面互动。仅从规范化 BV、分 P 和进度构造地址。 */
export function interactionUrl(value: string, time: number) {
  const src = biliSource(value);
  if (!src) return '';
  return 'https://www.bilibili.com/video/' + src.id + '/?' +
    new URLSearchParams({ p: String(src.page), t: videoTime(time), autoplay: '0' });
}

export function playerUrl(value: string, time: number, playing: boolean, danmaku = false) {
  const src = biliSource(value);
  if (!src) return '';
  const query = new URLSearchParams({
    bvid: src.id, page: String(src.page), p: String(src.page), muted: '1', danmaku: danmaku ? '1' : '0',
    autoplay: playing ? '1' : '0', t: videoTime(time),
  });
  return 'https://player.bilibili.com/player.html?' + query;
}

/** 文件较大，使用结构化存储。事务真正完成才提示保存成功。null 表示恢复内置画面。 */
export async function mediaStore(id: string, value?: SceneMedia | null): Promise<SceneMedia | null> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('dsh-singinglab-scenes', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('songs');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise<SceneMedia | null>((resolve, reject) => {
      const txn = db.transaction('songs', value === undefined ? 'readonly' : 'readwrite');
      const songs = txn.objectStore('songs');
      const get = value === undefined ? songs.get(id) : undefined;
      if (value === null) songs.delete(id);
      else if (value) songs.put(value, id);
      txn.oncomplete = () => resolve(get?.result ?? value ?? null);
      txn.onabort = () => reject(txn.error);
    });
  } finally { db.close(); }
}

export async function localMedia(file: File): Promise<SceneMedia> {
  if (!file.size) throw new Error('文件是空的');
  const video = /^video\//.test(file.type) || /\.(mp4|webm|mov|m4v)$/i.test(file.name);
  if (!video && !/^image\//.test(file.type)) throw new Error('请选择图片或视频');
  const url = URL.createObjectURL(file);
  try {
    const el = document.createElement(video ? 'video' : 'img');
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(new Error('无法读取画面，请换用 JPG、PNG、H.264 MP4 或 WebM'));
      const timer = setTimeout(fail, 18000);
      el.onerror = () => { clearTimeout(timer); fail(); };
      const ready = () => { clearTimeout(timer); resolve(); };
      if (el instanceof HTMLVideoElement) {
        el.muted = true;
        el.preload = 'auto';
        el.onloadeddata = () => el.videoWidth ? ready() : fail();
      } else el.onload = ready;
      el.src = url;
    });
    // 用流复制文件，避免文件被移动后持久化的 File 引用失效。
    const blob = await new Response(file.stream(), { headers: { 'content-type': file.type } }).blob();
    return { kind: video ? 'video' : 'image', name: file.name, blob, fit: video ? 'contain' : 'cover', lyrics: !video, offset: 0 };
  } finally { URL.revokeObjectURL(url); }
}
