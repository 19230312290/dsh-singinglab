type Key = 'home' | 'guide' | 'auto';
const fallback = new Map<Key, boolean>();
const prefix = 'dsh-singinglab.studio.';

export function preference(key: Key): boolean {
  if (fallback.has(key)) return fallback.get(key)!;
  try { return localStorage.getItem(prefix + key) === '1'; }
  catch { return false; }
}

export function remember(key: Key, value = true) {
  try {
    localStorage.setItem(prefix + key, value ? '1' : '0');
    fallback.delete(key);
    return true;
  } catch {
    fallback.set(key, value);
    return false;
  }
}

export function configured(s: { mode: string; voice?: string | null; voices: unknown[] }, count: number) {
  return count > 0 || s.mode === 'manual' || !!s.voice || s.voices.length > 0;
}
