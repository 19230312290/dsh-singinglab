#!/usr/bin/env python3
"""对照原人声查找换声后突出的短促齿音。默认只分析并复制，指定范围后另存处理结果。"""

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import tempfile
from zipfile import BadZipFile

import numpy as np
import soundfile as sf
from scipy.signal import correlate, firwin, oaconvolve


def _read(path):
    with sf.SoundFile(path) as f:
        if f.format not in ("WAV", "WAVEX") or f.subtype not in (
            "PCM_16", "PCM_24", "PCM_32", "FLOAT", "DOUBLE"
        ) or f.channels != 1:
            raise ValueError(f"{path.name} 需要单声道无损 WAV")
        rate = f.samplerate
        if not 16000 <= rate <= 96000 or rate % 100:
            raise ValueError("采样率需在 16000 到 96000 Hz 内且每 10 毫秒为整数个采样")
        samples = f.read()
        if len(samples) != f.frames or not len(samples) or not np.isfinite(samples).all():
            raise ValueError(f"{path.name} 为空、读取不全或含无效采样")
        if not samples.any():
            raise ValueError(f"{path.name} 全程静音")
        if np.max(np.abs(samples)) > 1:
            raise ValueError(f"{path.name} 存在超过满幅的采样，请先留出余量")
        return samples, rate, f.subtype


def _energy(frames):
    return 10 * np.log10(np.mean(frames * frames, axis=1) + 1e-15)


def _profile(x, rate):
    hop = rate // 100
    n = len(x) // hop
    frames = x[:n * hop].reshape(n, hop)
    # 奇数长度对称滤波器，居中取样。两个采样率使用相同的物理频带。
    taps = firwin(2 * round(.002 * rate) + 1, [4800, 7400], pass_zero=False, fs=rate)
    band = oaconvolve(x, taps, mode="same")
    level = _energy(frames)
    high = _energy(band[:n * hop].reshape(n, hop))
    # 检查频带内是否只有少数尖峰，避免压到漏标音高的纯音。
    concentration = np.empty(n)
    window = np.hanning(hop)
    for start in range(0, n, 1024):
        chunk = frames[start:start + 1024]
        power = abs(np.fft.rfft(chunk * window, axis=1)[:, 48:75]) ** 2
        concentration[start:start + len(chunk)] = power.max(axis=1) / (power.sum(axis=1) + 1e-15)
    return band, level, high, concentration


def _periodic(x, rate):
    """音高轨偶尔漏标。再排除明显重复的波形，包括由多条谐波构成的高音。"""
    x = x - x.mean()
    lags = np.arange(round(rate * .001), min(round(rate * .0125), len(x) // 2) + 1)
    energy = np.r_[0., np.cumsum(x * x)]
    scale = np.sqrt(energy[len(x) - lags] * (energy[-1] - energy[lags]))
    corr = correlate(x, x, method="fft")[len(x) - 1 + lags]
    return np.any(corr > .7 * np.maximum(scale, 1e-12))


def detect(voice, rate, reference, ref_rate, pitch):
    """返回以 10 ms 为单位的候选及同长度频带信号。先整段分析，选区不能拆开长事件。"""
    if len(voice) * ref_rate != len(reference) * rate:
        raise ValueError("两份人声时长不同，请先对齐起点与长度")
    n = len(voice) // (rate // 100)
    if (not isinstance(pitch, np.ndarray) or pitch.shape != (n,) or pitch.dtype.kind not in "fiu"
            or not np.isfinite(pitch).all() or (pitch < 0).any()):
        raise ValueError(f"需要 {n} 个按 10 毫秒排列的非负有限音高值，0 只表示无音高")
    voiced = pitch > 0
    if voiced.sum() < 10:
        raise ValueError("有音高的参照片段不足 100 毫秒，无法比较相对电平")
    band, level, high, peak = _profile(voice, rate)
    _, ref_level, ref_high, ref_peak = _profile(reference, ref_rate)
    # 输入有音高标记但换声后可能已经失声。只能用两边都能听到的帧做比较。
    common = voiced & (level > -50) & (ref_level > -50)
    if common.sum() < 10:
        raise ValueError("两轨共同有声的参照片段不足 100 毫秒")
    ratio, ref_ratio = high - level, ref_high - ref_level
    rel = high - np.percentile(level[common], 90)
    ref_rel = ref_high - np.percentile(ref_level[common], 90)
    excess = rel - ref_rel
    # 两边都要有清楚的非周期高频。弱气声、纯音和有音高区域保持原样。
    strong = ((~voiced) & (ratio >= -5) & (ref_ratio >= -8)
              & (rel >= -19) & (ref_rel >= -27) & (high >= -45) & (ref_high >= -55)
              & (peak < .35) & (ref_peak < .35))
    hits = []
    edges = np.flatnonzero(np.diff(np.r_[False, strong, False])).reshape(-1, 2)
    for a, b in edges:
        if not 2 <= b - a <= 15:
            continue
        # 只减去连续两帧以上确实高出的部分，给原来的齿音留出余量。
        over = excess[a:b] >= 4
        spans = np.flatnonzero(np.diff(np.r_[False, over, False])).reshape(-1, 2)
        for lo, hi in spans + a:
            if hi - lo < 2:
                continue
            if any(_periodic(x[lo * (sr // 100):hi * (sr // 100)], sr)
                   for x, sr in ((voice, rate), (reference, ref_rate))):
                continue
            difference = float(np.median(excess[lo:hi]))
            hits.append(dict(start=int(lo), stop=int(hi), excess_db=round(difference, 3),
                             reduction_db=round(min(3., difference / 2), 3)))
    return hits, band


def _apply(voice, band, rate, hits):
    output = voice.copy()
    hop = rate // 100
    for hit in hits:
        start, stop = hit["start"] * hop, hit["stop"] * hop
        ramp = round(.005 * rate)
        fade = np.sin(np.linspace(0, np.pi / 2, ramp)) ** 2
        envelope = np.ones(stop - start)
        envelope[:ramp], envelope[-ramp:] = fade, fade[::-1]
        gain = 10 ** (-hit["reduction_db"] / 20)
        output[start:stop] -= (1 - gain) * envelope * band[start:stop]
    changed = output != voice
    if not np.isfinite(output).all() or (np.abs(output[changed]) >= 1).any():
        raise ValueError("选中片段没有足够的峰值余量，已取消导出")
    return output


def _digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def export(voice, reference, pitch, destination, *, selection=None):
    """只处理选区内完整的候选。原有文件、分轨及工程配置永不写回。"""
    if destination.exists():
        raise FileExistsError("输出目录已存在，请换一个新目录")
    x, rate, subtype = _read(voice)
    source, ref_rate, _ = _read(reference)
    curve = np.load(pitch, allow_pickle=False)
    if isinstance(curve, np.lib.npyio.NpzFile):
        curve.close()
        raise ValueError("音高文件应为单个 NPY 数组")
    candidates, band = detect(x, rate, source, ref_rate, curve)
    chosen = []
    if selection is not None:
        start, stop = selection
        if type(start) is not int or type(stop) is not int or not 0 <= start < stop <= len(curve):
            raise ValueError("选区需要非负起点和更大的结束帧，且不能超出音高范围")
        chosen = [h for h in candidates if start <= h["start"] and h["stop"] <= stop]
    report = dict(hop_ms=10, rate=rate, frames=len(curve), selection=selection,
                  candidates=candidates, applied=chosen,
                  sha256={k: _digest(p) for k, p in (("voice", voice), ("reference", reference), ("pitch", pitch))})
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        stage = Path(tmp) / "export"
        stage.mkdir()
        dest = stage / "voice.wav"
        if chosen:
            y = _apply(x, band, rate, chosen)
            sf.write(dest, y, rate, subtype=subtype)
            saved, _, _ = _read(dest)
            unchanged = x == y
            if len(saved) != len(x) or not np.array_equal(saved[unchanged], x[unchanged]):
                raise ValueError("保存后长度或区外采样变化，已取消导出")
            if (np.abs(saved[~unchanged]) >= 1).any():
                raise ValueError("保存后出现满幅采样，已取消导出")
        else:
            shutil.copyfile(voice, dest)
        (stage / "report.json").write_text(
            json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8"
        )
        stage.rename(destination)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("voice", type=Path, help="换声后的单声道人声 WAV")
    parser.add_argument("reference", type=Path, help="同起点、同长度的原始人声 WAV")
    parser.add_argument("pitch", type=Path, help="对齐的音高 NPY，每 10 毫秒一个值")
    parser.add_argument("destination", type=Path, help="尚不存在的新目录")
    parser.add_argument("--apply", nargs=2, type=int, metavar=("START", "STOP"), help="只处理选区内完整候选，结束帧不含在内")
    args = parser.parse_args()
    try:
        report = export(args.voice, args.reference, args.pitch, args.destination, selection=args.apply)
    except (ValueError, RuntimeError, OSError, EOFError, BadZipFile) as exc:
        parser.error(f"未改动原件。{exc}")
    for hit in report["candidates"]:
        print(f"{hit['start']/100:.2f}–{hit['stop']/100:.2f} 秒，建议衰减 {hit['reduction_db']:.1f} dB，"
              f"--apply {hit['start']} {hit['stop']}")
    print(f"候选 {len(report['candidates'])} 处，实际处理 {len(report['applied'])} 处。", args.destination / "voice.wav")


if __name__ == "__main__":
    main()
