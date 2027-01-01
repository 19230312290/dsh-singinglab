"""离线角色预设。处理独立 WAV 副本，不加载声线模型，也不改动歌曲工程。"""

import argparse
import json
from pathlib import Path
import shutil
import tempfile
import time

import numpy as np
import soundfile as sf

if __package__:
    from . import offline_breath, offline_eq, offline_compressor, offline_reverb, offline_mix, track_alignment
else:
    import offline_breath, offline_eq, offline_compressor, offline_reverb, offline_mix, track_alignment

ROLES = {"neutral": "通用", "yn": "如月结那", "my": "九条都", "sr": "新海天",
         "hk": "香坂春风", "na": "结城希亚", "kr": "新海翔", "to": "西奥多·斯特拉托斯"}

# 工程起点，不是训练参数或听审结论。七个模板都不自动启用任何效果。
# 换气衰减 / 低中高频增益、中频中心 / 阈值、压缩比、启动、恢复 / 混响返回、衰减、预延时
_VALUES = {
    "neutral": (3, (0, 0, 0, 1500), (-18, 2, 15, 120), (.10, 1.2, 20)),
    "yn": (2, (0, 0, .5, 1800), (-16, 1.3, 24, 140), (.06, 1., 24)),
    "my": (2, (0, .5, -1, 1500), (-16, 1.5, 18, 150), (.07, 1., 22)),
    "sr": (2.5, (0, -.5, -.5, 2500), (-18, 1.5, 20, 120), (.08, 1.2, 25)),
    "hk": (2, (0, .5, 0, 1800), (-15, 1.4, 22, 130), (.05, .8, 24)),
    "na": (1.5, (-1, .5, 0, 1500), (-16, 1.4, 25, 160), (.05, .8, 28)),
    "kr": (2, (-.5, 0, 0, 1300), (-17, 1.3, 24, 140), (.06, 1., 22)),
    "to": (2, (-.5, 0, -1.5, 1600), (-18, 1.4, 20, 150), (.05, .9, 25)),
}
_CHAIN = {"breath": offline_breath, "eq": offline_eq, "compressor": offline_compressor, "reverb": offline_reverb}
_BOUNDS = {"reduction_db": (0, 9), "low_db": (-12, 12), "mid_db": (-12, 12), "high_db": (-12, 12),
           "mid_hz": (300, 5000), "threshold_db": (-60, 0), "ratio": (1, 20), "attack_ms": (1, 200),
           "release_ms": (10, 2000), "makeup_db": (-12, 12), "wet": (0, .5), "decay_s": (.2, 4),
           "predelay_ms": (0, 120)}


def preset(role="neutral"):
    if not isinstance(role, str) or role not in ROLES:
        raise ValueError("请选择受支持的角色或通用预设")
    breath, (low, mid, high, hz), (threshold, ratio, attack, release), (wet, decay, delay) = _VALUES[role]
    return dict(version=1, role=role, breath=dict(enabled=False, reduction_db=breath),
                eq=dict(enabled=False, low_db=low, mid_db=mid, high_db=high, mid_hz=hz),
                compressor=dict(enabled=False, threshold_db=threshold, ratio=ratio, attack_ms=attack,
                                release_ms=release, makeup_db=0.),
                reverb=dict(enabled=False, wet=wet, decay_s=decay, predelay_ms=delay))


def _validate(config):
    if (type(config) is not dict or type(config.get("version")) is not int or config["version"] != 1
            or config.keys() != preset().keys()):
        raise ValueError("需要完整的第 1 版调音预设")
    template = preset(config["role"])
    for effect in _CHAIN:
        section = config[effect]
        if (type(section) is not dict or section.keys() != template[effect].keys()
                or type(section["enabled"]) is not bool):
            raise ValueError(f"{effect} 的开关或参数不完整，请重新另存预设")
        for key, value in section.items():
            if key == "enabled":
                continue
            lo, hi = _BOUNDS[key]
            if type(value) not in (float, int) or not lo <= value <= hi:
                raise ValueError(f"{key} 应为 {lo} 到 {hi} 之间的数值")
    return config


def _unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("预设含重复的设置项")
    return result


def load(path: Path):
    if path.stat().st_size > 65536:
        raise ValueError("预设文件过大，请选择导出的 config.json")
    return _validate(json.loads(path.read_text(encoding="utf-8-sig"), object_pairs_hook=_unique))


def save(path: Path, config):
    data = json.dumps(_validate(config), indent=2, ensure_ascii=False, allow_nan=False)
    with path.open("x", encoding="utf-8") as f:
        f.write(data + "\n")


def _duplicate(a, b):
    """只比较解码后的采样，文件名、标签和单声道复制成双声道不影响判断。"""
    with sf.SoundFile(a) as left, sf.SoundFile(b) as right:
        if left.frames != right.frames or left.samplerate != right.samplerate:
            return False
        for x in left.blocks(blocksize=offline_mix.BLOCK, always_2d=True):
            y = right.read(len(x), always_2d=True)
            if len(y) != len(x) or not np.all(x == y):
                return False
    return True


def _padded(source, target, frames):
    if not frames:
        return source
    with sf.SoundFile(source) as src, sf.SoundFile(
        target, "w", src.samplerate, src.channels, subtype="DOUBLE"
    ) as dest:
        for block in src.blocks(blocksize=offline_mix.BLOCK, always_2d=True):
            dest.write(block)
        dest.write(np.zeros((frames, src.channels)))
    return target


def export(voice: Path, destination: Path, config, *, reference=None, backing=None):
    """按固定顺序处理。只有原始分轨时间一致，才允许在末尾延长混响。"""
    start = time.perf_counter()
    settings = _validate(config)
    if destination.exists() or destination.is_symlink():
        raise FileExistsError("输出目录已存在，请另选一个新目录")
    if (reference is None) != (backing is None):
        raise ValueError("混音需要同时选择原混音和伴奏")
    mixed = reference is not None
    if mixed and any(a.samefile(b) for a, b in ((voice, backing), (voice, reference), (reference, backing))):
        raise ValueError("三份音轨不能是同一文件")
    report = dict(output="mix.wav" if mixed else "voice.wav", bypass=True,
                  alignment=None, tail_samples=0, **dict.fromkeys(_CHAIN))
    with tempfile.TemporaryDirectory(prefix=".studio-", dir=destination.parent) as tmp:
        work = Path(tmp)
        result = work / "result"
        result.mkdir()
        save(result / "config.json", settings)
        current = shutil.copyfile(voice, work / "original.wav")
        original = offline_mix.inspect(current)
        if mixed:
            reference = shutil.copyfile(reference, work / "reference.wav")
            backing = shutil.copyfile(backing, work / "backing.wav")
            for path in (reference, backing):
                offline_mix.inspect(path)
            if any(_duplicate(a, b) for a, b in (
                (reference, backing), (current, backing), (reference, current)
            )):
                raise ValueError("发现内容相同的音轨。请分别选择人声、伴奏和原混音")
            check = track_alignment.check(reference, current, backing)
            if check["status"] != "aligned":
                raise ValueError(track_alignment.describe(check) + "。请重新选择同一次导出的三轨")
            report["alignment"] = check

        for key, module in _CHAIN.items():
            if not settings[key]["enabled"]:
                continue
            stage = work / key
            step = module.export(current, stage, **settings[key])
            report[key] = step
            applied = bool(step["applied"]) if key == "breath" else not step["bypass"]
            if key == "compressor" and not (
                step["max_reduction_db"] or step["trim_db"] or settings[key]["makeup_db"]
            ):
                # 仅打开开关而未触发压缩时，不要重做原混音或改变原文件的精度。
                applied = False
                step["bypass"] = True
            if applied:
                report["bypass"] = False
                if key == "reverb":
                    report["tail_samples"] = step["tail_samples"]
                current = stage / "voice.wav"

        output = result / "voice.wav"
        current.rename(output)
        after = offline_mix.inspect(output)
        if (after["rate"] != original["rate"] or after["channels"] != original["channels"]
                or after["frames"] != original["frames"] + report["tail_samples"]):
            raise RuntimeError("人声导出长度或格式发生意外变化")
        if mixed:
            if report["bypass"]:
                reference.rename(result / "mix.wav")
            else:
                music = _padded(backing, work / "extended.wav", report["tail_samples"])
                report["mix"] = offline_mix._write_mix(result, output, music, offline_mix.Settings(enabled=True))
        report["seconds"] = time.perf_counter() - start
        (result / "report.json").write_text(
            json.dumps(report, ensure_ascii=False, allow_nan=False, indent=2) + "\n", encoding="utf-8")
        result.rename(destination)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("voice", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--config", type=Path, help="使用另存的调音预设")
    parser.add_argument("--role", choices=ROLES, help="选择预设，不会切换模型")
    parser.add_argument("--enable", nargs="+", choices=_CHAIN, help="只开启指定的效果")
    parser.add_argument("--reference", type=Path)
    parser.add_argument("--backing", type=Path)
    args = parser.parse_args()
    if args.config and (args.role or args.enable):
        parser.error("导入预设时请直接使用其中的角色与开关")
    try:
        config = load(args.config) if args.config else preset(args.role or "neutral")
        for effect in args.enable or ():
            config[effect]["enabled"] = True
        report = export(args.voice, args.destination, config, reference=args.reference, backing=args.backing)
    except (OSError, ValueError, RuntimeError) as exc:
        parser.error(f"未导出。{exc}")
    print("原样复制" if report["bypass"] else "已处理", args.destination / report["output"])


if __name__ == "__main__":
    main()
