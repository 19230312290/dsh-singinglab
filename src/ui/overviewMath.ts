/** 导航只处理秒。卷帘的帧、像素与全曲缩略条的像素不共用一个比例。 */
export type OverviewRange = { start: number; span: number };
export type Grip = 'left' | 'right' | 'body' | 'track';
export type Limits = { duration: number; minSpan: number };

const clamp = (x: number, low: number, high: number) => Math.min(high, Math.max(x, low));

export function rangeOf(start: number, span: number, { duration, minSpan }: Limits): OverviewRange {
  const length = clamp(span, Math.min(duration, minSpan), duration);
  return { start: clamp(start, 0, duration - length), span: length };
}

/** 两侧各留一块易命中的热区。视窗比两个拖柄还窄时也能从中间平移。 */
export function hitOverview(offset: number, left: number, right: number): Grip {
  const edge = Math.min(9, Math.max(0, (right - left) * .24));
  if (offset < left - 6 || offset > right + 6) return 'track';
  if (offset <= left + edge) return 'left';
  if (offset >= right - edge) return 'right';
  return 'body';
}

export function dragRange(range: OverviewRange, grip: Grip, delta: number, limits: Limits): OverviewRange {
  const { start, span } = range;
  const end = start + span;
  const min = Math.min(limits.minSpan, limits.duration);
  if (grip === 'left') {
    const left = clamp(start + delta, 0, Math.max(0, end - min));
    return { start: left, span: end - left };
  }
  if (grip === 'right') return { start, span: clamp(span + delta, min, limits.duration - start) };
  return rangeOf(start + delta, span, limits);
}

/** 取已经裁到合法范围的实际倍率，极限缩放时不会把时间锚点推开。 */
export function zoomRange(range: OverviewRange, at: number, factor: number, limits: Limits): OverviewRange {
  const { start, span } = range;
  const size = rangeOf(0, span * factor, limits).span;
  const position = at >= start && at <= start + span && span > 0 ? (at - start) / span : .5;
  return rangeOf(at - position * size, size, limits);
}

export function fitRange(a: number, b: number, limits: Limits): OverviewRange {
  const size = rangeOf(0, (b - a) * 1.16 + .4, limits).span;
  return rangeOf((a + b - size) / 2, size, limits);
}

export function overviewWheel(range: OverviewRange, at: number, dx: number, dy: number,
  shift: boolean, pinch: boolean, limits: Limits): OverviewRange {
  if (shift || (!pinch && Math.abs(dx) > Math.abs(dy))) {
    return dragRange(range, 'body', (dx || dy) * range.span / 550, limits);
  }
  return zoomRange(range, at, Math.exp(clamp(dy * (pinch ? .009 : .0028), -1.25, 1.25)), limits);
}

export function overviewClock(time: number, fine = true) {
  const ticks = Math.round(time * (fine ? 10 : 1));
  const seconds = fine ? Math.floor(ticks / 10) : ticks;
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + (fine ? '.' + ticks % 10 : '');
}
