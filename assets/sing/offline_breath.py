#!/usr/bin/env python3
"""扫描独立人声中的疑似换气。默认原样复制，启用后只减轻候选内的声音。"""

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import tempfile

import numpy as np
import soundfile as sf

BLOCK = 256  # 每块 256 个 10 毫秒帧，另外读取两侧的分析上下文。


def _features(frames, hop):
    """30 ms 窗测周期与频谱，中心 10 ms 定位音量。"""
    centered = frames - frames.mean(axis=1, keepdims=True)
    level = 10 * np.log10(np.mean(centered[:, hop:2 * hop] ** 2, axis=1) + 1e-15)
    spectrum = np.abs(np.fft.rfft(centered * np.hanning(3 * hop))) ** 2
    total = np.maximum(spectrum.sum(axis=1), 1e-15)
    # 30 ms 窗每格 100/3 Hz。排除低频底噪、齿音和突出的单频。
    middle = spectrum[:, 11:135].sum(axis=1) / total
    high = spectrum[:, 135:].sum(axis=1) / total
    peak = spectrum.max(axis=1) / total

    # 检查 1–14 ms 延迟的归一化相关，避免把较轻的元音当作气声。
    lags = np.arange(round(hop * .1), round(hop * 1.4) + 1)
    energy = np.cumsum(np.pad(centered ** 2, ((0, 0), (1, 0))), axis=1)
    norm = np.sqrt(energy[:, 3 * hop - lags] * (energy[:, -1:] - energy[:, lags]))
    correlation = np.fft.irfft(abs(np.fft.rfft(centered, n=6 * hop)) ** 2)
    periodic = np.max(correlation[:, lags] / np.maximum(norm, 1e-15), axis=1)
    return level, middle, high, peak, periodic


def _scan(src):
    if src.format not in ("WAV", "WAVEX") or src.subtype not in (
        "PCM_16", "PCM_24", "PCM_32", "FLOAT", "DOUBLE"
    ) or src.channels not in (1, 2):
        raise ValueError("需要单声道或立体声无损 WAV")
    rate = src.samplerate
    if not 16000 <= rate <= 96000 or rate % 100:
        raise ValueError("采样率需在 16000 到 96000 Hz，每 10 毫秒为整数个采样")
    hop = rate // 100
    count = len(src) // hop
    if not count:
        raise ValueError("人声为空或不足 10 毫秒")
    levels = np.empty(count)
    voiced = np.zeros(count, dtype=bool)
    noise = np.ones(count, dtype=bool)
    for i in range(0, count, BLOCK):
        j = min(count, i + BLOCK)
        lo, hi = max(0, (i - 1) * hop), min(len(src), (j + 1) * hop)
        src.seek(lo)
        data = src.read(hi - lo, always_2d=True)
        if len(data) != hi - lo or not np.isfinite(data).all() or np.max(np.abs(data)) > 1:
            raise ValueError("人声读取不完整，或采样含非有限值、超过满幅")
        data = np.pad(data, ((lo - (i - 1) * hop, (j + 1) * hop - hi), (0, 0)))
        levels[i:j] = -150.
        for x in data.T:
            windows = np.lib.stride_tricks.sliding_window_view(x, 3 * hop)[::hop]
            level, middle, high, peak, periodic = _features(windows, hop)
            levels[i:j] = np.maximum(levels[i:j], level)
            audible = level >= -60
            voiced[i:j] |= audible & (periodic >= .6)
            # 任一可听声道出现字音或齿音时，两侧都不动。反相立体声不会相互抵消。
            noise[i:j] &= ~audible | ((periodic < .47) & (peak < .22) & (middle >= .47) & (high <= .5))

    if levels.max() <= -140:
        raise ValueError("未找到可分析的人声，请检查静音轨")
    if voiced.sum() < 10:
        return [], "有周期的参考音不足 100 毫秒，已保留原声"
    anchor = np.percentile(levels[voiced], 90)
    active = noise & (levels >= max(-60, anchor - 40)) & (levels <= anchor - 9)
    context = voiced & (levels >= anchor - 20)
    edges = np.flatnonzero(np.diff(np.r_[False, active, False])).reshape(-1, 2)
    candidates = []
    for start, stop in edges:
        # 需要前后都能找到发声，跳过短促字头、长噪声、录音头尾。
        if not 10 <= stop - start <= 65:
            continue
        if context[max(0, start - 65):start].sum() < 3 or context[stop:stop + 65].sum() < 3:
            continue
        # 候选末尾应有低谷。连续接上元音的摩擦音往往是下个字的声母。
        tail = levels[stop - 2:stop + 4]
        valley = np.flatnonzero(tail <= anchor - 30)
        if not len(valley) or voiced[stop:stop - 2 + valley[0]].any():
            continue
        # 尾字可能比可检测的周期多拖几十毫秒。保留前 40 ms，
        # 再把末端 20 ms 留给下一个字。最短的 100 ms 候选还剩 40 ms。
        candidates.append({"start": int(start + 4), "stop": int(stop - 2)})
    return candidates, None if candidates else "未检测到符合条件的换气，已保留原声"


def _protect(candidates, pitch_guide, count):
    """按已对齐的 10 ms 音高轨避开有声帧，额外留出两侧过渡。"""
    if isinstance(pitch_guide, (list, tuple)) and any(isinstance(v, (bool, np.bool_)) for v in pitch_guide):
        raise ValueError("音高轨应使用赫兹数值，不能使用布尔值")
    guide = np.asarray(pitch_guide)
    if guide.shape != (count,) or guide.dtype.kind not in "fiu":
        raise ValueError(f"音高轨需与人声对齐，包含 {count} 个 10 毫秒帧，不能自动拉伸或截断")
    if not np.isfinite(guide).all() or (guide < 0).any():
        raise ValueError("音高轨需要非负有限数值。无音高帧填 0")
    voiced = guide > 0
    # 分析窗跨越相邻帧，过渡处的音高检测也可能晚一帧。两侧各保护 20 ms。
    protect = np.lib.stride_tricks.sliding_window_view(np.pad(voiced, 2), 5).any(axis=-1)
    safe = []
    skipped = 0
    for item in candidates:
        start, stop = item["start"], item["stop"]
        free = ~protect[start:stop]
        edges = np.flatnonzero(np.diff(np.r_[False, free, False])).reshape(-1, 2)
        skipped += stop - start
        for a, b in edges:
            if b - a >= 3:
                safe.append({"start": int(start + a), "stop": int(start + b)})
                skipped -= int(b - a)
    details = dict(mask_sha256=hashlib.sha256(voiced.tobytes()).hexdigest(),
                   voiced_frames=int(voiced.sum()), margin_ms=20, skipped_frames=skipped)
    return safe, details


def _gain(start, stop, hop, reduction_db):
    fade = round(1.5 * hop)
    # 两边各 15 ms，端点和紧邻样本间的阶差保留。
    curve = np.ones((stop - start) * hop)
    ramp = np.sin(np.linspace(0, np.pi / 2, fade)) ** 2
    curve[:fade], curve[-fade:] = ramp, ramp[::-1]
    return 10 ** (-reduction_db / 20 * curve)


def _process(src, dest, applied, reduction_db):
    hop = src.samplerate // 100
    src.seek(0)
    with sf.SoundFile(dest, "w", src.samplerate, src.channels, subtype=src.subtype) as out:
        for item in applied:
            start, stop = item["start"], item["stop"]
            while src.tell() < start * hop:
                block = src.read(min(65536, start * hop - src.tell()), always_2d=True)
                if not len(block):
                    raise ValueError("处理期间输入读取中断")
                out.write(block)
            frames = src.read((stop - start) * hop, always_2d=True)
            out.write(frames * _gain(start, stop, hop, reduction_db)[:, None])
        for block in src.blocks(blocksize=65536):
            out.write(block)

    # 回读实际落盘的结果。按输入精度容许一次量化，区外必须逐样相同。
    src.seek(0)
    with sf.SoundFile(dest) as saved:
        if (len(saved), saved.samplerate, saved.channels, saved.subtype) != (
            len(src), src.samplerate, src.channels, src.subtype
        ):
            raise ValueError("导出后音频格式或长度发生变化")
        for item in [*applied, {"start": None}]:
            limit = len(src) if item["start"] is None else item["start"] * hop
            while src.tell() < limit:
                n = min(65536, limit - src.tell())
                a, b = src.read(n), saved.read(n)
                if len(a) != n or not np.array_equal(a, b):
                    raise ValueError("处理区外有采样变化")
            if item["start"] is None:
                break
            n = (item["stop"] - item["start"]) * hop
            a, b = src.read(n, always_2d=True), saved.read(n, always_2d=True)
            scale = _gain(item["start"], item["stop"], hop, reduction_db)
            tolerance = {"PCM_16": 2**-15, "PCM_24": 2**-23, "PCM_32": 2**-31,
                         "FLOAT": 2**-23, "DOUBLE": 1e-14}[src.subtype]
            if len(b) != n or not np.allclose(b, a * scale[:, None], rtol=0, atol=tolerance):
                raise ValueError("回读时衰减量不符")
            if (np.abs(b[b != a]) >= 1).any():
                raise ValueError("处理后出现新增满幅点")


def export(voice: Path, destination: Path, *, enabled=False, reduction_db=3.0, selection=None,
           pitch_guide=None):
    """输出 voice.wav 和 report.json。选区以 10 ms 为单位，左闭右开。"""
    if type(enabled) is not bool or type(reduction_db) not in (float, int) or not 0 <= reduction_db <= 9:
        raise ValueError("enabled 应为布尔值，衰减量应在 0–9 分贝之间")
    if destination.exists() or destination.is_symlink():
        raise FileExistsError("目标已存在，请改用新目录")
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        stage = Path(tmp) / "result"
        stage.mkdir()
        dest = stage / "voice.wav"
        original = Path(tmp) / "input.wav"
        shutil.copyfile(voice, original)
        with sf.SoundFile(original) as src:
            candidates, message = _scan(src)
            count = len(src) // (src.samplerate // 100)
            guide = None
            if pitch_guide is not None:
                candidates, guide = _protect(candidates, pitch_guide, count)
                if not candidates and guide["skipped_frames"]:
                    message = "候选与音高保护范围重叠，所余片段不足 30 毫秒，已保留原声"
            if selection is not None and (
                not isinstance(selection, (list, tuple)) or len(selection) != 2
                or any(type(i) is not int for i in selection) or not 0 <= selection[0] < selection[1] <= count
            ):
                raise ValueError("选区需要两个整数帧号，且起点、终点必须位于人声范围内")
            lo, hi = selection if selection is not None else (0, count)
            applied = []
            if enabled and reduction_db:
                for candidate in candidates:
                    start, stop = max(lo, candidate["start"]), min(hi, candidate["stop"])
                    if stop - start >= 3:
                        applied.append({"start": start, "stop": stop})
                if not applied and candidates:
                    message = "选区与换气候选没有至少 30 毫秒的交集，已保留原声"
            if applied:
                _process(src, dest, applied, reduction_db)
            with original.open("rb") as stream:
                sha = hashlib.file_digest(stream, "sha256").hexdigest()
            report = dict(enabled=enabled, reduction_db=reduction_db, hop_ms=10, frames=count,
                          rate=src.samplerate, channels=src.channels, sha256=sha,
                          selection=list(selection) if selection is not None else None,
                          guide=guide, candidates=candidates, applied=applied, message=message)
        if not applied:
            original.rename(dest)
        (stage / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        stage.rename(destination)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("voice", type=Path, help="独立人声 WAV")
    parser.add_argument("destination", type=Path, help="新输出目录")
    parser.add_argument("--enable", action="store_true", help="减轻换气。默认只扫描")
    parser.add_argument("--reduction-db", type=float, default=3, help="衰减量，0–9 分贝")
    parser.add_argument("--selection", type=int, nargs=2, metavar=("START", "STOP"),
                        help="只处理选区与候选重叠的部分。单位 10 毫秒，不含结束帧")
    parser.add_argument("--pitch-guide", type=Path,
                        help="已对齐的音高轨 JSON 数组，每 10 毫秒一个赫兹值，无音高填 0")
    args = parser.parse_args()
    try:
        pitch = None
        if args.pitch_guide is not None:
            pitch = json.loads(args.pitch_guide.read_text(encoding="utf-8-sig"))
            if not isinstance(pitch, list):
                raise ValueError("音高轨应为 JSON 数组")
        info = export(args.voice, args.destination, enabled=args.enable, reduction_db=args.reduction_db,
                      selection=args.selection, pitch_guide=pitch)
    except (OSError, RuntimeError, ValueError) as exc:
        parser.error(f"导出失败，原件未改动。{exc}")
    for hit in info["candidates"]:
        print(f"{hit['start']/100:.2f}–{hit['stop']/100:.2f} 秒，--selection {hit['start']} {hit['stop']}")
    if info["message"]:
        print(info["message"])
    print(f"候选 {len(info['candidates'])} 处，实际处理 {len(info['applied'])} 处。", args.destination / "voice.wav")


if __name__ == "__main__":
    main()
