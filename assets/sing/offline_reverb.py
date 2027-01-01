"""独立人声混响。关闭时复制原件，开启时保留完整干声和独立的混响尾音。"""

import argparse
import json
import math
from pathlib import Path
import shutil
import tempfile

import numpy as np
from scipy import fft, signal
import soundfile as sf

if __package__:
    from . import offline_mix as mix
else:
    import offline_mix as mix


def _impulse(rate, decay_s, predelay_ms):
    """有限长度的小房间响应。归一化能量，左右声道使用同一响应，保留原有声像。"""
    delay = round(rate * predelay_ms / 1000)
    n = round(rate * decay_s)
    t = np.arange(n) / rate
    rng = np.random.default_rng(91573)
    noise = rng.standard_normal(n)
    # 起初低密度的早期反射逐渐过渡到稠密的混响。高频比中低频衰减快。
    body = signal.sosfilt(signal.butter(2, 3900, fs=rate, output="sos"), noise)
    tail = body + (noise - body) * np.exp(-5 * t / decay_s)
    tail *= np.minimum(t / .025, 1.) * np.exp(-math.log(1000) * t / decay_s)
    fade = round(rate * .01)
    tail[-fade:] *= np.linspace(1., 0., fade)
    tail /= np.linalg.norm(tail)
    for ms, gain in ((8, .33), (13, -.28), (21, .22), (34, .15)):
        tail[round(rate * ms / 1000)] += gain
    return np.pad(tail / np.linalg.norm(tail), (delay, 0))


def _render(voice, raw, settings, info):
    """分块重叠相加，只保留尚未写出的尾音。"""
    ir = _impulse(info["rate"], settings["decay_s"], settings["predelay_ms"])
    size = fft.next_fast_len(mix.BLOCK + len(ir) - 1)
    response = fft.rfft(ir, size)[:, None]
    overlap = np.zeros((len(ir) - 1, info["channels"]))
    with sf.SoundFile(voice) as src, sf.SoundFile(
        raw, "w", src.samplerate, src.channels, subtype="FLOAT"
    ) as dest:
        for x in src.blocks(blocksize=mix.BLOCK, always_2d=True):
            # 保留完整干声，wet 只决定返回量，不在两路之间做线性互换。
            wet = fft.irfft(fft.rfft(x, size, axis=0) * response, size, axis=0)
            wet[:len(overlap)] += overlap
            dest.write(x + settings["wet"] * wet[:len(x)])
            overlap[:] = wet[len(x):len(x) + len(overlap)]
        dest.write(settings["wet"] * overlap)
    return len(overlap)


def export(voice: Path, destination: Path, *, enabled=False, wet=.1, decay_s=1.2, predelay_ms=20.):
    if type(enabled) is not bool:
        raise ValueError("enabled 必须为布尔值")
    settings = dict(enabled=enabled, wet=wet, decay_s=decay_s, predelay_ms=predelay_ms)
    for key, low, high in (("wet", 0, .5), ("decay_s", .2, 4.), ("predelay_ms", 0, 120)):
        value = settings[key]
        if type(value) not in (int, float) or not low <= value <= high:
            raise ValueError(f"{key} 需要在 {low} 到 {high} 之间")
    if destination.exists() or destination.is_symlink():
        raise FileExistsError("输出目录已存在，请选择新目录")
    before = mix.inspect(voice)
    bypass = not enabled or wet == 0
    report = dict(settings=settings, before=before, bypass=bypass, tail_samples=0, trim_db=0.)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        stage = Path(tmp) / "export"
        stage.mkdir()
        out = stage / "voice.wav"
        if bypass:
            shutil.copyfile(voice, out)
            report["after"] = mix.inspect(out)
        else:
            if not 16000 <= before["rate"] <= 192000:
                raise ValueError("启用混响时需要 16–192 kHz 的人声")
            raw = Path(tmp) / "sum.wav"
            tail = _render(voice, raw, settings, before)
            unprotected = mix.measure(raw)
            peak = max(unprotected["dbtp"], 20 * math.log10(unprotected["sample_peak"]))
            trim = min(0., -1.52 - peak)
            with sf.SoundFile(raw) as src, sf.SoundFile(
                out, "w", src.samplerate, src.channels, subtype="FLOAT"
            ) as dest:
                for x in src.blocks(blocksize=mix.BLOCK, always_2d=True):
                    dest.write(x * 10 ** (trim / 20))
            after = mix.measure(out)
            if (after["frames"] != before["frames"] + tail or after["rate"] != before["rate"]
                    or after["channels"] != before["channels"] or after["full_scale_samples"]
                    or after["dbtp"] > -1.5 or after["sample_peak"] > 10 ** (-1.5 / 20)):
                raise ValueError("导出后长度、格式或峰值检查失败")
            report.update(after=after, trim_db=trim, tail_samples=tail)
        (stage / "report.json").write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")
        stage.rename(destination)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("voice", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--enable", action="store_true", help="开启混响")
    parser.add_argument("--wet", type=float, default=.1, help="混响返回量 0–0.5")
    parser.add_argument("--decay-s", type=float, default=1.2, help="衰减 0.2–4 秒")
    parser.add_argument("--predelay-ms", type=float, default=20., help="预延时 0–120 毫秒")
    args = parser.parse_args()
    try:
        result = export(args.voice, args.destination, enabled=args.enable, wet=args.wet,
                        decay_s=args.decay_s, predelay_ms=args.predelay_ms)
    except (OSError, ValueError, RuntimeError) as exc:
        parser.error(f"原件未改动。{exc}")
    print("原样复制" if result["bypass"] else "已保留混响尾音", args.destination / "voice.wav")


if __name__ == "__main__":
    main()
