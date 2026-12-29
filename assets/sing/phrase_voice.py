"""专业修音的逐句声部与局部处理。编辑时间以原干声 100 Hz 的帧计，始含终不含。"""
from collections import defaultdict
from math import pi
from numbers import Real

import numpy as np
from scipy import ndimage, signal

import voice_focus

FPS = 100
SR = 44100
HOP = SR // FPS
PAD = 60                              # 600 ms 推理上下文，与试听相同
SEAM = round(.013 * SR)              # 相邻角色交叉区总长最多 26 ms
SCALE = 10 ** (-17 / 20)
PARAMS = ("gainDb", "clarity", "deEss", "level")


def _number(edit, name):
    value = edit.get(name, 0)
    lo, hi = (-12, 12) if name == "gainDb" else (0, 1)
    if isinstance(value, bool) or not isinstance(value, Real) or not lo <= value <= hi:
        raise ValueError(f"逐句修音参数 {name} 超出范围")
    return float(value)


def _voice(base, edit):
    extra = edit.get("override")
    if extra:
        # 不接收配置文件位置或引擎路径。模型由宿主按已安装角色 id 查找。
        if not extra.get("rvcModel") or (edit.get("voiceId") and extra.get("voiceId") != edit["voiceId"]):
            raise ValueError("分句角色和模型不匹配，请重新选择")
        fields = ("voice", "voiceId", "rvcModel", "rvcIndex", "indexRate", "focusRate")
        cfg = {**base, "rvcIndex": "", "indexRate": .3,
               **{k: extra[k] for k in fields if k in extra}}
        cfg = voice_focus.options(cfg, base["voiceFocus"])
    elif edit.get("voiceId") and edit["voiceId"] != base.get("voiceId"):
        raise ValueError("缺少分句对应的角色模型，请重新选择")
    else:
        cfg = base
    if "indexRate" in edit:
        rate = _number(edit, "indexRate")
        if rate and not cfg.get("rvcIndex"):
            raise ValueError("这个角色没有声音索引，请关闭本句的检索强度")
        # 局部强度优先，0 也明确表示关。不要被全局「突出音色」的最低值覆盖。
        cfg = {**cfg, "indexRate": rate}
        if not rate:
            cfg["rvcIndex"] = ""
    return cfg


def _key(cfg):
    return tuple(cfg.get(k) for k in ("rvcModel", "rvcIndex", "indexRate", "protect", "voiceFocus"))


def _runs(base, edits, first, last):
    """每帧只采用最后一项。角色与后处理独立分段，调增益不会切碎 RVC 的推理上下文。"""
    if not isinstance(edits, list) or len(edits) > 10000 or last <= first:
        raise ValueError("逐句修音区间无效")
    indices = np.zeros(last - first, dtype=np.int32)
    for i, edit in enumerate(edits, 1):
        if not isinstance(edit, dict):
            raise ValueError("逐句修音记录无效")
        a, b = edit.get("a"), edit.get("b")
        if type(a) is not int or type(b) is not int or not 0 <= a < b:
            raise ValueError("逐句修音需要有效的开始和结束帧")
        if a < last and b > first:
            indices[max(0, a - first):b - first] = i
    marks = np.r_[0, np.flatnonzero(np.diff(indices)) + 1, len(indices)].tolist()
    voices, fx = [], []
    for lo, hi in zip(marks, marks[1:]):
        idx = indices[lo]
        edit = edits[idx - 1] if idx else {}
        cfg = _voice(base, edit)
        values = tuple(_number(edit, name) for name in PARAMS)
        if voices and _key(voices[-1][2]) == _key(cfg):
            voices[-1][1] = hi
        else:
            voices.append([lo, hi, cfg])
        if any(values):
            if fx and fx[-1][1] == lo and fx[-1][2] == values:
                fx[-1][1] = hi
            else:
                fx.append([lo, hi, values])
    return voices, fx


def _cosine(n):
    return (.5 - .5 * np.cos(np.linspace(0, pi, n))).astype("f")


def _balance(samples):
    """沿用小样的有声部分 RMS。只在局部增益之前校准，静音不放大。"""
    active = samples[np.abs(samples) > .01]
    if len(active):
        return samples * (SCALE / max(float(np.sqrt(np.mean(active ** 2))), 1e-4))
    return samples


def _singers(base, voices, first, last, synth):
    """原角色沿用完整试听或保存区间。替唱角色只合并重叠的上下文。"""
    groups = defaultdict(list)
    original = _key(base)
    # 保持与不换人时相同的推理顺序和响度参考。全段换人时这个组为空。
    groups[original] = []
    seams = [0] + [min(SEAM, (a[1] - a[0]) * HOP // 2, (b[1] - b[0]) * HOP // 2)
                   for a, b in zip(voices, voices[1:])] + [0]
    for i, (a, b, cfg) in enumerate(voices):
        key = _key(cfg)
        clips = groups[key]
        # 相邻角色只在交接处共享很短的余弦窗。试听窗口本身已包含前后文。
        if key == original:
            # 按剩下的短句分别推理和校准会改变未选中的歌词，只在写回时切出片段。
            start, stop = 0, last - first
        else:
            start, stop = max(0, a - PAD), min(last - first, b + PAD)
        if clips and start <= clips[-1][1]:
            clips[-1][1] = stop
        else:
            clips.append([start, stop, cfg, []])
        clips[-1][3].append((a, b, seams[i], seams[i + 1]))
    track = np.zeros((last - first) * HOP, dtype="f")
    for clips in groups.values():
        for left, right, cfg, spans in clips:
            voice = np.asarray(synth(cfg, first + left, first + right), dtype="f")
            n = (right - left) * HOP
            if voice.ndim != 1 or not len(voice) or len(voice) < n - SR * .05 or not np.isfinite(voice).all():
                raise RuntimeError("分句人声无效或过短，原版已保留")
            # RVC 最后一帧可不足一个 hop，裁补尾部，不拉伸时间轴。
            voice = _balance(voice[:n])
            if len(voice) < n:
                voice = np.pad(voice, (0, n - len(voice)))
            for a, b, fade_in, fade_out in spans:
                lo, hi = a * HOP - fade_in, b * HOP + fade_out
                part = voice[lo - left * HOP:hi - left * HOP].copy()
                if fade_in:
                    part[:2 * fade_in] *= _cosine(2 * fade_in)
                if fade_out:
                    part[-2 * fade_out:] *= _cosine(2 * fade_out)[::-1]
                track[lo:hi] += part
    return track


def _rms(x, ms):
    return np.sqrt(np.maximum(0, ndimage.uniform_filter1d(x * x, round(SR * ms / 1000))))


def _db(x):
    return 20 * np.log10(np.maximum(x, 1e-7))


def _bell(x, freq, gain):
    a = 10 ** (gain / 40)
    w = 2 * pi * freq / SR
    alpha = np.sin(w) / (2 * .8)
    mid = -2 * np.cos(w)
    return signal.lfilter([1 + alpha * a, mid, 1 - alpha * a],
                          [1 + alpha / a, mid, 1 - alpha / a], x).astype("f")


def _repair(x, f0, gains):
    """补偿局部弱元音，不抬换气底噪。齿音根据高频占比和绝对电平触发。"""
    gain_db, clarity, de_ess, level = gains
    if clarity:
        for freq, gain in ((360, -1.6), (1780, 2.7), (2980, 1.55), (6900, 1.25)):
            x = _bell(x, freq, gain * clarity)
    if de_ess:
        hi = signal.sosfiltfilt(signal.butter(2, 5800, "highpass", fs=SR, output="sos"), x).astype("f")
        d = _db(_rms(hi, 12))
        amount = np.clip((d + 34) * .52, 0, 5) * np.clip((d - _db(_rms(x, 16)) + 16) / 9, 0, 1)
        x = x + hi * (10 ** (-de_ess * amount / 20) - 1)
    if level:
        fast = _db(_rms(x, 26))
        lost = _db(_rms(x, 310)) - fast
        voiced = np.repeat(f0 > 0, HOP)
        raise_db = np.clip((lost - 2) * .75, 0, 4.5) * np.clip((fast + 44) / 12, 0, 1) * voiced
        gain_db += level * ndimage.uniform_filter1d(raise_db, round(.040 * SR))
    return x * (10 ** (gain_db / 20))


def render_track(base, edits, first, last, f0, synth):
    """synth(cfg, 帧起, 帧止) 返回与原音同时间基准的 44.1 kHz 单声道。"""
    voices, fx = _runs(base, edits, first, last)
    track = _singers(base, voices, first, last, synth)
    if not fx:
        return track
    # 滤波在未修改的人声上向两侧各多取 180 ms。只把选区内的处理结果写回。
    result = track.copy()
    for a, b, values in fx:
        lo, hi = max(0, a - 18), min(last - first, b + 18)
        part = track[lo * HOP:hi * HOP]
        pitch = f0[first + lo:first + hi]
        if len(pitch) < hi - lo:
            pitch = np.pad(pitch, (0, hi - lo - len(pitch)))
        wet = _repair(part, pitch, values)[(a - lo) * HOP:(b - lo) * HOP]
        interval = result[a * HOP:b * HOP]
        delta = wet - interval
        fade = min(SEAM, len(interval) // 2)
        if a:
            delta[:fade] *= _cosine(fade)
        if b < last - first:
            delta[-fade:] *= _cosine(fade)[::-1]
        interval += delta
    return result


def mix(vocal, backing=None):
    """单独听角色时不加载伴奏。限幅只影响短峰，不做会抵消选区音量的二次响度归一。"""
    stereo = np.repeat(vocal[:, None], 2, axis=1)
    if backing is not None:
        if len(backing) > len(stereo):
            stereo = np.pad(stereo, ((0, len(backing) - len(stereo)), (0, 0)))
        stereo[:len(backing)] += backing
    peak = np.max(np.abs(stereo), axis=1)
    cap = .84
    if np.max(peak) > cap:
        peak = ndimage.maximum_filter1d(peak, round(.016 * SR))
        gain = np.minimum(1., cap / np.maximum(peak, 1e-7))
        stereo *= ndimage.uniform_filter1d(gain, round(.012 * SR))[:, None]
    return stereo
