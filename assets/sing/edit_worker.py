#!/usr/bin/env python3
"""修音页的常驻进程：声音模型只加载一次，之后渲染一句不到一秒（5090 实测 5 秒的一句 0.3 秒）。
用 RVC 环境的 Python 跑，插件宿主端按需启动、闲了就关。

一行一个 JSON 进，一行一个 JSON 出：
    → {"id": 1, "cmd": "spec", "dir": "<歌>/edit", "layer": "vocals"}
    ← {"id": 1, "ok": true, "file": "<歌>/edit/spec-vocals.png"}

命令（dir 都是一首歌的 edit 目录，cfg 是学这首歌时的配置 recipe.json / sing.json 的路径）：
    info    {dir}                          帧数、时长；没有测到的音高（raw.npy）就现测一份
    warm    {dir, cfg, key}                打开修音页时在后台先加载声音模型、移好伴奏：第一句试听不用等
    spec    {dir, layer}                   频谱图 PNG：orig 原曲 / inst 伴奏 / vocals 人声（含和声）/ lead 主唱 / back 和声 / dry 干声。纵轴按半音（MIDI 36–96，每半音 3 格）
    accomp  {dir, key}                     伴奏 + 和声，移到这个调（只移不到八度那部分，和学歌时一样），mp3
    phrase  {dir, cfg, start, end, f0, key}   只渲染这一句（前后各多 0.6 秒）她的声音 + 伴奏，wav
    save    {dir, cfg, f0, key}            整首重新转她的声音、重新混音，换掉 mix.mp3，song.json 记下新的调

f0：10 ms 一帧的音高（Hz，0 = 不唱），没移调之前的；key 是整首升几个半音（RVC 再移）。用 base64 的 float32 传。
phrase / save 可另传 vocalEdits，所有 a、b 都用全曲的绝对帧。phrase 的 vocalOnly 只试听渲染人声。
"""

import base64
import gc
import hashlib
import json
import os
import shutil
import sys
import tempfile
import time
import traceback
from contextlib import suppress
from pathlib import Path

import librosa
import numpy as np
import soundfile as sf

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import prepare as P  # noqa: E402  SR、backing_shift、shift_backing、mix_song、mouth_of
import voice_focus  # noqa: E402
import phrase_voice  # noqa: E402

SR16 = 16000
HOP = 160            # 10 ms
PAD = 0.6            # 渲染一句时前后多带的秒数：RVC 需要一点上下文，边上才不发虚
VOICE_RMS_DB = -17.0  # 试听时她的音量（有声部分的 RMS）；整首保存走 loudnorm，和学歌时一样
COLLECT_AFTER_SWAPS = 3  # 限制旧模型累积，同时避免每次换人都做全量回收

_applio = {"dir": None, "core": None}
_plan = {"f0": None}
_cache: dict = {}


def log(*a) -> None:
    print(*a, file=sys.stderr, flush=True)


def f0_of(b64: str) -> np.ndarray:
    return np.frombuffer(base64.b64decode(b64), dtype=np.float32).astype(np.float64)


def applio(cfg: dict):
    """Applio 只导入一次；RMVPE 的测音高换成「有给定音高就用给定的」"""
    if _applio["core"] is None:
        d = cfg["applioDir"]
        os.chdir(d); sys.path.insert(0, d)
        import core  # noqa: E402
        from rvc.lib.predictors import f0 as f0mod  # noqa: E402
        measure = f0mod.RMVPE.get_f0

        def planned(self, x, *a, **k):
            own = measure(self, x, *a, **k)
            plan = _plan["f0"]
            if plan is None:
                return own
            pad = max(0, (len(own) - len(plan)) // 2)  # 流水线两头各补了一样长
            full = np.zeros(len(own))
            m = min(len(plan), len(own) - pad)
            full[pad:pad + m] = plan[:m]
            return np.where(full > 0, full, own)

        f0mod.RMVPE.get_f0 = planned
        _applio.update(dir=d, core=core)
    return _applio["core"]


def model_digest(path: Path) -> bytes:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").digest()


def voice(cfg: dict):
    if not Path(cfg["rvcModel"]).is_file():
        raise RuntimeError("原角色的模型已移动，请在修音页重新选择声音")
    core = applio(cfg)
    vc = core.import_voice_converter()
    # 已装引擎只比较路径、修改时间和大小。原位覆盖可能三者都不变。
    path = Path(cfg["rvcModel"])
    digest = model_digest(path)
    if getattr(vc, "_singinglab_digest", None) != digest:
        vc.loaded_model_key = None
    previous = vc.net_g
    try:
        vc.get_vc(cfg["rvcModel"], 0)
        if vc.net_g is not previous and model_digest(path) != digest:
            raise RuntimeError("加载期间角色模型发生变化，请重新试听")
    except Exception:
        # 下次必须重新加载，即使坏文件已经被原样换回。
        vc.loaded_model_key = None
        vc._singinglab_digest = None
        raise
    vc._singinglab_digest = digest
    if previous is not None and vc.net_g is not previous:
        del previous
        # CUDA 张量可能仍被循环引用。只在实际换模型后计数，命中缓存和首次加载不等待。
        device = getattr(getattr(vc, "config", None), "device", "")
        if str(device).split(":")[0] == "cuda":
            count = getattr(vc, "_singinglab_swaps", 0) + 1
            if count >= COLLECT_AFTER_SWAPS:
                gc.collect()
                count = 0
            vc._singinglab_swaps = count
    if not vc.hubert_model:
        vc.load_hubert("contentvec", None)
        vc.last_embedder_model = "contentvec"
    return vc


def render(cfg: dict, y16: np.ndarray, plan: np.ndarray, key: int, *, wrap_generator=None) -> tuple[np.ndarray, int]:
    """一段干声（16 kHz）按给定音高转成她的声音"""
    vc = voice(cfg)
    s = np.abs(y16).max() / 0.95
    x = (y16 / s if s > 1 else y16).astype(np.float32)
    index = cfg.get("rvcIndex", "") or ""
    _plan["f0"] = plan
    try:
        with voice_focus.require_retrieval(index, cfg.get("voiceFocus")):
            generator = vc.net_g if wrap_generator is None else wrap_generator(vc.net_g)
            out = vc.vc.pipeline(model=vc.hubert_model, net_g=generator, sid=0, audio=x, pitch=int(key), f0_method="rmvpe", file_index=index,
                             index_rate=float(cfg.get("indexRate", 0.3)) if index else 0, pitch_guidance=vc.use_f0, volume_envelope=0.25,
                             version=vc.version, protect=float(cfg.get("protect", 0.33)), f0_autotune=False, f0_autotune_strength=1.0,
                             proposed_pitch=False, proposed_pitch_threshold=155.0)
    finally:
        _plan["f0"] = None
    out = np.asarray(out)
    if out.dtype == np.int16:
        out = out.astype(np.float32) / 32768.0
    return out.astype(np.float32), int(vc.tgt_sr)


def stamp(path: Path):
    try:
        st = path.stat()
        return st.st_ino, st.st_mtime_ns, st.st_size
    except FileNotFoundError:
        return None


def dry16(d: Path) -> np.ndarray:
    k = ("dry16", str(d), stamp(d / "dry.flac"))
    if k not in _cache:
        for old in [x for x in _cache if x[0] == "dry16"]:
            del _cache[old]
        _cache[k] = librosa.load(d / "dry.flac", sr=SR16, mono=True)[0].astype(np.float32)
    return _cache[k]


def info(d: Path, cfg_path: str | None = None) -> dict:
    y = dry16(d)
    raw = d / "raw.npy"
    if not raw.exists():
        # 没拆和声的配方没有 pitch_fix 那一步：这里现测一份（和 pitch_fix.py 一样用 RMVPE）
        cfg = json.loads(Path(cfg_path).read_text(encoding="utf-8")) if cfg_path else None
        if cfg:
            applio(cfg)
        from rvc.lib.predictors.f0 import RMVPE  # noqa: E402
        import torch  # noqa: E402
        s = np.quantile(np.abs(y), 0.999)
        f = RMVPE(device="cuda" if torch.cuda.is_available() else "cpu", sample_rate=SR16, hop_size=HOP).get_f0(y / s if s > 0 else y, filter_radius=0.03)
        np.save(raw, f)
    return {"frames": int(len(np.load(raw))), "durationSec": round(len(y) / SR16, 3)}


# 学歌每一步的分轨：原曲 → 伴奏 / 人声（含和声）→ 主唱 / 和声 → 干声（去混响）
LAYERS = {"orig": "orig.mp3", "inst": "inst.mp3", "vocals": "vocals.mp3", "lead": "lead.mp3", "back": "back.mp3", "dry": "dry.flac"}


def spec(d: Path, layer: str) -> dict:
    out = d / f"spec-{layer}.png"
    if not out.exists():
        src = d / LAYERS[layer]
        if not src.exists():
            raise RuntimeError(f"这首没有「{layer}」这一轨")
        y = librosa.load(src, sr=SR16, mono=True)[0]
        C = np.abs(librosa.cqt(y, sr=SR16, hop_length=HOP, fmin=librosa.midi_to_hz(36), n_bins=180, bins_per_octave=36))
        db = librosa.amplitude_to_db(C, ref=np.max)
        v = np.clip((db + 72) / 72, 0, 1)[::-1]  # 高音在上
        from matplotlib import colormaps  # noqa: E402
        from PIL import Image  # noqa: E402
        rgba = (colormaps["magma"](v) * 255).astype(np.uint8)
        rgba[..., 3] = (np.power(v, 0.9) * 255).astype(np.uint8)  # 安静的地方透明，叠在深色底上
        tmp = out.with_suffix(".tmp.png")
        Image.fromarray(rgba, "RGBA").save(tmp, optimize=True)
        tmp.replace(out)
    return {"file": str(out), "bins": 180, "midiLow": 36, "binsPerSemitone": 3}


def load44(path: Path) -> np.ndarray:
    y, sr = sf.read(path, dtype="float32", always_2d=True)
    if sr != P.SR:
        y = librosa.resample(y.T, orig_sr=sr, target_sr=P.SR).T
    if y.shape[1] == 1:
        y = np.repeat(y, 2, axis=1)
    return y


def _get_acc(d: Path, bs: int, focus: bool = False) -> np.ndarray:
    k = ("acc", str(d), bs, focus, stamp(d / "inst.mp3"), stamp(d / "back.mp3"))
    if k not in _cache:
        inst = load44(d / "inst.mp3") * 0.6
        if not focus and (d / "back.mp3").exists():
            back = load44(d / "back.mp3") * 0.4
            n = max(len(inst), len(back))
            inst = np.pad(inst, ((0, n - len(inst)), (0, 0))) + np.pad(back, ((0, n - len(back)), (0, 0)))
        if bs:
            from pedalboard import Pedalboard, PitchShift  # noqa: E402
            inst = Pedalboard([PitchShift(semitones=bs)])(inst.T, P.SR).T
        for old in [x for x in _cache if x[0] == "acc" and x[1] == str(d)]:
            del _cache[old]  # 一首歌只留一个调的伴奏在内存里
        _cache[k] = inst.astype(np.float32)
    return _cache[k]


def accomp(d: Path, key: int, focus=False) -> dict:
    bs = P.backing_shift(int(key))
    out = d / f"accomp{bs:+d}{'-solo' if focus else ''}.mp3"
    if not out.exists():
        y = _get_acc(d, bs, focus)
        tmp = d / f"accomp{bs:+d}.tmp.wav"
        sf.write(tmp, y, P.SR, subtype="FLOAT")
        P.run(["ffmpeg", "-v", "error", "-y", "-i", str(tmp), "-c:a", "libmp3lame", "-q:a", "3", str(out)])
        tmp.unlink(missing_ok=True)
    return {"file": str(out), "shift": bs}


def to44(y: np.ndarray, sr: int) -> np.ndarray:
    return librosa.resample(y, orig_sr=sr, target_sr=P.SR) if sr != P.SR else y


def edit_config(cfg_path, override=None):
    cfg = json.loads(Path(cfg_path).read_text(encoding="utf-8-sig"))
    if override:
        cfg.update(override)
    return cfg


def edited_vocal(cfg, edits, y, f0, key, a, b):
    """试听与保存都使用相同的处理顺序，先渲染不同角色，再校准与修饰。"""
    if not np.isfinite(a) or not np.isfinite(b) or b <= a:
        raise ValueError("请选择有效的台词区间")
    # 浮点误差不能令 3.4 秒变成第 339 帧。
    first, last = int(np.floor(a * 100 + 1e-7)), int(np.ceil(b * 100 - 1e-7))

    def synth(voice_cfg, lo, hi):
        x, sr = render(voice_cfg, y[lo * HOP:hi * HOP], f0[lo:hi], key)
        return to44(x, sr)

    track = phrase_voice.render_track(cfg, edits, first, last, f0, synth)
    origin = first * phrase_voice.HOP
    return track[round(a * P.SR) - origin:round(b * P.SR) - origin]


def phrase(d: Path, cfg_path: str, start: float, end: float, f0: np.ndarray, key: int, focus=None, override=None, vocal_edits=None, vocal_only=False) -> dict:
    cfg = voice_focus.options(edit_config(cfg_path, override), focus)
    y = dry16(d)
    dur = len(y) / SR16
    a, b = max(0.0, start - PAD), min(dur, end + PAD)
    t = time.time()
    if vocal_edits or vocal_only:
        voc = edited_vocal(cfg, vocal_edits or [], y, f0, key, a, b)
        acc = None if vocal_only else _get_acc(d, P.backing_shift(int(key)), cfg["voiceFocus"])[round(a * P.SR):round(b * P.SR)]
        mix = phrase_voice.mix(voc, acc)
        n = len(mix)
    else:
        # 保持已有工程的默认试听链路。
        voc, sr = render(cfg, y[int(a * SR16):int(b * SR16)], f0[int(a * 100):int(b * 100)], key)
        voc = to44(voc, sr)
        active = voc[np.abs(voc) > 0.01]
        if len(active):
            voc = voc * (10 ** (VOICE_RMS_DB / 20) / max(float(np.sqrt(np.mean(active ** 2))), 1e-4))
        acc = _get_acc(d, P.backing_shift(int(key)), cfg["voiceFocus"])[int(a * P.SR):int(b * P.SR)]
        n = min(len(acc), len(voc))
        mix = acc[:n] + voc[:n, None]
        peak = float(np.abs(mix).max())
        if peak > 0.95:
            mix *= 0.95 / peak
    took = time.time() - t
    fade = min(n // 2, int(0.02 * P.SR))
    if not fade:
        raise RuntimeError("这段太短，请重新框选")
    ramp = np.linspace(0, 1, fade)[:, None]
    mix[:fade] *= ramp; mix[-fade:] *= ramp[::-1]
    out = d / "phrase.wav"
    sf.write(out, mix, P.SR, subtype="PCM_16")
    return {"file": str(out), "start": round(a, 3), "end": round(a + n / P.SR, 3), "renderSec": round(took, 2)}


def warm(d: Path, cfg_path: str, key: int, focus=None) -> dict:
    cfg = voice_focus.options(json.loads(Path(cfg_path).read_text(encoding="utf-8-sig")), focus)
    voice(cfg)
    _get_acc(d, P.backing_shift(int(key)), cfg["voiceFocus"])
    dry16(d)
    return {}


def mix_target(song_dir: Path) -> Path:
    files = [p for p in song_dir.iterdir() if p.suffix.lower() == ".mp3" and not p.name.startswith(".") and not p.is_symlink() and p.is_file()]
    mix = next((p for p in files if p.name.lower() == "mix.mp3"), None)
    if mix is not None:
        return mix
    if len(files) != 1:
        raise RuntimeError("无法确定要保存的音频，请把目标文件命名为 mix.mp3")
    return files[0]


def publish_mix(target: Path, audio: Path, metadata: dict) -> None:
    """最后替换 MP3。写入失败时一起撤回歌曲资料、角色配方和修音记录。"""
    stage = Path(tempfile.mkdtemp(dir=target.parent, prefix=".singinglab-save-"))
    keep = []
    try:
        shutil.copyfile(audio, stage / "mix.mp3")
        created = set()
        for dest, data in metadata.items():
            if dest == target.parent / "edit" / "edit.json" and stamp(dest) is None:
                created.add(dest)
            else:
                shutil.copyfile(dest, stage / ("old-" + dest.name))
            (stage / dest.name).write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        changed = []
        try:
            for dest in metadata:
                (stage / dest.name).replace(dest)
                changed.append(dest)
            (stage / "mix.mp3").replace(target)
        except OSError as failure:
            leftover = []
            for dest in reversed(changed):
                backup = stage / ("old-" + dest.name)
                try:
                    if dest in created:
                        dest.unlink(missing_ok=True)
                    else:
                        backup.replace(dest)
                except OSError:
                    # 某份资料仍被占用时，继续恢复其余文件，留下没能放回去的原件。
                    if dest in created:
                        leftover.append(str(dest.relative_to(target.parent)))
                    else:
                        keep.append(backup)
            if keep or leftover:
                message = "保存失败，部分资料未恢复。请先解除文件占用。"
                if keep:
                    names = "、".join(p.name for p in keep)
                    message += f"原地保存时，请到歌曲文件夹下的 {stage.name} 查找备份 {names}。"
                if leftover:
                    message += f"请移走本次新增的 {'、'.join(leftover)}。"
                raise RuntimeError(message + "另存角色时请继续使用原版。") from failure
            raise
    finally:
        if keep:
            # 只留下待恢复的原件。不要把未提交的音频误当作可用备份。
            with suppress(OSError):
                for path in stage.iterdir():
                    if path not in keep:
                        path.unlink()
        else:
            shutil.rmtree(stage, ignore_errors=True)


def save(d: Path, cfg_path: str, f0: np.ndarray, key: int, focus=None, override=None, vocal_edits=None,
         edit_state=None) -> dict:
    """整首重新转她的声音，和试听用的同一份伴奏（已经移好调、按学歌时的音量混好和声）混在一起。
    中间文件放本机临时目录：歌库常在 Windows 盘上（WSL 里读写很慢）"""
    recipe = edit_config(cfg_path, override)
    cfg = voice_focus.options(recipe, focus)
    song_dir = d.parent
    if override and Path(cfg_path).resolve() != (song_dir / "recipe.json").resolve():
        raise RuntimeError("换声只适用于歌库中独立保存的配方")
    target = mix_target(song_dir)
    song_file = song_dir / "song.json"
    tracked = [target, song_file, d / "dry.flac", Path(cfg_path)]
    if edit_state is not None:
        tracked.append(d / "edit.json")
    original = [stamp(p) for p in tracked]
    song = json.loads(song_file.read_text(encoding="utf-8-sig"))
    t = time.time()
    y = dry16(d)
    if vocal_edits:
        voc, sr = edited_vocal(cfg, vocal_edits, y, f0, key, 0, len(y) / SR16), P.SR
    else:
        voc, sr = render(cfg, y, f0, key)
    if not len(voc) or not np.isfinite(voc).all() or np.max(np.abs(voc)) < 1e-5:
        raise RuntimeError("角色没有唱出有效声音，原版已保留")
    song["keyShift"] = int(key)
    song.update(voiceFocus=cfg["voiceFocus"], indexRate=cfg["indexRate"], voice=cfg.get("voice", ""))
    song["mouth"] = P.mouth_of(to44(voc, sr))
    song["editedAt"] = int(time.time() * 1000)
    metadata = {song_file: song}
    if override:
        recipe["voiceFocus"] = cfg["voiceFocus"]
        metadata[Path(cfg_path)] = recipe
    if edit_state is not None:
        metadata[d / "edit.json"] = edit_state
    with tempfile.TemporaryDirectory(prefix="singinglab-save-") as folder:
        work = Path(folder)
        backing = _get_acc(d, P.backing_shift(int(key)), cfg["voiceFocus"])
        tmp = work / "mix.mp3"
        if vocal_edits:
            # loudnorm 会把整句有意抬高/衰减的电平重新拉回。采用和逐句试听相同的短峰保护。
            mixed = work / "mix.wav"
            sf.write(mixed, phrase_voice.mix(voc, backing), P.SR, subtype="FLOAT")
            P.run(["ffmpeg", "-v", "error", "-y", "-i", str(mixed), "-c:a", "libmp3lame", "-q:a", "2", str(tmp)])
        else:
            cover, acc = work / "cover.wav", work / "acc.wav"
            sf.write(cover, voc, sr, subtype="FLOAT")
            sf.write(acc, backing, P.SR, subtype="FLOAT")
            P.mix_song(cover, acc, None, tmp, premixed=True)
        if not target.is_file() or mix_target(song_dir) != target or [stamp(p) for p in tracked] != original:
            raise RuntimeError("渲染时歌曲文件变了，请重新打开这首歌")
        publish_mix(target, tmp, metadata)
    return {"sec": round(time.time() - t, 1), "editedAt": song["editedAt"]}


def handle(msg: dict) -> dict:
    cmd, d = msg["cmd"], Path(msg.get("dir", "."))
    if cmd == "hello":
        import torch  # noqa: E402
        return {"device": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "cpu"}
    if cmd == "info":
        return info(d, msg.get("cfg"))
    if cmd == "spec":
        return spec(d, msg["layer"])
    if cmd == "warm":
        return warm(d, msg["cfg"], int(msg.get("key", 0)), msg.get("voiceFocus"))
    if cmd == "accomp":
        return accomp(d, int(msg.get("key", 0)), msg.get("voiceFocus", False))
    if cmd == "phrase":
        return phrase(d, msg["cfg"], float(msg["start"]), float(msg["end"]), f0_of(msg["f0"]), int(msg.get("key", 0)), msg.get("voiceFocus"), msg.get("override"), msg.get("vocalEdits"), msg.get("vocalOnly") is True)
    if cmd == "saveEdit":
        # 独立命令让旧进程在写入前拒绝请求，避免忽略修音记录却返回保存成功。
        state = msg.get("editState")
        if (not isinstance(state, dict) or state.get("format") != 1 or not isinstance(state.get("ops"), list)
                or type(state.get("key")) is not int or not isinstance(state.get("voiceFocus"), bool)):
            raise ValueError("修音记录不完整，请重新打开这首歌")
        return save(d, msg["cfg"], f0_of(msg["f0"]), state["key"], state["voiceFocus"],
                    msg.get("override"), msg.get("vocalEdits"), state)
    if cmd == "save":
        return save(d, msg["cfg"], f0_of(msg["f0"]), int(msg.get("key", 0)), msg.get("voiceFocus"), msg.get("override"), msg.get("vocalEdits"))
    raise RuntimeError(f"不认识的命令 {cmd}")


def main() -> None:
    out = sys.stdout
    sys.stdout = sys.stderr  # Applio、librosa 打印的东西都去 stderr，stdout 只走回复
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        msg = json.loads(line)
        try:
            reply = {"id": msg.get("id"), "ok": True, **handle(msg)}
        except Exception as err:  # noqa: BLE001
            log(traceback.format_exc())
            reply = {"id": msg.get("id"), "ok": False, "error": f"{type(err).__name__}: {err}"[:400]}
        out.write(json.dumps(reply, ensure_ascii=False) + "\n")
        out.flush()


if __name__ == "__main__":
    main()
