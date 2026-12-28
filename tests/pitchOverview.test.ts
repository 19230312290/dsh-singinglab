import { describe, expect, it } from 'vitest';
import { dragRange, fitRange, hitOverview, overviewClock, overviewWheel, rangeOf, zoomRange } from '../src/ui/overviewMath';

const limits = { duration: 100, minSpan: 2 };
const base = { start: 20, span: 10 };

describe('专业修音的全曲导航', () => {
  it('中间拖动以按下时为基准，不把视窗跳到鼠标中心', () => {
    expect(dragRange(base, 'body', 0, limits)).toEqual(base);
    expect(dragRange(base, 'body', 5, limits)).toEqual({ start: 25, span: 10 });
    expect(dragRange(base, 'body', -40, limits)).toEqual({ start: 0, span: 10 });
    expect(dragRange(base, 'body', 90, limits)).toEqual({ start: 90, span: 10 });
  });
  it('向两侧拖伸不移动相对端，也不会交叉', () => {
    expect(dragRange(base, 'left', -50, limits)).toEqual({ start: 0, span: 30 });
    expect(dragRange(base, 'left', 30, limits)).toEqual({ start: 28, span: 2 });
    expect(dragRange(base, 'right', 95, limits)).toEqual({ start: 20, span: 80 });
    expect(dragRange(base, 'right', -95, limits)).toEqual({ start: 20, span: 2 });
  });
  it('窄视窗的左右拖柄和内部移动区仍可区分', () => {
    expect([0, 48, 50.5, 52, 53.9, 57, 80].map(x => hitOverview(x, 50, 54))).toEqual(
      ['track', 'left', 'left', 'body', 'right', 'right', 'track']);
  });
  it('以鼠标在视窗中的相对位置缩放，到上限不再漂移', () => {
    expect(zoomRange(base, 22, .5, limits)).toEqual({ start: 21, span: 5 });
    const smallest = zoomRange(base, 22, .001, limits);
    expect(smallest.span).toBe(2);
    expect(smallest.start).toBeCloseTo(21.6);
    expect(zoomRange(smallest, 22, .5, limits)).toEqual(smallest);
    expect(zoomRange(base, 78, .5, limits)).toEqual({ start: 75.5, span: 5 });
    expect(zoomRange(base, 90, 500, limits)).toEqual({ start: 0, span: 100 });
  });
  it('滚轮缩放，横滚与 Shift 平移，捏合不会误判为横滚', () => {
    const zoom = overviewWheel(base, 21, 0, -100, false, false, limits);
    expect(zoom.span).toBeLessThan(base.span);
    expect((21 - zoom.start) / zoom.span).toBeCloseTo(.1);
    const pan = overviewWheel(base, 21, 0, -55, true, false, limits);
    expect(pan).toEqual({ start: 19, span: 10 });
    expect(overviewWheel(base, 21, -55, 2, false, false, limits)).toEqual(pan);
    expect(overviewWheel(base, 21, -55, -30, false, true, limits).span).toBeLessThan(10);
  });
  it('选段留出前后空间，极短段仍居中，短曲与长曲不露空白', () => {
    expect(fitRange(55, 55.2, limits)).toEqual({ start: 54.1, span: 2 });
    expect(fitRange(0, 100, limits)).toEqual({ start: 0, span: 100 });
    expect(rangeOf(3, 5, { duration: 1, minSpan: 2 })).toEqual({ start: 0, span: 1 });
    expect(rangeOf(230, 8, { duration: 233, minSpan: 2 })).toEqual({ start: 225, span: 8 });
    expect(fitRange(30, 40, limits).span).toBeCloseTo(12);
  });
  it('刻度在整分钟进位', () => {
    expect(overviewClock(59.99)).toBe('1:00.0');
    expect(overviewClock(0, false)).toBe('0:00');
    expect(overviewClock(62.12)).toBe('1:02.1');
  });
});
