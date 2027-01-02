"""采样点时间轴与 Windows 播放。导入模块不打开音频设备。"""

import ctypes
from pathlib import Path
import uuid

import numpy as np
import soundfile as sf


def clock(frame, rate):
    seconds, ms = divmod(round(frame * 1000 / rate), 1000)
    return f"{seconds // 60:02}:{seconds % 60:02}.{ms:03}"


def coordinate(x, scale, rate, frames, snap=False):
    value = round(x / scale * rate)
    if snap:
        value = round(round(value * 20 / rate) * rate / 20)
    return min(max(0, value), frames)


def touching(segments, start, end):
    lo, hi = min(start, end), max(start, end)
    return [s["id"] for s in segments if s["start"] < max(hi, lo + 1) and s["end"] > lo]


def region(segments, ids, position, frames, loop):
    chosen = [s for s in segments if s["id"] in ids] if loop else []
    lo = min((s["start"] for s in chosen), default=0)
    hi = max((s["end"] for s in chosen), default=frames)
    return (position if lo <= position < hi else lo), hi


def peaks(path: Path, bins=16000):
    """以固定内存上限抽取整首波峰，绘制时再按当前缩放聚合。"""
    with sf.SoundFile(path) as src:
        step = max(1, (src.frames + bins - 1) // bins)
        result = []
        for values in src.blocks(blocksize=max(1, 65536 // step) * step, always_2d=True, dtype="float32"):
            level = np.abs(values).max(axis=1)
            if not np.isfinite(level).all():
                raise ValueError("波形中有无效采样")
            result.extend(np.maximum.reduceat(level, np.arange(0, len(level), step)))
    return np.asarray(result), step


def pcm(source, destination):
    """试听专用 PCM16 副本，采样点与声道保持原样。"""
    with sf.SoundFile(source) as src:
        with sf.SoundFile(destination, "x", src.samplerate, src.channels, subtype="PCM_16") as out:
            for block in src.blocks(blocksize=65536, always_2d=True):
                out.write(block)
    return destination


class Player:
    """只控制当前窗口自己的 waveaudio 实例。设备用采样点报告暂停和定位位置。"""

    def __init__(self):
        self.alias = "sl" + uuid.uuid4().hex[:10]
        self.opened = None
        self.playing = False
        self.end = 0

    def _cmd(self, text):
        lib = ctypes.WinDLL("winmm")
        buf = ctypes.create_unicode_buffer(512)
        error = lib.mciSendStringW(text.replace("@device", self.alias, 1), buf, len(buf), None)
        if error:
            lib.mciGetErrorStringW(error, buf, len(buf))
            raise OSError("Windows 播放设备不可用或文件不受支持。" + buf.value)
        return buf.value

    def play(self, path, start, end):
        if start < 0 or end <= start:
            raise ValueError("请把播放位置移到选区内")
        if self.opened != path:
            self.close()
            self._cmd(f'open "{path}" type waveaudio alias @device')
            self.opened = path
            try:
                self._cmd("set @device time format samples")
            except Exception:
                self.close()
                raise
        elif self.playing:
            self._cmd("stop @device")
        self.playing = False
        self._cmd(f"play @device from {start} to {end}")
        self.end = end
        self.playing = True

    def position(self):
        if self._cmd("status @device mode") == "stopped":
            self.playing = False
            return self.end
        return int(self._cmd("status @device position"))

    def pause(self):
        try:
            self._cmd("pause @device")
        except OSError as error:
            # The device can reach the selected end before the next UI poll.
            # MCI rejects pause on a stopped wave. Do not hide a device fault
            # or a stop at an unexpected position.
            try:
                ended = (self.playing and self._cmd("status @device mode") == "stopped"
                         and self._cmd("status @device position") == str(self.end))
            except OSError:
                raise error from None
            if not ended:
                raise
            self.playing = False
            return self.end
        self.playing = False
        return int(self._cmd("status @device position"))

    def close(self):
        if self.opened is not None:
            self._cmd("close @device")
            self.opened = None
        self.playing = False
