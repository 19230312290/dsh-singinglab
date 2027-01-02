"""Restartable, serial ensemble conversion and sample-accurate part selection."""

from contextlib import ExitStack
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time

import numpy as np
import soundfile as sf

if __package__:
    from . import ensemble_project as project
else:
    import ensemble_project as project


_HOME = Path.home() / ".dsh" / "dsh-singinglab"
_WORKER = Path(__file__).resolve().with_name("ensemble_worker.py")
_SERIAL = threading.Lock()
# v1 depends on whether the voice or pitch model was already loaded. Leave its
# files intact for rollback, but never mix them with reproducible renders.
_VERSION = "ensemble-v2"


class Cancelled(RuntimeError):
    pass


def _check(event):
    if event is not None and event.is_set():
        raise Cancelled("已取消生成，完成的角色可在重试时复用")


def _voice(track):
    # Project validation restricts model to a fixed role before this lookup.
    folder = _HOME / "voices" / track["model"]
    model = folder / "model.pth"
    index = folder / "model.index" if track["index_rate"] else None
    if not model.is_file() or (index and not index.is_file()):
        raise RuntimeError("未找到角色模型或已启用的索引，请检查本机安装")
    config = dict(applioDir=str(_HOME / "engine/code/applio"), rvcModel=str(model),
                  rvcIndex=str(index) if index else "", voiceFocus=bool(index),
                  indexRate=float(track["index_rate"]), protect=float(track["protect"]))
    stamp = dict(model=track["model"], model_sha256=project.digest(model),
                 index_sha256=project.digest(index) if index else None,
                 index_rate=config["indexRate"], protect=config["protect"])
    return config, stamp


def _intervals(doc, track):
    parts = []
    for segment in doc["segments"]:
        if track["id"] not in segment["tracks"]:
            continue
        key = track["key"] + segment["harmony"].get(track["id"], 0)
        if parts and parts[-1][1:] == [segment["start"], key]:
            parts[-1][1] = segment["end"]
        else:
            parts.append([segment["start"], segment["end"], key])
    return parts


def _path(folder, stamp):
    name = hashlib.sha256(json.dumps(stamp, sort_keys=True).encode()).hexdigest()
    return folder / (name + ".wav")


def _valid(path, stamp):
    meta = path.with_suffix(".json")
    if path.is_symlink() or meta.is_symlink():
        return False
    try:
        if meta.stat().st_size > 8 * 1024 * 1024:
            return False
        saved = json.loads(meta.read_text(encoding="utf-8"))
        if not isinstance(saved, dict):
            return False
        digest = saved.pop("sha256", None)
        saved.pop("stats", None)
        if saved != stamp or project.digest(path) != digest:
            return False
        info = sf.info(path)
        return (info.channels == 1 and info.samplerate == stamp["rate"]
                and info.frames == stamp["frames"] and info.subtype == "FLOAT")
    except (ValueError, OSError, RuntimeError, RecursionError):
        return False


def _publish(path, stamp, write):
    # Temporary siblings + metadata last. A crash between replaces is a miss.
    with tempfile.TemporaryDirectory(dir=path.parent, prefix=".part-") as tmp:
        wav = Path(tmp) / "part.wav"
        stats = write(wav)
        info = sf.info(wav)
        if (info.frames, info.samplerate, info.channels, info.subtype) != (
                stamp["frames"], stamp["rate"], 1, "FLOAT"):
            raise RuntimeError("生成结果与工程时间基准不符，请重试")
        with sf.SoundFile(wav) as f:
            if any(not np.isfinite(x).all() for x in f.blocks(65536)):
                raise RuntimeError("生成结果包含无效采样")
        meta = wav.with_suffix(".json")
        meta.write_text(json.dumps(dict(stamp, sha256=project.digest(wav), stats=stats)),
                        encoding="utf-8")
        wav.replace(path)
        meta.replace(path.with_suffix(".json"))


class _Worker:
    """One disposable Python process per queue, at most one voice at a time."""

    def __init__(self, stack, cancel):
        self.stack, self.cancel = stack, cancel
        self.process = None

    def _start(self, cfg):
        engine = Path(cfg["applioDir"])
        needed = ("core.py", "rvc/models/predictors/rmvpe.pt",
                  "rvc/models/embedders/contentvec/config.json",
                  "rvc/models/embedders/contentvec/pytorch_model.bin")
        if any(not (engine / name).is_file() for name in needed):
            raise RuntimeError("缺少本机换声引擎、音高或内容模型，请先完成离线安装")
        self.work = Path(self.stack.enter_context(tempfile.TemporaryDirectory(prefix="ensemble-")))
        env = dict(os.environ, KMP_DUPLICATE_LIB_OK="TRUE", OPENBLAS_NUM_THREADS="1",
                   OMP_NUM_THREADS="2", MKL_NUM_THREADS="2")
        self.process = subprocess.Popen(
            [sys.executable, "-I", "-B", str(_WORKER)], stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, cwd=self.work, env=env,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self.stack.callback(self.close)

    def close(self):
        if self.process is not None:
            proc, self.process = self.process, None
            try:
                proc.stdin.close()
            except BrokenPipeError:
                pass
            # Windows venv launches a small redirector. Stopping just that
            # process leaves the real Python interpreter running on the GPU.
            if os.name == "nt" and proc.poll() is None:
                import psutil  # Included in the Windows engine.
                try:
                    children = psutil.Process(proc.pid).children(recursive=True)
                    for child in children:
                        try:
                            child.kill()
                        except psutil.NoSuchProcess:
                            pass
                    psutil.wait_procs(children, timeout=3)
                except psutil.NoSuchProcess:
                    pass
            if proc.poll() is None:
                proc.kill()
            proc.wait()

    def convert(self, source, cfg, key, output):
        if self.process is None:
            self._start(cfg)
        reply = self.work / "reply.json"
        task = dict(source=str(source), output=str(output), cfg=cfg, key=key)
        try:
            self.process.stdin.write(json.dumps(task).encode() + b"\n")
            self.process.stdin.flush()
            started = time.monotonic()
            while not reply.is_file():
                _check(self.cancel)
                if self.process.poll() is not None:
                    raise RuntimeError("换声进程意外退出，请检查引擎依赖或可用内存")
                if time.monotonic() - started > 3600:
                    raise RuntimeError("单次换声超过一小时，已停止。请分段后重试")
                time.sleep(.08)
            result = json.loads(reply.read_text(encoding="utf-8"))
            reply.unlink()
            if "error" in result:
                raise RuntimeError(result["error"])
            return result
        except Exception:
            self.close()
            raise


def _gate(output, files, parts, rate, frames, cancel):
    # Keep edits inside their half-open intervals, even at a one-sample split.
    # A continuous assignment of the same voice/key has no internal fade.
    silence = np.zeros(65536, np.float32)
    with sf.SoundFile(output, "w", rate, 1, subtype="FLOAT") as out:
        for start, end, key in parts:
            while out.tell() < start:
                _check(cancel)
                out.write(silence[:start - out.tell()])
            with sf.SoundFile(files[key]) as src:
                src.seek(start)
                fade = min(round(.004 * rate), max(0, (end - start - 1) // 2))
                ramp = np.sin(np.linspace(0, np.pi / 2, fade, dtype=np.float32)) ** 2
                while out.tell() < end:
                    _check(cancel)
                    pos = out.tell()
                    size = min(65536, end - pos)
                    data = src.read(size, dtype="float32")
                    if len(data) != size:
                        raise RuntimeError("分轨缓存不完整，请重新生成")
                    if start and pos == start:
                        data[:fade] *= ramp
                    if end < frames and fade and pos + size > end - fade:
                        n = pos + size - (end - fade)
                        data[-min(size, n):] *= ramp[::-1][max(0, n - size):n]
                    out.write(data)
        while out.tell() < frames:
            _check(cancel)
            out.write(silence[:frames - out.tell()])


def _track(root, folder, doc, track, worker, cancel, update):
    parts = _intervals(doc, track)
    cfg, stamp = _voice(track) if parts else (None, dict(model=track["model"]))
    source = root / doc["media"]["voice"]["path"]
    common = dict(stamp, algorithm=_VERSION, rate=doc["rate"], frames=doc["frames"],
                  source_sha256=doc["media"]["voice"]["sha256"])
    assigned = dict(common, project_id=doc["id"], track_id=track["id"], segments=parts)
    path = _path(folder, assigned)
    if _valid(path, assigned):
        return path, "沿用上次生成的分轨"
    if worker is None:
        raise RuntimeError(track["name"] + " 的分轨缺失、已损坏或设置已变，请重新生成")

    files = {}
    for key in sorted({row[2] for row in parts}):
        _check(cancel)
        full = dict(common, key=key)
        wav = files[key] = _path(folder, full)
        if not _valid(wav, full):
            update("处理中", f"正在换声，移调 {key:+d} 半音")

            def generate(output):
                stats = worker.convert(source, cfg, key, output)
                _check(cancel)
                if _voice(track)[1] != stamp or project.digest(source) != full["source_sha256"]:
                    raise RuntimeError("生成期间模型、索引或声源发生变化，请重试")
                return stats

            _publish(wav, full, generate)
    update("处理中", "正在按歌词分配人声" if parts else "这条轨道没有分配歌词")
    _check(cancel)
    _publish(path, assigned, lambda wav: _gate(wav, files, parts, doc["rate"], doc["frames"], cancel))
    return path, "已按分工生成" if parts else "已保留空轨"


def _run(root, doc, worker, progress=None, cancel=None):
    root = Path(root).resolve()
    doc = project.verify(root, deepcopy(doc))
    folder = root / "cache" / _VERSION
    if folder.resolve() != folder or folder.parent.is_symlink() or folder.is_symlink():
        raise ValueError("工程的缓存目录不能指向其他位置")
    if worker is not None:
        folder.mkdir(parents=True, exist_ok=True)
    result, errors = {}, []
    tracks = doc["tracks"]
    if progress:
        for item in tracks:
            progress(item["id"], "排队", "等待生成")
    for i, track in enumerate(tracks):
        def update(status, message):
            if progress:
                progress(track["id"], status, message)

        try:
            _check(cancel)
            update("处理中", "正在核对分轨")
            path, message = _track(root, folder, doc, track, worker, cancel, update)
            result[track["id"]] = path
            update("完成", message)
        except Cancelled as exc:
            if progress:
                for item in tracks[i:]:
                    progress(item["id"], "已取消", str(exc))
            raise
        except Exception as exc:
            if worker is None:
                raise
            update("失败", str(exc))
            errors.append(track["name"] + "：" + str(exc))
    if errors:
        raise RuntimeError("已保留成功的分轨，请修复后重试。\n" + "\n".join(errors))
    return result


def cached(root, doc):
    """Verify every requested dry stem without starting a worker."""
    return _run(root, doc, None)


def render(root, doc, *, progress=None, cancel=None):
    """Convert and assign parts. Mixing controls deliberately do not affect these keys."""
    with ExitStack() as stack:
        while not _SERIAL.acquire(timeout=.2):
            _check(cancel)
        stack.callback(_SERIAL.release)
        return _run(root, doc, _Worker(stack, cancel), progress, cancel)
