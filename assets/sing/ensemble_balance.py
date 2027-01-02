"""基于演唱区的可选平衡建议和伴奏避让。默认不改变任何音轨。"""

from copy import deepcopy
import hashlib
import json
import math
from pathlib import Path

import numpy as np
from scipy.ndimage import maximum_filter1d
import soundfile as sf

if __package__:
    from . import ensemble_mix as mix
    from . import ensemble_project as project
else:
    import ensemble_mix as mix
    import ensemble_project as project


def _snapshot(doc):
    return hashlib.sha256(json.dumps(doc, sort_keys=True, allow_nan=False).encode()).hexdigest()


def _clock(doc):
    hop = round(doc["rate"] * .02)
    frames = doc["frames"] + max(0, *(t["offset"] for t in mix._channels(doc).values()))
    return hop, (frames + hop - 1) // hop


def _levels(path, row, doc, cancel):
    """以工程零点为准，读一个分块再算双声道平均功率。先算声像、音量和偏移。"""
    hop, n = _clock(doc)
    power = np.zeros(n)
    offset = row["offset"]
    gain = mix._pan(row)
    if abs(offset) >= doc["frames"]:
        raise ValueError("偏移超出整段长度，请先减小偏移")
    with sf.SoundFile(path) as f:
        if (f.frames, f.samplerate) != (doc["frames"], doc["rate"]) or f.channels not in (1, 2):
            raise ValueError("请先检查分轨的时长、采样率和声道")
        for i in range(0, n, 256):
            mix._check(cancel)
            size = min(n - i, 256) * hop
            start = i * hop
            lo, hi = max(offset, start), min(start + size, offset + f.frames)
            if lo >= hi:
                continue
            window = np.zeros((size, 2))
            f.seek(lo - offset)
            data = f.read(hi - lo, always_2d=True)
            if len(data) != hi - lo or not np.isfinite(data).all():
                raise ValueError("分轨读取不完整或含无效采样")
            window[lo - start:hi - start] = data * gain
            power[i:i + 256] = (window.reshape(-1, hop, 2) ** 2).mean(axis=(1, 2))
    return 10 * np.log10(np.maximum(power, 1e-15))


def _activity(doc, key, row, levels):
    """取分配给该轨的有效帧，分清主唱和和声。门限参考本轨，前奏再长也不拉低分位数。"""
    hop, n = _clock(doc)
    lead = np.full(n, key == "backing", dtype=bool)
    harmony = np.zeros(n, dtype=bool)
    for segment in doc["segments"]:
        if key not in segment["tracks"]:
            continue
        lane = harmony if segment["harmony"].get(key, 0) else lead
        lo, hi = [max(0, (segment[edge] + row["offset"] + (hop - 1) // 2) // hop)
                  for edge in ("start", "end")]
        lane[lo:hi] = True
    audible = (lead | harmony) & (levels >= -55)
    floor = max(-55, float(np.percentile(levels[audible], 95)) - 24) if audible.any() else -55
    valid = audible & (levels >= floor)
    return valid & lead, valid & harmony, floor


def _adjust(current, change):
    if abs(change) < .5:
        return current
    return round(min(12, max(-60, current + np.clip(change, -3, 3).item())), 2)


def suggest(root, doc, stems, *, cancel=None):
    """只建议绝对推子位置，不改工程。按当前可听轨的换声干声估算，不把混响尾部当演唱。"""
    mix._check(cancel)
    doc = deepcopy(doc)
    paths = mix._sources(Path(root), doc, stems)
    active = mix.participants(doc)
    rows = mix._channels(doc)
    hop, n = _clock(doc)
    step = hop / doc["rate"]
    enough = math.ceil(.3 / step)
    gains = {k: row["gain_db"] for k, row in rows.items()}
    details, levels, primary, harmony, voices = {}, {}, {}, {}, {}
    warnings = []
    for key, row in rows.items():
        info = details[key] = dict(name=row.get("name", "伴奏"), seconds=0., level_db=None, reason="未参与当前混音")
        if key not in active:
            continue
        v = levels[key] = _levels(paths[key], row, doc, cancel)
        p, h, _ = _activity(doc, key, row, v)
        primary[key], harmony[key] = p, h
        info["seconds"] = round(np.count_nonzero(p | h) * step, 3)
        info["reason"] = "有效发声不足 0.3 秒，保持原值"
        if key != "backing" and p.sum() >= enough:
            voices[key] = float(np.median(v[p]))
            info["level_db"] = round(voices[key], 2)
        if row["locked"]:
            info["reason"] = "已锁定，保持原值"

    proposal = dict(snapshot=_snapshot(doc), gains=gains, details=details, warnings=warnings, duck_db=doc["duck_db"])
    if not voices:
        warnings.append("没有足够的主唱片段，保留原设置")
        return proposal
    # 已锁定主唱充当基准。没有锁定时每人一票，避免领唱时间最长的角色主导结果。
    locked = [level for k, level in voices.items() if rows[k]["locked"]]
    center = float(np.median(locked or list(voices.values())))
    lead_power = np.zeros(n)
    harmony_count = np.zeros(n)
    for k, level in voices.items():
        if not rows[k]["locked"]:
            gains[k] = _adjust(gains[k], center - level)
            details[k]["reason"] = "按主唱段平衡，兼唱的和声沿用该推子" if harmony[k].any() else "按有效主唱段对齐音量"
        lead_power += primary[k] * 10 ** ((levels[k] + gains[k] - rows[k]["gain_db"]) / 10)
    for k in levels:
        harmony_count += harmony[k]
    lead_db = 10 * np.log10(np.maximum(lead_power, 1e-15))
    for k, v in levels.items():
        if k == "backing" or k in voices or not harmony[k].any():
            continue
        common = (lead_power > 0) & harmony[k]
        info = details[k]
        if rows[k]["locked"]:
            continue
        if primary[k].any():
            info["reason"] = "兼唱的主唱段过短，保留整轨音量"
        elif common.sum() < enough:
            info["reason"] = "与主唱重叠不足 0.3 秒"
        else:
            desired = lead_db[common] - 6 - 10 * np.log10(harmony_count[common])
            gains[k] = _adjust(gains[k], float(np.median(desired - v[common])))
            info.update(reason="按重叠处平衡和声，给主唱留出空间", level_db=round(float(np.median(v[common])), 2))

    if "backing" in active:
        common = (lead_power > 0) & primary["backing"]
        backing = rows["backing"]
        info = details["backing"]
        info["seconds"] = round(common.sum().item() * step, 3)
        if not backing["locked"]:
            if common.sum() < enough:
                info["reason"] = "伴奏与主唱共同有声不足 0.3 秒"
            elif doc["alignment"]["status"] in ("shifted", "inconsistent"):
                warnings.append("导入时发现错位，先试听交接处。保留伴奏推子与避让设置")
                info["reason"] = "需要确认伴奏与主唱对齐"
            else:
                bed = levels["backing"][common]
                # 目标是演唱时主唱高于伴奏约 2 dB。优先只在有人唱时降低伴奏。
                need = float(np.median(bed - lead_db[common])) + 2
                current = backing["gain_db"]
                gains["backing"] = _adjust(current, min(0., 3 - need))
                depth = max(0., min(3., need + gains["backing"] - current))
                proposal["duck_db"] = round(depth, 1) if depth >= .5 else 0.
                info.update(reason="只比较主唱与伴奏共同有声的部分", level_db=round(float(np.median(bed)), 2))
    mix._check(cancel)
    return proposal


def apply(doc, proposal, *, gains=True, duck=True):
    """供 Editor.change 调用。校验整份副本后再改动，撤销可一次恢复。"""
    if proposal["snapshot"] != _snapshot(doc):
        raise ValueError("工程设置已变化，请重新分析平衡")
    edited = deepcopy(doc)
    for k, row in mix._channels(edited).items():
        if gains and not row["locked"]:
            row["gain_db"] = proposal["gains"][k]
    if duck and not edited["backing"]["locked"]:
        edited["duck_db"] = proposal["duck_db"]
    project.validate(edited)
    doc.update(edited)


def _envelope(doc, paths, active, cancel):
    hop, n = _clock(doc)
    dt = hop / doc["rate"]
    activity = np.zeros(n)
    for row in doc["tracks"]:
        k = row["id"]
        if k not in active:
            continue
        levels = _levels(paths[k], row, doc, cancel)
        main, harmony, floor = _activity(doc, k, row, levels)
        strength = np.clip((levels - floor) / 12, 0, 1)
        if (main | harmony).sum() * dt >= .1:
            # 取最强发声，不因同时进入的角色数量加倍衰减伴奏。
            activity = np.maximum(activity, strength * (main | harmony))
    hold = round(.120 / dt)
    activity = maximum_filter1d(activity, size=hold + 1, origin=hold // 2, mode="constant")
    control = np.zeros(n + 1)
    attack, release = [1 - math.exp(-dt / t) for t in (.045, .18)]
    for i, target in enumerate(activity):
        prev = control[i]
        control[i + 1] = prev + (target - prev) * (attack if target > prev else release)
    control[control < 1e-5] = 0
    return control * doc["duck_db"], hop


def duck(stage, report, doc, paths, cancel=None):
    """将同一条平滑曲线写入双声道伴奏分轨，参考及成品均复用这份文件。"""
    result = dict(requested_db=doc["duck_db"], max_db=0., bypass=True)
    if report["dry"] or not doc["duck_db"]:
        result["reason"] = "导出干声" if report["dry"] else "避让已关闭"
    elif doc["backing"]["locked"] or "backing" not in report["active"]:
        result["reason"] = "伴奏已锁定或未参与混音"
    elif not report["tracks"]["backing"]["input_peak"]:
        result["reason"] = "伴奏全程静音"
    elif len(report["active"]) < 2:
        result["reason"] = "没有参与混音的人声"
    else:
        control, hop = _envelope(doc, paths, report["active"], cancel)
        if control.any():
            source = stage / report["files"]["backing"]
            target = source.with_name("ducked.wav")
            # 每个控制点之间逐采样插值。分块边界使用相同的工程采样坐标。
            with sf.SoundFile(source) as src, sf.SoundFile(target, "w", src.samplerate, 2, subtype="FLOAT") as out:
                times = np.arange(len(control)) * hop
                for block in src.blocks(mix.BLOCK, always_2d=True):
                    mix._check(cancel)
                    x = np.arange(out.tell(), out.tell() + len(block))
                    db = np.interp(x, times, control)
                    out.write(block * 10 ** (-db[:, None] / 20))
            target.replace(source)
            result.update(max_db=float(control.max()), bypass=False, attack_ms=45, hold_ms=120,
                          release_ms=180, hop_samples=hop, delay_samples=0)
        else:
            result["reason"] = "有效演唱不足，伴奏保持原样"
            report["warnings"].append(result["reason"])
    report["ducking"] = result
