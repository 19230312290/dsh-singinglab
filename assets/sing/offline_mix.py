#!/usr/bin/env python3
"""离线对比已对齐的无损分轨。默认只复制原混音，不写回歌曲工程。"""

import argparse
from dataclasses import asdict, dataclass
import json
import math
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

import numpy as np
import soundfile as sf

BLOCK = 65536


@dataclass(frozen=True)
class Settings:
    enabled: bool = False
    voice_db: float = 0
    backing_db: float = 0
    ceiling_dbtp: float = -1.5
    require_alignment: bool = False

    def __post_init__(self):
        if type(self.enabled) is not bool:
            raise ValueError("enabled 必须是 true 或 false")
        if type(self.require_alignment) is not bool:
            raise ValueError("require_alignment 必须是 true 或 false")
        for key, low, high in (("voice_db", -60, 24), ("backing_db", -60, 24), ("ceiling_dbtp", -24, -0.1)):
            value = getattr(self, key)
            if type(value) not in (float, int) or not low <= value <= high:
                raise ValueError(f"{key} 必须是 {low} 到 {high} 之间的数值")


def inspect(path: Path) -> dict:
    with sf.SoundFile(path) as audio:
        if audio.format not in ("WAV", "WAVEX") or audio.subtype not in (
            "PCM_U8", "PCM_16", "PCM_24", "PCM_32", "FLOAT", "DOUBLE"
        ):
            raise ValueError(f"{path.name} 需要无损 PCM 或浮点 WAV")
        if audio.channels not in (1, 2):
            raise ValueError(f"{path.name} 只支持单声道或立体声")
        if not audio.frames:
            raise ValueError(f"{path.name} 为空")
        peak = 0.
        frames = 0
        clipped = 0
        for block in audio.blocks(blocksize=BLOCK, always_2d=True):
            if not np.isfinite(block).all():
                raise ValueError(f"{path.name} 含无效采样")
            frames += len(block)
            magnitude = np.abs(block)
            peak = max(peak, float(magnitude.max()))
            clipped += int(np.count_nonzero(magnitude >= 1))
        if frames != audio.frames:
            raise ValueError(f"{path.name} 读取不完整")
        if not peak:
            raise ValueError(f"{path.name} 全程静音")
        return dict(rate=audio.samplerate, channels=audio.channels, frames=frames,
                    sample_peak=peak, full_scale_samples=clipped)


def measure(path: Path) -> dict:
    """只读取 loudnorm 的输入测量值，丢弃它的处理输出。"""
    stats = inspect(path)
    command = ["ffmpeg", "-nostdin", "-hide_banner", "-nostats", "-i", str(path),
               "-af", "loudnorm=print_format=json", "-f", "null", "-"]
    try:
        result = subprocess.run(command, capture_output=True, check=True)
    except (OSError, subprocess.CalledProcessError) as exc:
        raise RuntimeError(f"{path.name} 测量失败，请检查 FFmpeg 和 loudnorm") from exc
    try:
        data = json.JSONDecoder().raw_decode(result.stderr[result.stderr.rindex(b"{"):].decode("utf-8"))[0]
        loudness, peak = float(data["input_i"]), float(data["input_tp"])
    except (KeyError, TypeError, ValueError) as exc:
        raise RuntimeError(f"无法解析 {path.name} 的响度或真峰值") from exc
    if not math.isfinite(peak):
        raise ValueError(f"{path.name} 无法测量真峰值，请检查音量和时长")
    # 短片段可能不满足综合响度的最短积分时间。
    return dict(**stats, lufs=loudness if math.isfinite(loudness) else None, dbtp=peak)


def sum_tracks(voice: Path, backing: Path, raw: Path, settings: Settings) -> None:
    vg, bg = 10 ** (settings.voice_db / 20), 10 ** (settings.backing_db / 20)
    with sf.SoundFile(voice) as v, sf.SoundFile(backing) as b:
        with sf.SoundFile(raw, "w", v.samplerate, max(v.channels, b.channels), subtype="FLOAT") as out:
            for vocals in v.blocks(blocksize=BLOCK, always_2d=True):
                music = b.read(len(vocals), always_2d=True)
                # 单声道等量送到左右声道。调用前已验证两轨等长。
                out.write(vocals * vg + music * bg)


def render(folder: Path, settings: Settings) -> dict:
    before, voice, backing = (folder / name for name in ("before.wav", "voice.wav", "backing.wav"))
    inputs = {p.name: inspect(p) for p in (before, voice, backing)}
    if len({m["rate"] for m in inputs.values()}) != 1:
        raise ValueError("采样率不同，请先把三份 WAV 转为相同采样率")
    if len({m["frames"] for m in inputs.values()}) != 1:
        raise ValueError("时长不同，请先对齐三份 WAV。没有截断或补零")
    if __package__:
        from .track_alignment import check, describe
    else:
        from track_alignment import check, describe
    alignment = check(before, voice, backing)
    if alignment["status"] in ("shifted", "inconsistent") or (
        settings.require_alignment and alignment["status"] == "uncertain"
    ):
        raise ValueError(describe(alignment) + "。未移动音轨或导出混音")
    final = _write_mix(folder, voice, backing, settings)
    return dict(before=measure(before), voice=inputs["voice.wav"], backing=inputs["backing.wav"],
                alignment=alignment, **final)


def _write_mix(folder: Path, voice: Path, backing: Path, settings: Settings) -> dict:
    """仅用于已检查时间对齐的内部副本，混响返回可能已延长并补齐伴奏末尾。"""
    v, b = sf.info(voice), sf.info(backing)
    if v.frames != b.frames or v.samplerate != b.samplerate:
        raise ValueError("混音前的最终分轨长度或采样率不一致")
    raw, output = folder / "sum.wav", folder / "mix.wav"
    sum_tracks(voice, backing, raw, settings)
    summed = measure(raw)
    # 用两种测量中较高的峰值。整首、所有声道共用同一衰减量，不移动采样或改变动态。
    peak = max(summed["dbtp"], 20 * math.log10(summed["sample_peak"]))
    trim_db = min(0., settings.ceiling_dbtp - peak - .02)  # FFmpeg 的测量值保留两位小数
    with sf.SoundFile(raw) as src, sf.SoundFile(
        output, "w", src.samplerate, src.channels, subtype="FLOAT"
    ) as dest:
        for block in src.blocks(blocksize=BLOCK, always_2d=True):
            dest.write(block * 10 ** (trim_db / 20))
    raw.unlink()
    after = measure(output)
    if after["frames"] != v.frames or after["full_scale_samples"] or (
        after["dbtp"] > settings.ceiling_dbtp or after["sample_peak"] > 10 ** (settings.ceiling_dbtp / 20)
    ):
        raise RuntimeError("导出长度或峰值检查未通过")
    return dict(unprotected=summed, trim_db=trim_db, after=after)


def export(reference: Path, destination: Path, settings: Settings = Settings(), *,
           voice: Path | None = None, backing: Path | None = None) -> dict:
    """只在全部读写和检查成功后公开结果目录，失败时只回收本次临时目录。"""
    start = time.perf_counter()
    if destination.exists() or destination.is_symlink():
        raise FileExistsError(f"{destination} 已存在，请换一个新目录")
    if settings.enabled and (voice is None or backing is None):
        raise ValueError("启用混音时需要同时提供 --voice 人声和 --backing 伴奏")
    with tempfile.TemporaryDirectory(prefix=".mix-", dir=destination.parent) as tmp:
        stage = Path(tmp) / "result"
        stage.mkdir()
        if settings.enabled:
            shutil.copyfile(reference, stage / "before.wav")
            shutil.copyfile(voice, stage / "voice.wav")
            shutil.copyfile(backing, stage / "backing.wav")
            report = render(stage, settings)
        else:
            shutil.copyfile(reference, stage / "mix.wav")
            report = dict(bypass=inspect(stage / "mix.wav"))
        report["seconds"] = time.perf_counter() - start
        for name, data in (("config.json", asdict(settings)), ("report.json", report)):
            (stage / name).write_text(json.dumps(data, indent=2, allow_nan=False) + "\n", encoding="utf-8")
        stage.rename(destination)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path, help="已有无损混音 WAV")
    parser.add_argument("destination", type=Path, help="还不存在的输出目录")
    parser.add_argument("--voice", type=Path, help="已对齐的人声 WAV")
    parser.add_argument("--backing", type=Path, help="已对齐的伴奏 WAV")
    parser.add_argument("--config", type=Path, help="读取之前导出的 config.json，默认关闭")
    parser.add_argument("--enable", action="store_true", help="启用独立增益和峰值保护")
    parser.add_argument("--require-alignment", action="store_true", help="无法可靠确认对齐时也停止导出")
    parser.add_argument("--voice-db", type=float)
    parser.add_argument("--backing-db", type=float)
    parser.add_argument("--ceiling-dbtp", type=float)
    args = parser.parse_args()
    levels = {k: v for k, v in vars(args).items() if k in ("voice_db", "backing_db", "ceiling_dbtp") and v is not None}
    try:
        if args.config:
            if args.enable or levels or args.require_alignment:
                parser.error("--config 与手动参数只能选一种")
            settings = Settings(**json.loads(args.config.read_text(encoding="utf-8-sig")))
        else:
            if (levels or args.require_alignment) and not args.enable:
                parser.error("调整增益或峰值需要加 --enable")
            settings = Settings(enabled=args.enable, require_alignment=args.require_alignment, **levels)
        result = export(args.reference, args.destination, settings, voice=args.voice, backing=args.backing)
        if settings.enabled:
            if __package__:
                from .track_alignment import describe
            else:
                from track_alignment import describe
            print(describe(result["alignment"]))
    except (OSError, RuntimeError, ValueError, TypeError) as exc:
        parser.error(f"导出失败，原文件未改动。{exc}")
    print("已混音" if settings.enabled else "原样复制，混音已关闭", args.destination / "mix.wav")


if __name__ == "__main__":
    main()
