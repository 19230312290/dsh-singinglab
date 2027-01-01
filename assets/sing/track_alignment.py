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


def _read(files, pos, width):
    blocks = []
    for f in files:
        f.seek(int(pos))
        block = f.read(width, always_2d=True)
        if len(block) != width or not np.isfinite(block).all():
            raise ValueError("分轨中有无效采样或读取不完整")
        blocks.append(block)
    return blocks


def _fine_scan(files, tracks, rate, n, tolerance_ms):
    """Overlap 250 ms windows to check syllables straddling earlier window boundaries."""
    width, hop = round(rate / 4), round(rate / 8)
    stride = max(1, round(rate / 12000))
    cells = {k: [dict(active=0, valid=0, lag=[], suspect=[]) for _ in rows] for k, rows in tracks.items()}
    starts = list(range(0, n - width + 1, hop))
    if starts[-1] + width != n:
        starts.append(n - width)
    # Read sixteen windows at a time, including the overlap across block boundaries.
    for base in range(0, len(starts), 16):
        start = starts[base]
        positions = [p - start for p in starts[base:base + 16]]
        length = positions[-1] + width
        blocks = _read(files, start, length)
        # The lower-rate pass only selects candidates. Confirm outliers before blocking export.
        reduced = [x[:len(x) // stride * stride].reshape(-1, stride, x.shape[1]).mean(axis=1)
                   for x in blocks]
        for idx, key in enumerate(tracks, 1):
            for ch, cell in enumerate(cells[key]):
                a, b = min(ch, files[idx].channels - 1), min(ch, files[0].channels - 1)
                x, y = blocks[idx][:, a], blocks[0][:, b]
                unresolved = 0
                for pos in positions:
                    end = pos + width
                    if np.max(np.abs(x[pos:end])) < 1e-6:
                        continue
                    cell["active"] += 1
                    i, j = pos // stride, end // stride
                    lag = _offset(reduced[idx][i:j, a], reduced[0][i:j, b], rate / stride, (j - i) // 4)
                    if lag is not None:
                        lag *= stride
                        if abs(lag) + stride > tolerance_ms * rate / 1000:
                            lag = _offset(x[pos:end], y[pos:end], rate, width // 4)
                    if lag is None:
                        unresolved += 1
                        continue
                    cell["valid"] += 1
                    cell["lag"].append(lag)
                    if abs(lag) * 1000 / rate > tolerance_ms:
                        cell["suspect"].append((start + pos, lag))
                # A large offset can have no common samples in a short window.
                if unresolved >= 8 and length >= rate:
                    lag = _offset(x, y, rate, min(rate // 2, length // 3))
                    if lag is not None and abs(lag) * 1000 / rate > tolerance_ms:
                        cell["suspect"].append((start, lag))

    for key, rows in tracks.items():
        for row, cell in zip(rows, cells[key]):
            _summarize(row, cell, rate, tolerance_ms)


def _summarize(row, cell, rate, tolerance_ms):
    valid, active = cell["valid"], cell["active"]
    suspect = cell["suspect"]
    row["detail"] = dict(active=active, valid=valid, suspicious=len(suspect))
    if suspect:
        pos, lag = suspect[0]
        row["detail"].update(first_ms=round(pos * 1000 / rate, 3), lag_ms=round(lag * 1000 / rate, 3))
        offsets = [offset for _, offset in suspect]
        overlap = any(abs(offset) * 1000 / rate <= tolerance_ms for offset in cell["lag"])
        if row["status"] == "aligned" or overlap or np.ptp(offsets) * 1000 / rate > max(2., tolerance_ms):
            row["status"] = "inconsistent"
        elif len(offsets) >= 2:
            row.update(status="shifted", lag_ms=round(float(np.median(offsets)) * 1000 / rate, 3))
    elif active and valid * 4 < active:
        # A few lucky matches must not certify a largely unrecognizable stem.
        row["status"] = "uncertain"
    elif row["status"] == "uncertain" and valid >= 3:
        # Recover a long silent intro only when the broad scan has no contrary evidence.
        if all(v is None or abs(v) * 1000 / rate <= tolerance_ms for v in row["windows"]):
            row.update(status="aligned", lag_ms=round(float(np.median(cell["lag"])) * 1000 / rate, 3))


def check(reference: Path, voice: Path, backing: Path, *, tolerance_ms=5.):
    """Check broad offsets first, then inspect local timing and inter-stem skew."""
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
                blocks = _read(files, pos, width)
                for ch in range(channels):
                    mix = blocks[0][:, min(ch, files[0].channels - 1)]
                    for i, key in enumerate(stats, 1):
                        x = blocks[i][:, min(ch, files[i].channels - 1)]
                        stats[key][ch].append(_offset(x, mix, rate, limit))
        tracks = {k: [_channel(v, rate, tolerance_ms) for v in rows] for k, rows in stats.items()}
        if n >= rate and all(c["status"] in ("aligned", "uncertain") for rows in tracks.values() for c in rows):
            _fine_scan(files, tracks, rate, n, tolerance_ms)
    states = {c["status"] for rows in tracks.values() for c in rows}
    status = next(s for s in ("inconsistent", "shifted", "uncertain", "aligned") if s in states)
    relative = []
    for v, b in zip(tracks["voice"], tracks["backing"]):
        lag = None if None in (v["lag_ms"], b["lag_ms"]) else round(v["lag_ms"] - b["lag_ms"], 3)
        relative.append(lag)
        if v["status"] == b["status"] == "aligned" and abs(lag) > tolerance_ms:
            if status != "inconsistent":
                status = "shifted"
    return dict(status=status, sample_rate=rate, tolerance_ms=tolerance_ms, relative_lag_ms=relative,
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
            detail = ch.get("detail")
            if detail and detail["suspicious"]:
                parts.append(f"在 {round(detail['first_ms'] / 1000, 3):g} 秒附近偏移 {detail['lag_ms']:g} 毫秒")
            elif detail and ch["status"] == "uncertain":
                if detail["active"]:
                    parts.append(f"有声短窗中 {detail['valid']}/{detail['active']} 处可以确认")
                else:
                    parts.append("未找到足够响的片段")
    for i, value in enumerate(result.get("relative_lag_ms", []), 1):
        if value is not None and abs(value) > result["tolerance_ms"]:
            parts.append(f"声道 {i} 人声和伴奏相差 {abs(value):g} 毫秒")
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
