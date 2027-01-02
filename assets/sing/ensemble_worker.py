"""Isolated, serial RVC worker. The project supplies audio, never Python or weights."""

import json
from itertools import count
import math
import os
from pathlib import Path
import sys

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

INPUT_RATE = 16000
BLOCK_SECONDS = 12
CONTEXT = .6
BLEND = .02


def _resample(x, src, dst):
    if src == dst:
        return x
    factor = math.gcd(src, dst)
    return resample_poly(x, dst // factor, src // factor)


def convert(source, rate, synth):
    """The feature extractor drops the final partial frame(s) of each call.

    Synthesize past the end, including silence after the song. Only keep
    *generated* samples on the original absolute timeline. Never stretch a
    shorter render to fit or append silence instead of the last syllable.
    """
    frames = len(source)
    x = _resample(source, rate, INPUT_RATE)
    result = np.zeros(frames, np.float32)
    size = BLOCK_SECONDS * rate
    blend = round(BLEND * rate)
    context = round(CONTEXT * INPUT_RATE)
    for start in range(0, frames, size):
        stop = min(frames, start + size)
        # Block boundaries are whole seconds. Round once per absolute start.
        left = max(0, start // rate * INPUT_RATE - context)
        right = math.ceil(stop * INPUT_RATE / rate) + context
        part = x[left:right]
        if np.any(part):
            audio, sr = synth(np.pad(part, (0, max(0, right - len(x)))))
            if audio.ndim != 1 or not np.isfinite(audio).all() or sr <= 0:
                raise RuntimeError("换声引擎返回的声音数据无效")
            # Bound the engine's tail loss. Detect broken runs even when the
            # extra context would happen to cover the missing interior audio.
            delta = (right - left) / INPUT_RATE - len(audio) / sr
            if abs(delta) > .05:
                raise RuntimeError("换声时长异常，已停止写入。请检查引擎版本")
            audio = _resample(audio, sr, rate)
        else:
            audio = np.zeros(round((right - left) * rate / INPUT_RATE), np.float32)
        # The previous block already covers the first BLEND seconds.
        end = min(frames, stop + blend)
        i = start - round(left * rate / INPUT_RATE)
        current = audio[i:i + end - start]
        if len(current) != end - start:
            raise RuntimeError("换声结果缺少尾部，请检查引擎版本")
        if start:
            n = min(blend, len(current))
            fade = .5 - .5 * np.cos(np.linspace(0, np.pi, n))
            current[:n] = current[:n] * fade + result[start:start + n] * (1 - fade)
        result[start:end] = current
    return result


class _SeededGenerator:
    """Apply the task's seed stream after lazy model setup, at synthesis time."""

    def __init__(self, model, seeds):
        self.model = model
        self.seeds = seeds

    def __getattr__(self, name):
        return getattr(self.model, name)

    def infer(self, *args, **kwargs):
        import torch

        torch.manual_seed(next(self.seeds))
        return self.model.infer(*args, **kwargs)


def _run(task):
    import random
    import torch
    import edit_worker

    random.seed(42)
    np.random.seed(42)
    torch.manual_seed(42)
    gpu = torch.cuda.is_available()
    if gpu:
        torch.cuda.reset_peak_memory_stats()
    source, rate = sf.read(task["source"], dtype="float32", always_2d=True)
    # Loading a voice, ContentVec or RMVPE consumes Torch randomness. The
    # queue can start on any track after cancellation. Use one seed per
    # synthesis call across the entire take, not identical noise every 12 s.
    seeds = count(42)

    def synth(x):
        return edit_worker.render(task["cfg"], x, None, task["key"],
                                  wrap_generator=lambda model: _SeededGenerator(model, seeds))

    audio = convert(source.mean(axis=1), rate, synth)
    if not np.any(audio):
        raise RuntimeError("引擎没有生成可用的人声，请检查源文件或模型")
    sf.write(task["output"], audio, rate, subtype="FLOAT")
    return dict(device="cuda" if gpu else "cpu",
                peak_allocated=torch.cuda.max_memory_allocated() if gpu else 0,
                peak_reserved=torch.cuda.max_memory_reserved() if gpu else 0)


def main():
    # -I keeps the user's project out of the module search path.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    work = Path.cwd()
    config = work / "config.json"
    config.write_text('{"rmvpe_high_register":{"enabled":false}}', encoding="utf-8")
    os.environ.update(APPLIO_CONFIG_FILE=str(config), APPLIO_LOGS_DIR=str(work / "logs"),
                      NUMBA_CACHE_DIR=str(work / "numba"), MPLCONFIGDIR=str(work / "mpl"),
                      HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
    for line in sys.stdin.buffer:
        try:
            response = _run(json.loads(line))
        except Exception as exc:
            response = {"error": str(exc) or type(exc).__name__}
        temp = work / "reply.tmp"
        temp.write_text(json.dumps(response), encoding="utf-8")
        temp.replace(work / "reply.json")


if __name__ == "__main__":
    main()
