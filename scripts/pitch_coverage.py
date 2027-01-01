"""Read-only pitch coverage for an aligned, 10 ms evaluation grid."""

import argparse
import json
from pathlib import Path
from zipfile import BadZipFile

import numpy as np

HOP_MS = 10
HALF_SEMITONE = 2 ** (1 / 24)
PHASES = ("onset", "transition", "steady", "release")


def _vector(values, name):
    data = np.asarray(values)
    if data.ndim != 1 or data.dtype.kind not in "iuf":
        raise ValueError(f"{name} 应为一维实数数组")
    return data.astype(np.float64)


def _mask(values, size, name):
    data = np.asarray(values)
    if data.shape != (size,) or data.dtype.kind not in "biuf" or not np.isin(data, [0, 1]).all():
        raise ValueError(f"{name} 必须逐帧对应目标，只能填 0 或 1")
    return data.astype(bool)


def _aligned(values, size, name):
    data = _vector(values, name)
    if len(data) > size:
        raise ValueError(f"{name} 比目标序列长，请先核对起点和帧间隔")
    return np.pad(data, (0, size - len(data)), constant_values=np.nan)


def _phases(target):
    """Classify the complete reference before slicing or filtering measurements."""
    active = target > 0
    edges = np.flatnonzero(np.diff(np.r_[False, active, False]))
    phase = np.full(len(target), -1, dtype=np.int8)
    for start, end in edges.reshape(-1, 2):
        span = target[start:end]
        # Short runs retain interior frames. A one-frame run belongs to onset only.
        width = max(1, min(4, len(span) // 3))
        window = np.lib.stride_tricks.sliding_window_view(np.pad(span, 3, mode="edge"), 7)
        moving = window.max(axis=1) >= HALF_SEMITONE * window.min(axis=1)
        phase[start:end] = np.where(moving, 1, 2)
        phase[end - width:end] = 3
        phase[start:start + width] = 0
    return phase


def report(target, crepe, rmvpe, confidence, *, keep=None, silence=None, start=0, stop=None):
    """Count targets even when the source mask excludes them or a detector stops early."""
    target = _vector(target, "target")
    n = len(target)
    if not n or not np.isfinite(target).all() or (target < 0).any():
        raise ValueError("目标不能为空，必须使用非负有限频率")
    stop = n if stop is None else stop
    if not 0 <= start < stop <= n:
        raise ValueError("统计区间超出了目标时间轴，或没有包含任何帧")
    pitched = target > 0
    quiet = np.zeros(n, dtype=bool) if silence is None else _mask(silence, n, "silence")
    if np.any(quiet & pitched):
        raise ValueError("同一帧不能同时标记静音和目标音高")
    eligible = pitched if keep is None else pitched & _mask(keep, n, "keep")
    p = _aligned(crepe, n, "crepe")
    v = _aligned(rmvpe, n, "rmvpe")
    q = _aligned(confidence, n, "confidence")
    usable = np.isfinite(p) & (p > 0) & np.isfinite(v) & (v > 0)
    valid = eligible & usable & (q >= .5) & (q <= 1)
    lower, upper = target / HALF_SEMITONE, target * HALF_SEMITONE
    hit = valid & (p > lower) & (p < upper) & (v > lower) & (v < upper)
    scope = np.zeros(n, dtype=bool)
    scope[start:stop] = True
    phase = _phases(target)

    def counts(mask):
        total, original, measured, hits = (
            int(np.count_nonzero(mask & field)) for field in (pitched, eligible, valid, hit)
        )
        return {
            "targets": total, "eligible": original, "valid": measured, "hits": hits,
            "excluded": total - original, "undetected": original - measured,
            "off_pitch": measured - hits, "missing_ms": (total - measured) * HOP_MS,
            "coverage": measured / total if total else None,
            "hit_rate": hits / total if measured else None,
        }

    return {
        "hop_ms": HOP_MS, "start": start, "stop": stop,
        "silence": int(np.count_nonzero(scope & quiet)),
        "untargeted": int(np.count_nonzero(scope & ~pitched & ~quiet)),
        "all": counts(scope),
        **{name: counts(scope & (phase == index)) for index, name in enumerate(PHASES)},
    }


def table(data):
    lines = [
        f"帧范围 [{data['start']}, {data['stop']})，每帧 {HOP_MS} 毫秒",
        f"已标静音 {data['silence']} 帧，其他无音高目标 {data['untargeted']} 帧",
        "阶段\t目标\t原计入\t有效\t跟准\t唱偏\t漏测毫秒\t跟准占全部目标",
    ]
    for key, label in zip(("all", *PHASES), ("合计", "起音", "转音", "稳定音", "尾音")):
        row = data[key]
        rate = "不可评" if row["hit_rate"] is None else f"{row['hit_rate']:.1%}"
        if rate == "100.0%" and row["hits"] < row["targets"]:
            rate = "<100%"
        if rate == "0.0%" and row["hits"]:
            rate = "<0.1%"
        lines.append(f"{label}\t{row['targets']}\t{row['eligible']}\t{row['valid']}\t"
                     f"{row['hits']}\t{row['off_pitch']}\t{row['missing_ms']}\t{rate}")
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description="统计逐帧测音覆盖率。输入为同起点、每帧 10 毫秒的 NPZ。")
    parser.add_argument("input", type=Path)
    parser.add_argument("--start", type=int, default=0, help="从第几帧开始，首帧编号为 0")
    parser.add_argument("--stop", type=int, help="在哪一帧前停止")
    parser.add_argument("--json", action="store_true", help="输出可导入其他工具的 JSON")
    args = parser.parse_args()
    try:
        archive = np.load(args.input, allow_pickle=False)
        if not isinstance(archive, np.lib.npyio.NpzFile):
            raise ValueError("请提供 NPZ 文件")
        with archive as data:
            result = report(data["target"], data["crepe"], data["rmvpe"], data["confidence"],
                            keep=data.get("keep"), silence=data.get("silence"),
                            start=args.start, stop=args.stop)
    except (OSError, KeyError, ValueError, BadZipFile, EOFError) as exc:
        parser.error(f"无法读取测音数据，{exc}")
    print(json.dumps(result, allow_nan=False) if args.json else table(result))


if __name__ == "__main__":
    main()
