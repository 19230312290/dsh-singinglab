#!/usr/bin/env python3
"""人声动态压缩。默认原样复制，仅在新目录输出 voice.wav 和 report.json。"""

import argparse
from dataclasses import asdict, dataclass
import json
import math
from pathlib import Path
import shutil
import tempfile

import numpy as np
import soundfile as sf

if __package__:
    from . import offline_mix as mix
else:
    import offline_mix as mix


@dataclass(frozen=True)
class Settings:
    enabled: bool = False
    threshold_db: float = -18.
    ratio: float = 2.
    attack_ms: float = 15.
    release_ms: float = 120.
    makeup_db: float = 0.

    def __post_init__(self):
        if type(self.enabled) is not bool:
            raise ValueError("enabled 必须为布尔值")
        for key, low, high in (("threshold_db", -60, 0), ("ratio", 1, 20), ("attack_ms", 1, 200),
                               ("release_ms", 10, 2000), ("makeup_db", -12, 12)):
            value = getattr(self, key)
            if type(value) not in (int, float) or not low <= value <= high:
                raise ValueError(f"{key} 应在 {low} 到 {high} 之间")


def _compress(voice, raw, settings):
    """每约 1 ms 计算一次增益。检测器和包络跨块连续，不改变采样位置。"""
    with sf.SoundFile(voice) as src, sf.SoundFile(
        raw, "w", src.samplerate, src.channels, subtype="FLOAT"
    ) as dest:
        hop = max(1, round(src.samplerate / 1000))
        step_ms = 1000 * hop / src.samplerate
        attack = -math.expm1(-step_ms / settings.attack_ms)
        release = -math.expm1(-step_ms / settings.release_ms)
        memory = np.zeros((4, src.channels))
        reduction = maximum = 0.
        for block in src.blocks(blocksize=hop * 1024, always_2d=True):
            # 约 5 ms 的短时均方，左右声道取较响侧，共用一条增益曲线。
            padded = np.pad(block, ((0, -len(block) % hop), (0, 0)), mode="edge")
            power = np.mean(padded.reshape(-1, hop, src.channels) ** 2, axis=1)
            history = np.vstack((memory, power))
            memory = history[-4:].copy()
            smooth = np.lib.stride_tricks.sliding_window_view(history, 5, axis=0).mean(axis=2)
            level = 10 * np.log10(np.maximum(smooth.max(axis=1), 1e-15))
            # 阈值前后各 3 dB 平滑过渡，阈值上方按压缩比例收窄动态。
            over = level - settings.threshold_db
            targets = np.where(over >= 3, over, np.maximum(0., over + 3) ** 2 / 12)
            targets *= 1 - 1 / settings.ratio
            points = np.empty(len(targets) + 1)
            points[0] = reduction
            for i, target in enumerate(targets, 1):
                reduction += (target - reduction) * (attack if target > reduction else release)
                points[i] = reduction
            maximum = max(maximum, float(points.max()))
            db = np.interp(np.arange(len(block)), np.arange(len(points)) * hop, points)
            dest.write(block * (10 ** ((settings.makeup_db - db) / 20))[:, None])
    return maximum


def export(voice: Path, destination: Path, *, enabled=False, threshold_db=-18., ratio=2.,
           attack_ms=15., release_ms=120., makeup_db=0.) -> dict:
    settings = Settings(enabled, threshold_db, ratio, attack_ms, release_ms, makeup_db)
    if destination.exists() or destination.is_symlink():
        raise FileExistsError("输出目录已存在，请换一个新目录")
    before = mix.inspect(voice)
    bypass = not enabled or (ratio == 1 and makeup_db == 0)
    report = dict(settings=asdict(settings), bypass=bypass, before=before,
                  max_reduction_db=0., trim_db=0.)
    with tempfile.TemporaryDirectory(prefix=".compress-", dir=destination.parent) as tmp:
        stage = Path(tmp) / "export"
        stage.mkdir()
        output = stage / "voice.wav"
        if bypass:
            shutil.copyfile(voice, output)
            report["after"] = mix.inspect(output)
        else:
            raw = Path(tmp) / "raw.wav"
            report["max_reduction_db"] = _compress(voice, raw, settings)
            unprotected = mix.measure(raw)
            # 留出测表四舍五入的余量，所有声道和整首歌只使用同一个防过载增益。
            peak = max(unprotected["dbtp"], 20 * math.log10(unprotected["sample_peak"]))
            trim = min(0., -1.02 - peak)
            if trim:
                with sf.SoundFile(raw) as src, sf.SoundFile(
                    output, "w", src.samplerate, src.channels, subtype="FLOAT"
                ) as dest:
                    for block in src.blocks(blocksize=mix.BLOCK, always_2d=True):
                        dest.write(block * 10 ** (trim / 20))
            else:
                raw.rename(output)
            after = mix.measure(output)
            if (after["dbtp"] > -1 or after["sample_peak"] > 10 ** (-1 / 20)
                    or after["full_scale_samples"]):
                raise ValueError("导出真峰超过安全上限")
            report.update(after=after, trim_db=trim, unprotected_dbtp=unprotected["dbtp"])
        if any(report["after"][k] != before[k] for k in ("frames", "rate", "channels")):
            raise ValueError("导出后时长、采样率或声道数发生变化")
        (stage / "report.json").write_text(json.dumps(report, indent=2, allow_nan=False) + "\n",
                                            encoding="utf-8")
        stage.rename(destination)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("voice", type=Path, help="人声 WAV")
    parser.add_argument("destination", type=Path, help="尚不存在的导出目录")
    parser.add_argument("--enable", action="store_true", help="启用压缩")
    parser.add_argument("--config", type=Path, help="使用之前生成的 report.json")
    parser.add_argument("--threshold-db", type=float, help="阈值，默认 -18 dBFS")
    parser.add_argument("--ratio", type=float, help="压缩比，默认 2")
    parser.add_argument("--attack-ms", type=float, help="起压时间，默认 15 毫秒")
    parser.add_argument("--release-ms", type=float, help="释放时间，默认 120 毫秒")
    parser.add_argument("--makeup-db", type=float, help="补偿增益，默认 0 dB")
    args = parser.parse_args()
    params = {k: v for k, v in vars(args).items() if k in asdict(Settings()) and v is not None}
    try:
        if args.config:
            if args.enable or params:
                parser.error("--config 不能和手动设置同时使用")
            params = json.loads(args.config.read_text(encoding="utf-8-sig"))["settings"]
            if not isinstance(params, dict) or params.keys() != asdict(Settings()).keys():
                raise ValueError("配置字段不完整或不受支持")
        elif params and not args.enable:
            parser.error("调整参数时需要显式添加 --enable")
        else:
            params["enabled"] = args.enable
        report = export(args.voice, args.destination, **params)
    except (OSError, RuntimeError, KeyError, TypeError, ValueError) as exc:
        parser.error(f"导出失败，原件未改动。{exc}")
    print("原样复制" if report["bypass"] else "压缩完成", args.destination / "voice.wav")


if __name__ == "__main__":
    main()
