#!/usr/bin/env python3
"""在新目录导出三段均衡人声。默认关闭，增益全为零时也原样复制。"""

import argparse
import json
import math
from pathlib import Path
import shutil
import tempfile

import numpy as np
from scipy.signal import sosfilt
import soundfile as sf

if __package__:
    from .offline_mix import BLOCK, inspect, measure
else:
    from offline_mix import BLOCK, inspect, measure


def _filters(rate, low_db, mid_db, high_db, mid_hz):
    """低架、高架斜率 S=1，中频峰值滤波器 Q=1，逐节归一化为 SOS。"""
    sections = []
    for kind, hz, gain in (("low", 180, low_db), ("mid", mid_hz, mid_db), ("high", 6500, high_db)):
        if not gain:
            continue
        w = 2 * math.pi * hz / rate
        c, s, a = math.cos(w), math.sin(w), 10 ** (gain / 40)
        if kind == "mid":
            p, q = s * a / 2, s / (2 * a)
            b = [1 + p, -2 * c, 1 - p]
            d = [1 + q, -2 * c, 1 - q]
        else:
            # 对称的低架/高架系数。符号翻转把频响镜像到高频一侧。
            sign = 1 if kind == "low" else -1
            u, v, t = a + 1, a - 1, math.sqrt(2 * a) * s
            h = c * sign
            b = [a * (u - v*h + t), 2 * a * sign * (v - u*h), a * (u - v*h - t)]
            d = [u + v*h + t, -2 * sign * (v + u*h), u + v*h - t]
        sections.append(np.asarray(b + d) / d[0])
    return np.asarray(sections)


def _process(voice, output, before, settings):
    rate, channels = before["rate"], before["channels"]
    if not 16000 <= rate <= 192000:
        raise ValueError("开启均衡需要 16–192 kHz 的 WAV")
    sos = _filters(rate, settings["low_db"], settings["mid_db"], settings["high_db"], settings["mid_hz"])
    # 每个声道独立保留滤波器状态，块边界不重置。浮点中间文件容纳超过满幅的峰值。
    state = np.zeros((len(sos), 2, channels))
    raw = output.parent / "filtered.wav"
    with sf.SoundFile(voice) as src, sf.SoundFile(raw, "w", rate, channels, subtype="FLOAT") as dst:
        for x in src.blocks(blocksize=BLOCK, always_2d=True):
            y, state = sosfilt(sos, x, axis=0, zi=state)
            dst.write(y)

    stats = measure(raw)
    peak = max(stats["dbtp"], 20 * math.log10(stats["sample_peak"]))
    ceiling = settings["ceiling_dbtp"]
    # 整首仅衰减一次，左右声道共用同一个增益。给真峰两位小数的读数留余量。
    trim = min(0., ceiling - peak - .02)
    with sf.SoundFile(raw) as src, sf.SoundFile(output, "w", rate, channels, subtype="FLOAT") as dst:
        for x in src.blocks(blocksize=BLOCK, always_2d=True):
            dst.write(x * 10 ** (trim / 20))
    raw.unlink()
    after = measure(output)
    if (any(before[k] != after[k] for k in ("rate", "frames", "channels"))
            or after["full_scale_samples"] or after["dbtp"] > ceiling
            or after["sample_peak"] > 10 ** (ceiling / 20)):
        raise RuntimeError("均衡后声道、长度或峰值检查未通过")
    return dict(after=after, trim_db=trim, filtered_dbtp=stats["dbtp"])


def export(voice: Path, destination: Path, *, enabled=False, low_db=0., mid_db=0., high_db=0.,
           mid_hz=1500., ceiling_dbtp=-1.5) -> dict:
    """只发布已检查的结果，不修改原人声或已有导出。"""
    if type(enabled) is not bool:
        raise ValueError("enabled 必须是布尔值")
    settings = dict(enabled=enabled, low_db=low_db, mid_db=mid_db, high_db=high_db,
                    mid_hz=mid_hz, ceiling_dbtp=ceiling_dbtp)
    for key, low, high in (("low_db", -12, 12), ("mid_db", -12, 12), ("high_db", -12, 12),
                           ("mid_hz", 300, 5000), ("ceiling_dbtp", -12, -.1)):
        x = settings[key]
        if type(x) not in (float, int) or not low <= x <= high:
            raise ValueError(f"{key} 需为 {low} 到 {high} 之间的数值")
    if destination.exists() or destination.is_symlink():
        raise FileExistsError("输出目录已存在，请选择新目录")
    bypass = not enabled or not (low_db or mid_db or high_db)
    before = inspect(voice)
    report = dict(settings=settings, bypass=bypass, before=before, trim_db=0.)
    with tempfile.TemporaryDirectory(dir=destination.parent) as folder:
        stage = Path(folder) / "result"
        stage.mkdir()
        output = stage / "voice.wav"
        if bypass:
            shutil.copyfile(voice, output)
            report["after"] = inspect(output)
        else:
            report.update(_process(voice, output, before, settings))
        (stage / "report.json").write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")
        stage.rename(destination)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("voice", type=Path, help="单声道或双声道人声 WAV")
    parser.add_argument("destination", type=Path, help="尚不存在的输出目录")
    parser.add_argument("--enable", action="store_true", help="开启均衡")
    parser.add_argument("--low-db", type=float, default=0., help="低频增益，范围 ±12 dB")
    parser.add_argument("--mid-db", type=float, default=0., help="中频增益，范围 ±12 dB")
    parser.add_argument("--high-db", type=float, default=0., help="高频增益，范围 ±12 dB")
    parser.add_argument("--mid-hz", type=float, default=1500., help="中频中心，300–5000 Hz")
    parser.add_argument("--ceiling-dbtp", type=float, default=-1.5, help="真峰上限，−12 到 −0.1 dBTP")
    args = parser.parse_args()
    try:
        result = export(args.voice, args.destination, enabled=args.enable, low_db=args.low_db, mid_db=args.mid_db,
                        high_db=args.high_db, mid_hz=args.mid_hz, ceiling_dbtp=args.ceiling_dbtp)
    except (ValueError, RuntimeError, OSError) as exc:
        parser.error(f"导出失败，原件未改动。{exc}")
    print("均衡未生效，已原样复制" if result["bypass"] else "已均衡", args.destination / "voice.wav")


if __name__ == "__main__":
    main()
