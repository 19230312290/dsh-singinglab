"""多轨分轨与试听共用的离线混音。原件只读，全部核验后才公开输出目录。"""

from contextlib import ExitStack
from copy import deepcopy
import json
import math
from pathlib import Path
import shutil
import tempfile
import time

import numpy as np
import soundfile as sf

if __package__:
    from . import ensemble_project as project
    from . import offline_breath, offline_deess, offline_mix, studio_presets
else:
    import ensemble_project as project
    import offline_breath
    import offline_deess
    import offline_mix
    import studio_presets

BLOCK = offline_mix.BLOCK
CEILING = -1.5


def _channels(doc):
    return {**{t["id"]: t for t in doc["tracks"]}, "backing": doc["backing"]}


def participants(doc):
    """静音优先。多人独听时按轨道顺序列出实际送入总线的轨道。"""
    rows = _channels(doc)
    solo = any(t["solo"] for t in rows.values())
    return [key for key, t in rows.items() if not t["mute"] and (not solo or t["solo"])]


def _check(cancel):
    if cancel is not None and cancel.is_set():
        raise InterruptedError("已取消混音，之前的成品和换声缓存均已保留")


def _sources(root, doc, stems):
    project.verify(root, doc)
    if set(stems) != {t["id"] for t in doc["tracks"]}:
        raise ValueError("分轨与本次角色列表不一致，请重新生成")
    stems = {k: Path(p) for k, p in stems.items()}
    paths = {**stems, "backing": root / doc["media"]["backing"]["path"]}
    seen = []
    for path in paths.values():
        if any(path.samefile(other) for other in seen):
            raise ValueError("多条分轨指向同一文件，请检查绑定")
        seen.append(path)
    cache = (root / "cache").resolve()
    if any(p.resolve().is_relative_to(cache) or p.absolute().is_relative_to(root.absolute() / "cache")
           for p in stems.values()):
        if __package__:
            from . import ensemble_render
        else:
            import ensemble_render
        current = ensemble_render.cached(root, doc)
        if any(p.resolve() != current[k].resolve() for k, p in stems.items()):
            raise ValueError("工程分工或换声参数已变，请重新生成")
    return paths


def _inspect(path, doc):
    """未分到歌词的轨道可以全静音。短读、采样错误不能当成静音补齐。"""
    with sf.SoundFile(path) as f:
        if (f.format not in ("WAV", "WAVEX") or f.channels not in (1, 2)
                or f.subtype not in ("PCM_U8", "PCM_16", "PCM_24", "PCM_32", "FLOAT", "DOUBLE")):
            raise ValueError("分轨需要单声道或立体声 WAV")
        if f.frames != doc["frames"] or f.samplerate != doc["rate"]:
            raise ValueError("分轨长度或采样率与工程不符，未拉伸、截断或补齐")
        first, peak = None, 0.
        for block in f.blocks(BLOCK, always_2d=True):
            if not np.isfinite(block).all():
                raise ValueError("分轨包含无效采样")
            peak = max(peak, float(np.max(np.abs(block))))
            if first is None and peak:
                first = f.tell() - len(block) + int(np.flatnonzero(np.any(block != 0, axis=1))[0])
        if f.tell() != f.frames:
            raise OSError("未完整读取分轨")
    return first, peak


def _periodic(samples, hop):
    """只算有声保护掩码，不把相关性当成音高数值。"""
    count = len(samples) // hop
    out = np.empty(count, dtype=bool)
    for i in range(0, count, 256):
        j = min(count, i + 256)
        left, right = (i - 1) * hop, (j + 1) * hop
        clip = samples[max(left, 0):right]
        padded = np.pad(clip, (max(0, -left), max(0, right - len(samples))))
        windows = np.lib.stride_tricks.sliding_window_view(padded, 3 * hop)[::hop]
        level, _, _, _, periodic = offline_breath._features(windows, hop)
        out[i:j] = (level > -60) & (periodic >= .55)
    return out


def _deess(path, original, target, rate):
    """在应用时间微调之前比较同一时基的人声。只对两边都无明显周期的完整候选下手。"""
    if not 16000 <= rate <= 96000 or rate % 100 or sf.info(path).channels != 1:
        return path, {"applied": [], "reason": "齿音处理需要 16–96 kHz 且每 10 毫秒为整数采样的单声道人声"}
    voice, _ = sf.read(path)
    ref, _ = sf.read(original, always_2d=True)
    ref = ref.mean(axis=1)
    hop = rate // 100
    if len(voice) < 10 * hop:
        return path, {"applied": [], "reason": "声音过短，未处理齿音"}
    guard = _periodic(voice, hop) | _periodic(ref, hop)
    guard = np.lib.stride_tricks.sliding_window_view(np.pad(guard, 1), 3).any(axis=1)
    try:
        hits, band = offline_deess.detect(voice, rate, ref, rate, guard.astype(np.uint8))
    except ValueError as exc:
        return path, {"applied": [], "reason": f"保留原齿音。{exc}"}
    if hits:
        processed = offline_deess._apply(voice, band, rate, hits)
        processed[voice == 0] = 0  # 不把相邻的齿音扩散到未分配的静音段。
        sf.write(target, processed, rate, subtype="FLOAT")
        path = target
    return path, dict(applied=hits, hop_ms=10, protection="periodicity in either input, ±10 ms")


def _effects(root, work, doc, key, row, path, first, dry, warnings):
    if key == "backing" or dry or row["bypass"] or first is None:
        return path, {"bypass": True}
    info = {}
    if row["deess"]:
        path, detail = _deess(path, root / doc["media"]["voice"]["path"], work / "deess.wav", doc["rate"])
        info["deess"] = detail
        if detail.get("reason"):
            warnings.append(row["name"] + " · " + detail["reason"])
    if any(row["effects"][effect]["enabled"] for effect in ("breath", "eq", "compressor", "reverb")):
        result = work / "fx"
        info["preset"] = studio_presets.export(path, result, row["effects"])
        path = result / "voice.wav"
    info["bypass"] = not (info.get("deess", {}).get("applied") or not info.get("preset", {}).get("bypass", True))
    return path, info


def _write_zeros(out, count):
    if count < 0:
        raise ValueError("分轨延长量无效")
    while count > 0:
        n = min(count, BLOCK)
        out.write(np.zeros((n, out.channels)))
        count -= n


def _pan(row):
    # 中间位置保留源声道电平，向一侧推时只减另一侧。单声道先等量复制到左右。
    p = row.get("pan", 0.)
    return 10 ** (row["gain_db"] / 20) * np.array([1 - max(0., p), 1 + min(0., p)])


def _stem(source, output, row, total, first, cancel):
    offset = row["offset"]
    gain = _pan(row)
    with sf.SoundFile(source) as src, sf.SoundFile(output, "w", src.samplerate, 2, subtype="FLOAT") as out:
        _write_zeros(out, max(0, offset))
        src.seek(min(src.frames, max(0, -offset)))
        for block in src.blocks(BLOCK, always_2d=True):
            _check(cancel)
            # 消除分块 FFT 的数值底噪，保住角色第一次进入前的绝对静音。
            if first is not None:
                block[:max(0, first - (src.tell() - len(block)))] = 0
            out.write(block * gain)
        if out.tell() != src.frames + offset:
            raise OSError("处理后分轨长度不符")
        _write_zeros(out, total - out.tell())


def _raw(path, output, total):
    with sf.SoundFile(path) as src:
        if total == src.frames:
            shutil.copyfile(path, output)
            return
        with sf.SoundFile(output, "w", src.samplerate, src.channels, subtype=src.subtype) as dest:
            for block in src.blocks(BLOCK, always_2d=True):
                dest.write(block)
            _write_zeros(dest, total - src.frames)


def _sum(stage, report, cancel):
    """从已落盘的浮点分轨重组，避免用量化前的数组制作另一份不同的参考。"""
    peak = {k: 0. for k in report["files"]}
    with ExitStack() as ctx:
        tracks = {k: ctx.enter_context(sf.SoundFile(stage / name)) for k, name in report["files"].items()}
        out = ctx.enter_context(sf.SoundFile(stage / report["reference"], "w", report["rate"], 2, subtype="FLOAT"))
        for start in range(0, report["frames"], BLOCK):
            _check(cancel)
            n = min(BLOCK, report["frames"] - start)
            mix = np.zeros((n, 2))
            for k, f in tracks.items():
                data = f.read(n, always_2d=True)
                if len(data) != n or not np.isfinite(data).all():
                    raise OSError("分轨回读失败，请检查剩余空间")
                peak[k] = max(peak[k], float(np.abs(data).max()))
                if k in report["active"]:
                    mix += data
            out.write(mix)
    report["stem_peaks"] = peak
    if any(p >= 1 for p in peak.values()):
        report["warnings"].append("有浮点分轨达到或超过满幅，请在混音软件中留出余量")


def _master(stage, report, cancel):
    _check(cancel)
    ref, out = stage / report["reference"], stage / report["mix"]
    before = offline_mix.measure(ref)
    loudest = max(before["dbtp"], 20 * math.log10(before["sample_peak"]))
    trim = min(0., CEILING - .02 - loudest)
    _check(cancel)
    if trim:
        with sf.SoundFile(ref) as src, sf.SoundFile(out, "w", src.samplerate, 2, subtype="FLOAT") as dest:
            for block in src.blocks(BLOCK, always_2d=True):
                _check(cancel)
                dest.write(block * 10 ** (trim / 20))
        after = offline_mix.measure(out)
    else:
        shutil.copyfile(ref, out)
        after = before
    if (after["frames"] != report["frames"] or after["rate"] != report["rate"]
            or after["channels"] != 2 or after["full_scale_samples"]
            or after["dbtp"] > CEILING or after["sample_peak"] > 10 ** (CEILING / 20)):
        raise RuntimeError("混音长度或峰值核验失败")
    report["bus"] = dict(before=before, after=after, trim_db=trim, ceiling_dbtp=CEILING,
                         delay_samples=0, compression=False, limiter=False)


def export(root: Path, doc: dict, stems: dict[str, Path], destination: Path, *, dry=False, cancel=None):
    """输出可重组的立体声浮点分轨、总线前参考混音和峰值保护成品。"""
    root, destination = Path(root), Path(destination)
    if type(dry) is not bool:
        raise ValueError("干声开关无效")
    if destination.exists() or destination.is_symlink():
        raise FileExistsError("该导出目录已存在。请换一个新目录，原结果已保留")
    _check(cancel)
    started = time.perf_counter()
    doc = deepcopy(doc)
    paths = _sources(root, doc, stems)
    rows = _channels(doc)
    active = participants(doc)
    if not active:
        raise ValueError("没有参与混音的轨道，请先检查静音与独听")
    report = dict(version=1, project_id=doc["id"], title=doc["title"], rate=doc["rate"],
                  source_frames=doc["frames"], frames=doc["frames"], dry=dry, active=active,
                  mix="mix.wav", reference="reference.wav", tracks={}, files={}, raw={}, warnings=[],
                  segments=doc["segments"],
                  alignment=doc["alignment"], source_sha256={k: v["sha256"] for k, v in doc["media"].items() if v},
                  routing="Stereo FLOAT stems include gain, balance and offset. Sum active files once at unity "
                          "for reference.wav. Only mix.wav includes the common peak-protection trim.")
    if doc["alignment"]["status"] in ("shifted", "inconsistent"):
        report["warnings"].append("导入时发现时间错位，请复听并手动修正。本次只使用各轨设置的偏移")
    elif doc["alignment"]["status"] != "aligned":
        report["warnings"].append("导入时未确认分轨对齐，请试听交接处。只使用手动设置的偏移")
    with tempfile.TemporaryDirectory(dir=destination.parent, prefix=".ensemble-") as tmp:
        work = Path(tmp)
        stage = work / "result"
        stage.mkdir()
        if dry:
            (stage / "raw").mkdir()
        processed = {}
        for i, (key, row) in enumerate(rows.items(), 1):
            _check(cancel)
            source = paths[key]
            if abs(row["offset"]) >= doc["frames"]:
                raise ValueError("偏移超出整段长度，请先减小偏移")
            name = "backing.wav" if key == "backing" else f"{i:02d}-{row['role']}-{key[:8]}.wav"
            folder = work / str(i)
            folder.mkdir()
            fingerprint = project.digest(source)
            first, peak = _inspect(source, doc)
            path, effects = _effects(root, folder, doc, key, row, source, first, dry, report["warnings"])
            frames = sf.info(path).frames
            processed[key] = (path, first)
            report["frames"] = max(report["frames"], frames + row["offset"])
            report["files"][key] = name
            report["tracks"][key] = dict(settings=row, effects=effects, input_sha256=fingerprint,
                                          input_peak=peak, tail_samples=frames - doc["frames"])
            if row["offset"] < 0 and first is not None and first < -row["offset"]:
                report["warnings"].append(f"{row.get('name', '伴奏')} · 提前后有声音位于零点之前，原文件未改动")
        for key, (path, first) in processed.items():
            _check(cancel)
            name, total = report["files"][key], report["frames"]
            _stem(path, stage / name, rows[key], total, first, cancel)
            if dry:
                report["raw"][key] = "raw/" + name
                _raw(paths[key], stage / "raw" / name, total)
        if __package__:
            from . import ensemble_balance
        else:
            import ensemble_balance
        ensemble_balance.duck(stage, report, doc, paths, cancel)
        _sum(stage, report, cancel)
        _master(stage, report, cancel)
        for k, p in paths.items():
            if project.digest(p) != report["tracks"][k]["input_sha256"]:
                raise ValueError("导出期间分轨已变化，请重新生成")
        _sources(root, doc, stems)
        outputs = [*report["files"].values(), *report["raw"].values(), report["mix"], report["reference"]]
        report["sha256"] = {}
        for name in outputs:
            _check(cancel)
            path = stage / name
            info = sf.info(path)
            if (info.frames, info.samplerate) != (report["frames"], report["rate"]):
                raise OSError("写入的分轨不完整，已取消本次导出")
            report["sha256"][name] = project.digest(path)
        report["seconds"] = time.perf_counter() - started
        (stage / "manifest.json").write_text(json.dumps(report, indent=2, allow_nan=False, ensure_ascii=False)
                                              + "\n", encoding="utf-8")
        _check(cancel)
        if destination.exists() or destination.is_symlink():
            raise FileExistsError("目标在导出期间已被占用，原结果已保留")
        stage.rename(destination)
    return report
