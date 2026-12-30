/** The source identity is independent of the file name, title and choice of voice. */
export const isLocalSource = (value: string) => /^local-[\da-f]{64}$/.test(value);
export function localOrigin(bvid: string, page: number): string {
  if (!isLocalSource(bvid) || !Number.isSafeInteger(page) || page < 1 || page > 9999) throw new Error('请重新选择 MP4 和音轨');
  return bvid + '-p' + page;
}
export function localRef(origin?: string) {
  const match = /^(local-[\da-f]{64})-p([1-9]\d{0,3})$/.exec(origin ?? '');
  return match ? { bvid: match[1], page: Number(match[2]) } : undefined;
}
export const LOCAL_CHUNK = 4 * 1024 * 1024;
export interface LocalTrack { page: number; language: string; channels: string }
export interface LocalInfo { bvid: string; name: string; durationSec: number; tracks: LocalTrack[] }
