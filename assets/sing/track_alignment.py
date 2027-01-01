"""Compare a stem with the matching reference mix. Never shift or rewrite audio."""

import argparse
from contextlib import ExitStack
import json
from pathlib import Path

import numpy as np
from scipy import fft, signal
import soundfile as sf


def _offset(stem, mix, rate, limit):
    """GCC-PHAT on one channel. Positive lag means the stem plays late."""
    n = len(stem)
    window = signal.windows.tukey(n, alpha=.15)
    x = (stem - stem.mean()) * window
    y = (mix - mix.mean()) * window
    if min(np.max(np.abs(x)), np.max(np.abs(y))) < 1e-6:
        return None
    size = fft.next_fast_len(2 * n - 1)
    a, b = fft.rfft(x, size), fft.rfft(y, size)
    freq = fft.rfftfreq(size, 1 / rate)
    use = ((freq > 90) & (freq < min(10500, .46 * rate))
           & (abs(a) > abs(a).max() * .002) & (abs(b) > abs(b).max() * .002))
    # A sustained note gives equally plausible delays one period apart.
    if use.sum() < max(80, size * 120 / rate):
        return None
    spectrum = a * np.conj(b)
    spectrum[~use] = 0
    spectrum[use] /= np.abs(spectrum[use])
    corr = np.abs(fft.irfft(spectrum, size))
    values = np.r_[corr[-limit:], corr[:limit + 1]]
    i = int(values.argmax())
    best = float(values[i])
    width = max(2, round(.002 * rate))
    second = np.max(values[np.abs(np.arange(len(values)) - i) > width], initial=0.)
    if best < 8 * np.sqrt(np.mean(values ** 2)) or best < 1.45 * second:
        return None
    return i - limit


def _channel(offsets, rate, tolerance_ms):
    valid = [v for v in offsets if v is not None]
    if len(valid) < 2:
        return dict(status="uncertain", lag_ms=None, windows=offsets)
    lag = float(np.median(valid))
    ms = lag * 1000 / rate
    # Don't let a zero median mask a section that slipped later in the track.
    if np.ptp(valid) * 1000 / rate > max(2., tolerance_ms):
        status = "inconsistent"
    elif abs(ms) > tolerance_ms:
        status = "shifted"
    elif any(abs(v) * 1000 / rate > tolerance_ms for v in valid):
        status = "uncertain"
    else:
        status = "aligned"
    return dict(status=status, lag_ms=round(ms, 3), windows=offsets)


def check(reference: Path, voice: Path, backing: Path, *, tolerance_ms=5.):
    """Inspect up to nine positions per channel, with a search range of up to ±250 ms."""
    if type(tolerance_ms) not in (int, float) or not 0 <= tolerance_ms <= 50:
        raise ValueError("对齐容差必须在 0 到 50 毫秒之间")
    with ExitStack() as stack:
        files = [stack.enter_context(sf.SoundFile(p)) for p in (reference, voice, backing)]
        rate, n = files[0].samplerate, files[0].frames
        if any(f.channels not in (1, 2) for f in files) or rate < 8000 or rate > 192000:
            raise ValueError("只支持 8–192 kHz 的单声道或立体声分轨")
        if not n or any(f.frames != n or f.samplerate != rate for f in files):
            raise ValueError("三轨采样率和时长必须相同且不能为空")
        width = min(3 * rate, n // 2)
        limit = min(round(rate * .25), width // 4)
        starts = np.linspace(0, n - width, min(9, max(2, n // max(1, width) + 1)), dtype=int)
        channels = max(f.channels for f in files)
        stats = {key: [[] for _ in range(channels)] for key in ("voice", "backing")}
        if width >= rate // 4:
            for pos in starts:
                blocks = []
                for f in files:
                    f.seek(int(pos))
                    block = f.read(width, always_2d=True)
                    if len(block) != width or not np.isfinite(block).all():
                        raise ValueError("分轨中有无效采样或读取不完整")
                    blocks.append(block)
                for ch in range(channels):
                    mix = blocks[0][:, min(ch, files[0].channels - 1)]
                    for i, key in enumerate(stats, 1):
                        x = blocks[i][:, min(ch, files[i].channels - 1)]
                        stats[key][ch].append(_offset(x, mix, rate, limit))
        tracks = {k: [_channel(v, rate, tolerance_ms) for v in rows] for k, rows in stats.items()}
    states = {c["status"] for rows in tracks.values() for c in rows}
    status = next(s for s in ("inconsistent", "shifted", "uncertain", "aligned") if s in states)
    return dict(status=status, sample_rate=rate, tolerance_ms=tolerance_ms,
                starts=starts.tolist() if width >= rate // 4 else [], window_samples=width,
                search_samples=limit, tracks=tracks)


def describe(result):
    labels = {"aligned": "采样窗口对齐", "uncertain": "无法确认，请核对原始分轨",
              "inconsistent": "不同位置的偏移不一致", "shifted": "检测到分轨错位"}
    parts = [labels[result["status"]]]
    for key, name in (("voice", "人声"), ("backing", "伴奏")):
        for i, ch in enumerate(result["tracks"][key], 1):
            if ch["status"] == "shifted":
                value = ch["lag_ms"]
                parts.append(f"{name}声道 {i} {'晚' if value > 0 else '早'} {abs(value):g} 毫秒")
            elif ch["status"] != "aligned":
                parts.append(f"{name}声道 {i} {labels[ch['status']]}")
    return "，".join(parts)


def main():
    parser = argparse.ArgumentParser(description="对照同版本的参考混音，分别检查人声与伴奏的起点。")
    for key in ("reference", "voice", "backing"):
        parser.add_argument(key, type=Path)
    parser.add_argument("--tolerance-ms", type=float, default=5.)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    try:
        result = check(args.reference, args.voice, args.backing, tolerance_ms=args.tolerance_ms)
    except (OSError, RuntimeError, ValueError) as exc:
        parser.error(str(exc))
    print(json.dumps(result, allow_nan=False) if args.json else describe(result))
    if result["status"] != "aligned":
        raise SystemExit(3 if result["status"] == "uncertain" else 1)


if __name__ == "__main__":
    main()
