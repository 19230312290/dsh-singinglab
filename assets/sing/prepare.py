#!/usr/bin/env python3
"""把一首歌做成歌曲包：分离、拆主唱（被拆进和声的主唱用整条人声补回）、去混响、修音高、定调、RVC、节拍分析、混音。

一次处理一首，每步做完写一行 JSON 到 stdout，身体或人都能看进度：
    {"step": "separate", "state": "done", "sec": 22.1}

    python prepare.py --config sing.json --audio song.wav --out songs/<id> --title 歌名

中间文件留在 <out>/work，同一步已有结果就跳过；成功后删掉 work，只留 song.json、mix.mp3，
和修音页要用的 <out>/edit（干声、原人声、和声、伴奏、测到的和修过的音高；配置 keepEdit: false 就不留）。
配置见 sing.example.json。没配 karaoke、dereverb 就跳过这一步。
sourceMode 取 auto（默认）、mix 或 acapella；--source-mode 可单次覆盖。
"""

import argparse
import quality
import voice_focus
import hashlib
import json
import math
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import librosa
import numpy as np
import soundfile as sf
from scipy.ndimage import median_filter

SR = 44100
TARGET_HZ = 351.0          # 她说话的中位音高
MOUTH_HZ = 25              # 张嘴曲线每秒多少个点
MIN_BARS = 4               # 段落最短多少小节
KEYS = range(-12, 20)      # 候选调，升降都试
# 她（plain200）唱每个音有多沙：沙帧（Praat HNR < 10 dB）占比，从 F#2（MIDI 42）起每个半音一格。
# 11-18 实测：Don't Cry、安眠药、24/7、我想要占据你等五首歌每首转 4–7 个调合起来；同一个音不管哪首歌哪个调都差不多沙。
# A#3–E5 干净，往下越低越沙，F5 往上崩。比表低按第一格、比表高按最后一格。换 RVC 模型要重测。
HOARSE_FROM = 42
HOARSE = (.68, .73, .68, .74, .57, .56, .39, .34, .24, .19, .24, .14, .16, .14, .14, .17, .10, .08, .07, .08, .05, .05,
          .05, .05, .04, .04, .04, .05, .03, .03, .04, .03, .04, .07, .06, .28, .56, .83, .97, .98, 1.0, .99, 1.0, 1.0)
TAIL = 0.02                # 另看最难唱的 2%，让副歌的一两个长音也能影响定调
TAIL_WEIGHT = 0.08         # 仍以整首为主，避免把低音一起压出音域
LOW_SHARE = 0.15           # 超过 15% 的音低于默认声音的 A#3，额外计入低音代价
NEAR = 0.01               # 和最好的分数差不到 1 个百分点的调算一样好，选离原调最近的


def emit(**event) -> None:
    print(json.dumps(event, ensure_ascii=False), flush=True)


def run(cmd: list, cwd: str | None = None, env: dict | None = None) -> str:
    done = subprocess.run(cmd, cwd=cwd, env={**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8", "KMP_DUPLICATE_LIB_OK": "TRUE", **(env or {})},
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
    if done.returncode != 0:
        raise RuntimeError(done.stdout[-800:])
    return done.stdout


def msst(cfg: dict, model: dict, source: Path, out: Path, *, augment=False) -> Path:
    """跑一个 MSST 分离模型：入目录只放 source，返回出目录。"""
    inbox = out.with_name(out.name + "_in")
    shutil.rmtree(inbox, ignore_errors=True); shutil.rmtree(out, ignore_errors=True)
    inbox.mkdir(parents=True); out.mkdir(parents=True)
    shutil.copy(source, inbox / "a.wav")
    config = model["config"]
    if cfg.get("recipe") and model["type"] == "bs_roformer":
        # 货架上的 BS 模型默认一次推 2–4 块，8 GB 卡容易吃满显存。
        # 只改本次推理副本，保留模型的分块长度、重叠量和训练设置。
        import yaml
        settings = yaml.full_load(Path(config).read_text(encoding="utf-8"))
        if settings["inference"].get("batch_size", 1) > 1:
            settings["inference"]["batch_size"] = 1
            local = out / "inference.yaml"
            local.write_text(yaml.dump(settings, sort_keys=False), encoding="utf-8")
            config = str(local.resolve())
    run([cfg["msstPython"], "inference.py", "--model_type", model["type"], "--config_path", config, "--start_check_point", model["checkpoint"],
         "--input_folder", str(inbox.resolve()), "--store_dir", str(out.resolve()), *(["--use_tta"] if augment else [])], cwd=cfg["msstDir"])
    return out


def pick(folder: Path, *names: str) -> Path:
    for path in folder.rglob("*.wav"):
        if path.stem.lower() in names:
            return path
    raise RuntimeError(f"{folder} 里没有 {names}: {[p.name for p in folder.rglob('*.wav')]}")


def analyze_singing(vocal: np.ndarray) -> dict:
    """唱得稳不稳：稳定音占浊音的比例。只记录：快歌、电音人声分数也低，是不是歌由模型看标题判断。"""
    y = librosa.resample(vocal, orig_sr=SR, target_sr=16000)
    hop = 320
    f0 = librosa.yin(y, fmin=90, fmax=1000, sr=16000, frame_length=1024, hop_length=hop)
    rms = librosa.feature.rms(y=y, frame_length=1024, hop_length=hop)[0][: len(f0)]
    voiced = rms > max(float(np.percentile(rms, 95)) * 0.1, 1e-4)
    midi = 69 + 12 * np.log2(np.maximum(f0, 1) / 440)
    stable = np.abs(np.diff(midi, prepend=midi[0])) < 0.5
    run_len = 0
    held = np.zeros(len(f0), dtype=bool)
    for i in range(len(f0)):                              # 同一个音连续 200ms 以上才算“唱住了”
        run_len = run_len + 1 if voiced[i] and stable[i] else 0
        if run_len >= 10:
            held[i - run_len + 1: i + 1] = True
    score = float(held.sum() / max(1, voiced.sum()))
    return {"score": round(score, 3), "vocalRatio": round(float(voiced.mean()), 3)}


def sung_f0(vocal: np.ndarray) -> np.ndarray:
    """没有修好的音高（没拆和声、修音高出错）时自己测：pyin，20 ms 一帧"""
    y = librosa.resample(vocal, orig_sr=SR, target_sr=16000)
    f0, voiced, _ = librosa.pyin(y, fmin=70, fmax=1100, sr=16000, frame_length=1024, hop_length=320, fill_na=0.0)
    # 不按把握筛：低沉粗糙的低音把握普遍很低（升本后醒来：200 Hz 以下平均 0.12），筛掉就只剩高音
    rms = librosa.feature.rms(y=y, frame_length=1024, hop_length=320)[0][: len(f0)]
    return np.where(voiced & (rms > max(float(np.percentile(rms, 95)) * 0.1, 1e-4)), f0, 0.0)


def choose_key(f0: np.ndarray, hop_ms: int = 10, *, focus=False, target_hz: float | None = None) -> tuple[int, float, dict]:
    """同时衡量全曲和最难唱的持续音。保留停顿，只在打分时去掉短促的测量尖峰。"""
    voiced = np.isfinite(f0) & (f0 > 0)
    sung = f0[voiced]
    if not len(sung):
        return 0, TARGET_HZ, {}
    notes = np.rint(12 * np.log2(sung / 440) + 69).astype(int)
    # ±80 ms 中值只用于挑选持续音，不平滑实际唱出来的颤音和滑音。
    smooth = median_filter(np.where(voiced, f0, 0), size=2 * (80 // hop_ms) + 1, mode="constant")
    held = smooth[voiced & (smooth > 0)]
    sustained = np.rint(12 * np.log2(held / 440) + 69).astype(int)
    count = max(1, math.ceil(len(sustained) * TAIL))
    table = np.array(HOARSE)
    scores = {}
    for k in KEYS:
        risk = table.take(notes + k - HOARSE_FROM, mode="clip").mean()
        if len(sustained):
            costs = table.take(sustained + k - HOARSE_FROM, mode="clip")
            worst = np.partition(costs, -count)[-count:].mean()
            risk += TAIL_WEIGHT * (worst - risk)
        low_share = np.mean(notes + k < 58)
        scores[k] = float(risk + 0.25 * max(0, low_share - LOW_SHARE))
    best = min(scores.values())
    near = [k for k in KEYS if scores[k] <= best + NEAR + 1e-12]
    key = min(near, key=abs)
    median = float(np.median(sung))
    if focus and target_hz is None and median * 2 ** (key / 12) > TARGET_HZ:
        # 没有模型专属音域时，只轻降偏高的歌曲；不把低声部抬到预设女声音域。
        target_hz = TARGET_HZ
    if isinstance(target_hz, (int, float)) and math.isfinite(target_hz) and target_hz > 0:
        # 原来的沙哑风险容限内，最多多移三个半音；不让更多低音掉到安全音域之外。
        low_limit = max(LOW_SHARE, np.mean(notes + key < 58))
        safe = [k for k in near if abs(k - key) <= 3 and np.mean(notes + k < 58) <= low_limit]
        aim = 12 * math.log2(target_hz / median)
        key = min(safe, key=lambda k: (abs(k - aim), abs(k)))
    return key, median, {str(k): round(v, 3) for k, v in scores.items()}


def backing_shift(key: int) -> int:
    """伴奏只移不到八度的那部分，挑移得少的方向（+17 → +5，+19 → -5，-3 → -3）：差整八度她照样在调上"""
    return (key + 6) % 12 - 6


def shift_backing(path: Path, key: int, dest: Path | None = None) -> None:
    """不是八度时伴奏跟着移：Rubber Band，听感比原版薄一点，所以排在八度后面"""
    from pedalboard import Pedalboard, PitchShift
    y, sr = sf.read(path, dtype="float32", always_2d=True)
    sf.write(dest or path, Pedalboard([PitchShift(semitones=key)])(y.T, sr).T, sr, subtype="FLOAT")


def rvc(cfg: dict, source: Path, out: Path, key: int, plan: Path | None) -> None:
    out.unlink(missing_ok=True)  # Applio 某些失败路径只打印报错，避免拿旧歌声继续混音
    run([cfg["rvcPython"], str(Path(__file__).with_name("rvc_convert.py")), "--applio", cfg["applioDir"], "--model", cfg["rvcModel"], "--index", cfg.get("rvcIndex", ""),
         "--input", str(source), "--output", str(out), "--key", str(key), "--index-rate", str(cfg.get("indexRate", 0.3)), "--protect", str(cfg.get("protect", 0.33)),
         *(["--voice-focus"] if cfg.get("voiceFocus") else []), *(["--f0-npy", str(plan)] if plan else [])])
    if not out.is_file() or not sf.info(out).frames:
        raise RuntimeError("换声没有生成有效音频，请检查声音模型和可用显存")
    peak = 0.0
    for block in sf.blocks(out, blocksize=SR, dtype="float32"):
        if not np.isfinite(block).all():
            raise RuntimeError("换声结果含无效采样，请检查声音模型")
        peak = max(peak, float(np.max(np.abs(block))))
    if peak < 1e-5:
        raise RuntimeError("换声后没有听到歌声，请检查声音模型和音源")


def missing_lead(v: np.ndarray, l: np.ndarray, b: np.ndarray) -> list[tuple[int, int]]:
    """每格 50 ms。长段允许断续丢失，短段必须在主唱中间而且和声里有足够强的信号。"""
    active = v > max(np.percentile(v, 95) - 30, -75)
    lost = active & (l - v < -10)
    present = active & (l - v > -6)
    frames = np.flatnonzero(lost)
    spans = []
    # 以不足半秒的间隙分组。组内保留已经恢复的主唱，避免整片抹掉正常和声。
    for group in np.split(frames, np.flatnonzero(np.diff(frames) > 10) + 1):
        if not len(group):
            continue
        long_loss = group[-1] - group[0] + 1 >= 20 and len(group) >= 10
        # 长段中不足 200 ms 的短暂回升不反复切轨。独立短句要求连续丢失。
        max_step = 4 if long_loss else 1
        for run_ in np.split(group, np.flatnonzero(np.diff(group) > max_step) + 1):
            a, e = int(run_[0]), int(run_[-1]) + 1
            if len(run_) < 3:
                continue
            if long_loss or (np.median(l[run_] - v[run_]) < -15 and np.median(b[run_] - v[run_]) > -4
                             and present[max(0, a - 5):a].sum() >= 2 and present[e:e + 5].sum() >= 2):
                spans.append((a, e))
    return spans


def rescue_lead(vocals: Path, lead: Path, back: Path, *, allow_fallback=False) -> dict:
    """从和声里补主唱，前后主唱的声像足够明确时，只补同一声像上的成分。"""
    voc, sr = sf.read(vocals, dtype="float32", always_2d=True)
    n, hop = len(voc), sr // 20

    def aligned(path):
        x, rate = sf.read(path, dtype="float32", always_2d=True)
        if rate != sr or x.shape != voc.shape or not np.isfinite(x).all():
            raise RuntimeError(f"{path.name} 与人声轨不匹配或包含无效采样，请重新分离")
        return x

    ld = aligned(lead)
    # anvuew 等单输出模型只给主唱，按原采样点相减得到和声。
    residual = not back.exists()
    bk = voc - ld if residual else aligned(back)
    if not n or not np.isfinite(voc).all():
        raise RuntimeError("人声轨为空或包含无效采样，请重新分离")

    def level(x):
        starts = np.arange(0, n, hop)
        energy = np.add.reduceat(np.mean(x * x, axis=1), starts)
        return 10 * np.log10(energy / np.minimum(hop, n - starts) + 1e-18)

    voice_level = level(voc)
    spans = missing_lead(voice_level, level(ld), level(bk))
    g = np.zeros(n, dtype=np.float32)
    regions = []
    for a, b in spans:
        s, e = a * hop, min(b * hop, n)
        g[s:e] = 1
        # 两段很近时取包络的最大值，后一个淡入不能覆盖前一个淡出。
        left, right = g[max(0, s - hop):s], g[e:e + hop]
        np.maximum(left, np.linspace(0, 1, len(left)), out=left)
        np.maximum(right, np.linspace(1, 0, len(right)), out=right)
        lo, hi = max(0, s - hop), min(n, e + hop)
        if regions and lo <= regions[-1][1]:
            regions[-1][1] = hi
        else:
            regions.append([lo, hi])
    if spans:
        for lo, hi in regions:
            gain = g[lo:hi, None]
            add = voc[lo:hi] - ld[lo:hi]
            remove = bk[lo:hi]
            if voc.shape[1] == 2:
                # 前后各看 300ms 的正常主唱。高度一致的左右声道比例表示同一声像。
                anchors = []
                for x, y in ((max(0, lo - 6 * hop), lo), (hi, min(n, hi + 6 * hop))):
                    ref = ld[x:y:8]
                    if len(ref) and np.mean(ref ** 2) > max(1e-7, .25 * np.mean(voc[x:y:8] ** 2)):
                        anchors.append(ref)
                if anchors:
                    ref = np.concatenate(anchors)
                    energy, axes = np.linalg.eigh(ref.T @ ref)
                    axis = axes[:, -1]
                    if energy[-1] > .95 * energy.sum() and axis[0] * axis[1] >= 0:
                        along = (add @ axis)[:, None] * axis
                        if np.sum((add - along) ** 2) > .01 * np.sum(add ** 2):
                            add = along
                            remove = (remove @ axis)[:, None] * axis
            ld[lo:hi] += add * gain
            bk[lo:hi] -= remove * gain
    active = voice_level > max(np.percentile(voice_level, 95) - 30, -75)
    lost = float(np.mean((level(ld) - voice_level)[active] < -10)) if active.any() else 0.
    fallback = allow_fallback and lost > quality.MAX_LEAD_LOST
    if fallback:
        # 仍有伴奏，不能把原曲直接送去换声。退回已经分出来的人声，不再叠加原唱和声。
        ld = voc
        bk.fill(0)
    if spans or fallback:
        sf.write(lead, ld, sr, subtype="FLOAT")
    if spans or residual or fallback:
        sf.write(back, bk, sr, subtype="FLOAT")
    return {"rescuedSec": round(float(g.sum()) / sr, 2), "residualBack": residual,
            "leadLost": round(lost, 3), **({"fallback": "leadLost"} if fallback else {}),
            "spans": [[a / 20, min(b / 20, n / sr)] for a, b in spans]}


def pitch_fix(cfg: dict, dry: Path, vocals: Path, back: Path | None, out: Path) -> dict:
    """干声音高里被和声拉低一个八度的地方升回去（pitch_fix.py），返回每一层改了多少。原始测量存在 out 旁边的 raw.npy"""
    text = run([cfg["rvcPython"], str(Path(__file__).with_name("pitch_fix.py")), "--applio", cfg["applioDir"],
                "--dry", str(dry), "--vocals", str(vocals), *(["--back", str(back)] if back else []),
                *([] if cfg.get("pitchFix", True) else ["--measure-only"]), "--out", str(out), "--raw-out", str(out.with_name("raw.npy"))])
    return json.loads([line for line in text.splitlines() if line.startswith("{")][-1])


def beats_of(inst: np.ndarray) -> dict:
    y = librosa.resample(inst, orig_sr=SR, target_sr=22050)
    tempo, frames = librosa.beat.beat_track(y=y, sr=22050, units="time")
    beats = [round(float(t), 3) for t in frames]
    return {"bpm": round(float(np.atleast_1d(tempo)[0]), 1), "beats": beats, "downbeats": beats[::4]}


def sections_of(mix: np.ndarray, downbeats: list[float]) -> list[dict]:
    """按小节算响度分三档：响度先按 4 小节平滑，短于 MIN_BARS 的段并进前一段，舞台不会一直闪。"""
    if len(downbeats) < 2:
        return []
    edges = [0.0, *downbeats, len(mix) / SR]
    energy = np.array([math.sqrt(float(np.mean(mix[int(a * SR):max(int(a * SR) + 1, int(b * SR))] ** 2))) for a, b in zip(edges, edges[1:])])
    energy = np.convolve(np.pad(energy, 2, mode="edge"), np.ones(5) / 5, "valid")
    low, high = np.percentile(energy, 25), np.percentile(energy, 70)
    kinds = ["chorus" if e >= high else "quiet" if e <= low else "verse" for e in energy]
    runs: list[dict] = []
    for i, kind in enumerate(kinds):
        if runs and runs[-1]["kind"] == kind:
            runs[-1]["bars"] += 1
        else:
            runs.append({"kind": kind, "start": i, "bars": 1})
    merged: list[dict] = []
    for run_ in runs:
        if merged and (run_["bars"] < MIN_BARS or merged[-1]["kind"] == run_["kind"]):
            merged[-1]["bars"] += run_["bars"]
        else:
            merged.append(run_)
    return [{"startSec": round(edges[m["start"]], 3), "endSec": round(edges[m["start"] + m["bars"]], 3), "kind": m["kind"]} for m in merged]


def mix_song(cover: Path, inst: Path, back: Path | None, out: Path, *, premixed=False) -> None:
    """她的声音 + 伴奏 + 和声 → mix.mp3（伴奏、和声要已经移好调）"""
    inputs = ["-i", str(cover), "-i", str(inst)]
    graph = "[0:a]aresample=44100,loudnorm=I=-16:TP=-2:LRA=11,aformat=channel_layouts=stereo[v];"
    graph += f"[1:a]volume={1 if premixed else 0.6}[b];"
    tracks, count = "[v][b]", 2
    if back and back.exists():
        inputs += ["-i", str(back)]
        graph += "[2:a]volume=0.4[h];"
        tracks, count = "[v][b][h]", 3
    # alimiter 默认自动补到满幅，MP3 重建峰值可能再次过载。关掉补偿，留约 1.5 dB。
    graph += f"{tracks}amix=inputs={count}:duration=longest:normalize=0,alimiter=limit=0.84:level=0:latency=1[m]"
    run(["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", graph, "-map", "[m]", "-c:a", "libmp3lame", "-q:a", "2", str(out)])


def keep_edit(work: Path, out: Path, key: int, scores: dict, focus=False, *, has_back=True) -> None:
    """修音页要用的：学歌每一步的分轨（原曲、伴奏、人声、主唱、和声、干声，看频谱、对比着听）、没移调的伴奏、测到的和修过的音高。干声无损（重新转她的声音用）"""
    edit = out / "edit"; edit.mkdir(parents=True, exist_ok=True)
    mp3 = lambda src, dst: run(["ffmpeg", "-v", "error", "-y", "-i", str(src), "-c:a", "libmp3lame", "-q:a", "2", str(dst)])
    run(["ffmpeg", "-v", "error", "-y", "-i", str(work / "dry.wav"), "-ac", "1", "-c:a", "flac", str(edit / "dry.flac")])
    mp3(work / "mix.wav", edit / "orig.mp3")        # 原曲（B 站取下来的，截到最长时长）
    mp3(work / "vocals.wav", edit / "vocals.mp3")    # 去掉伴奏：人声（含和声）
    mp3(work / "inst.wav", edit / "inst.mp3")        # 伴奏
    if (work / "lead.wav").exists():
        mp3(work / "lead.wav", edit / "lead.mp3")    # 去掉和声：主唱（还没去混响）
    if has_back and (work / "back.wav").exists():
        mp3(work / "back.wav", edit / "back.mp3")
    else:
        (edit / "back.mp3").unlink(missing_ok=True)
    for name in ("raw.npy", "pitch.npy"):
        target = edit / ("plan.npy" if name == "pitch.npy" else name)
        if (work / name).exists():
            shutil.copy(work / name, target)
        else:
            target.unlink(missing_ok=True)
    (edit / "edit.json").write_text(json.dumps({"format": 1, "autoKey": key, "key": key, "keyScores": scores, "ops": [], "voiceFocus": focus}, ensure_ascii=False), encoding="utf-8")


def mouth_of(vocal: np.ndarray) -> list[float]:
    hop = SR // MOUTH_HZ
    rms = librosa.feature.rms(y=vocal, frame_length=hop * 2, hop_length=hop)[0]
    top = float(np.percentile(rms, 95)) or 1.0
    return [round(float(v), 2) for v in np.clip(rms / top, 0, 1)]


def rvc_fingerprints(cfg: dict) -> list[str] | None:
    """路径不变也可能换过权重或索引。读不到时交给换声流程处理，不复用断点。"""
    # rvc_convert 在 Applio 目录下运行，内置引擎会将 trained 索引改指 added。
    base = Path(cfg.get("applioDir", "."))
    paths = [base / cfg["rvcModel"]]
    if cfg.get("rvcIndex") and float(cfg.get("indexRate", 0.3)) > 0:
        index = cfg["rvcIndex"]
        paths.append(base / index)
        effective = index.strip().strip('"').strip("\n").strip('"').strip().replace("trained", "added")
        if effective != index:
            paths.append(base / effective)
    hashes = []
    try:
        for path in paths:
            with path.open("rb") as f:
                hashes.append(hashlib.file_digest(f, "sha256").hexdigest())
    except OSError:
        return None
    return hashes


def resume_steps(work: Path, audio: Path, cfg: dict, key: int | None, max_sec: float):
    """只复用同一音源、配方、调号下完整交付的步骤。中断或缺轨时从该步重算。"""
    manifest = work / "resume.json"
    with audio.open("rb") as f:
        digest = hashlib.file_digest(f, "sha256")
    digest.update(json.dumps([4, cfg, key, max_sec], sort_keys=True).encode())
    signature = digest.hexdigest()
    try:
        saved = json.loads(manifest.read_text(encoding="utf-8"))
        steps = saved["steps"] if saved["signature"] == signature and isinstance(saved["steps"], list) else []
    except (OSError, ValueError, TypeError, KeyError):
        steps = []
    completed = []

    def record():
        tmp = manifest.with_suffix(".tmp")
        tmp.write_text(json.dumps({"signature": signature, "steps": completed}), encoding="utf-8")
        tmp.replace(manifest)

    def step(name: str, target: Path, fn, *extra: Path):
        nonlocal steps
        outputs = (target, *extra)
        # 只给换声步骤加指纹。旧断点仍能复用分离和音高等上游结果。
        assets = rvc_fingerprints(cfg) if name == "rvc" else []

        def stamp():
            if assets is None or not all(p.is_file() for p in outputs):
                return None
            return [name, *[[p.stat().st_size, p.stat().st_mtime_ns] for p in outputs], *assets]

        current = stamp()
        if steps and current is not None and steps[0] == current:
            completed.append(steps.pop(0))
            emit(step=name, state="cached")
            return
        steps = []
        record()
        emit(step=name, state="start")
        t = time.time()
        fn()
        result = stamp()
        # 换声期间文件也可能被替换，此时无法证明成品对应哪份模型。
        if result is not None and (name != "rvc" or assets == rvc_fingerprints(cfg)):
            completed.append(result)
            record()
        times[name] = round(time.time() - t, 1)
        emit(step=name, state="done", sec=times[name])

    times = {}
    return step, times


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True); ap.add_argument("--audio", required=True); ap.add_argument("--out", required=True)
    ap.add_argument("--title", default=""); ap.add_argument("--artist", default=""); ap.add_argument("--source", default=""); ap.add_argument("--who", default="")
    ap.add_argument("--max-sec", type=float, default=360); ap.add_argument("--key", type=int)
    ap.add_argument("--source-title", default="")
    ap.add_argument("--offline", action="store_true", help="本地音源不联网搜索歌词")
    ap.add_argument("--source-mode", choices=("auto", "mix", "acapella"))
    ap.add_argument("--meta", help="JSON 文件：title、artist、source、who（远程学歌用，避开命令行转义）")
    a = ap.parse_args()
    if a.meta:
        for k, v in json.loads(Path(a.meta).read_text(encoding="utf-8")).items():
            setattr(a, k, v)
    cfg = voice_focus.options(json.loads(Path(a.config).read_text(encoding="utf-8-sig")))
    mode = a.source_mode or cfg.get("sourceMode", "auto")
    if mode not in ("auto", "mix", "acapella"):
        ap.error("sourceMode 应为 auto、mix 或 acapella")
    cfg["sourceMode"] = mode
    out = Path(a.out); work = out / "work"; work.mkdir(parents=True, exist_ok=True)
    step, times = resume_steps(work, Path(a.audio), cfg, a.key, a.max_sec)

    mix_path = work / "mix.wav"
    step("load", mix_path, lambda: run(["ffmpeg", "-v", "error", "-y", "-i", a.audio, "-t", str(a.max_sec), "-ac", "2", "-ar", str(SR), "-c:a", "pcm_f32le", str(mix_path)]))

    if sf.info(mix_path).duration < .3:
        emit(step="quality", state="failed", reason="音源太短，请换一段完整的歌声")
        sys.exit(1)

    voc_path, mode_path = work / "vocals.wav", work / "source-mode.txt"
    def separate():
        src = mix_path
        if mode != "acapella":
            src = pick(msst(cfg, cfg["separator"], mix_path, work / "sep"), "vocals")
            if mode == "auto" and quality.is_acapella(mix_path, src):
                src = mix_path
        shutil.copy(src, voc_path)
        mode_path.write_text("acapella" if src == mix_path else "mix")
    step("separate", voc_path, separate, mode_path)
    acapella = mode_path.read_text() == "acapella"
    vocal = librosa.load(voc_path, sr=SR, mono=True)[0]
    if not np.isfinite(vocal).all() or not len(vocal) or np.max(np.abs(vocal)) < 1e-5:
        reason = "没有听到有效人声，请检查音源"
        if not acapella:
            reason += "。若是无伴奏录音，请选「清唱」再试"
        emit(step="quality", state="failed", reason=reason)
        sys.exit(1)
    gate = analyze_singing(vocal)
    del vocal

    lead_path, back_path = work / "lead.wav", work / "back.wav"
    split = bool(cfg.get("karaoke")) and not acapella
    precise = split and cfg.get("preciseSeparation", True) is not False
    if split:
        rescued_path = work / "rescue.json"
        def karaoke() -> None:
            done = msst(cfg, cfg["karaoke"], voc_path, work / "kar", augment=precise)
            shutil.copy(pick(done, "vocals"), lead_path)
            backing = next((p for p in done.rglob("*.wav") if p.stem.lower() in ("instrumental", "other")), None)
            if backing:
                shutil.copy(backing, back_path)
            else:
                back_path.unlink(missing_ok=True)
            rescued_path.write_text(json.dumps(rescue_lead(voc_path, lead_path, back_path, allow_fallback=mode == "auto")))
        step("karaoke", lead_path, karaoke, back_path, rescued_path)
        rescued = json.loads(rescued_path.read_text())
        emit(step="rescue", state="done", sec=rescued["rescuedSec"])
    else:
        rescued = {}
        back_path.unlink(missing_ok=True)
        shutil.copy(voc_path, lead_path)

    fallback = bool(rescued.get("fallback"))
    has_back = split and not fallback
    route = {"sourceModeRequested": mode, "sourceMode": "acapella" if acapella else "mix",
             "vocalRoute": "acapella" if acapella else "lead" if has_back else "vocals", "preciseSeparation": precise}
    emit(step="source", state="done", **route)

    dry_path = work / "dry.wav"
    if cfg.get("dereverb") and not acapella:
        step("dereverb", dry_path, lambda: shutil.copy(pick(msst(cfg, cfg["dereverb"], lead_path, work / "drv"), "noreverb"), dry_path))
    else:
        shutil.copy(lead_path, dry_path)

    emit(step="gate", state="done", **gate)
    dry = librosa.load(dry_path, sr=SR, mono=True)[0]
    # 歌词：网易云按歌名找，语音识别核对是不是这首，对齐到干声，给舞台的文字 PV 用。找不到、对不上都只是没字幕，不影响学歌
    t = time.time()
    if a.offline:
        lines, found = [], {"found": False, "reason": "本地音源不联网搜索歌词，可在播放页导入"}
    else:
        try:
            import lyrics as lyric_finder
            if not cfg.get("whisperModel"):
                raise RuntimeError("sing.json 没配 whisperModel，核对不了是不是这首歌的词")
            y16 = librosa.resample(dry, orig_sr=SR, target_sr=lyric_finder.SR)
            lines, found = lyric_finder.pick(a.title, lyric_finder.features(y16, lyric_finder.SR), lyric_finder.transcribe(y16, cfg["whisperModel"]))
            # 词对上了、行首时间对不上（翻唱改了节奏）：整首听一遍，歌词逐字对到干声上
            if not lines and found.get("id"):
                lrc = lyric_finder.get(f"{lyric_finder.API}/song/lyric?id={found['id']}&lv=1&tv=-1").get("lrc", {}).get("lyric", "")
                texts = [w for _, w in lyric_finder.parse_lrc(lrc)]
                if len(texts) >= 4:
                    heard = lyric_finder.heard_units(y16, cfg["whisperModel"], lyric_finder.guess_language(texts))
                    aligned, rep = lyric_finder.align(texts, heard)
                    if rep["linesMatched"] >= len(texts) * 0.5:
                        lines, found = aligned, {**found, **rep, "found": True, "reason": None}
        except Exception as err:
            lines, found = [], {"found": False, "reason": f"{type(err).__name__}: {err}"[:200]}
    times["lyrics"] = round(time.time() - t, 1)
    emit(step="lyrics", state="done", lines=len(lines), **found)
    # 清唱和回退的人声只测基频、校验短尖峰，不做基于第二声部的八度判断。
    plan_path, fixed = work / "pitch.npy", {}
    if acapella or fallback or (has_back and cfg.get("pitchFix", True)):
        try:
            report = work / "pitch.json"
            def measure_pitch():
                report.write_text(json.dumps(pitch_fix(cfg, dry_path, voc_path, back_path if has_back else None, plan_path)))
            step("pitch", plan_path, measure_pitch, work / "raw.npy", report)
            fixed = json.loads(report.read_text())
        except RuntimeError as err:  # 修音高出错就按测到的音高唱，不能让整首歌学不成
            plan_path.unlink(missing_ok=True)
            (work / "raw.npy").unlink(missing_ok=True)
            fixed = {"error": str(err)[-300:]}
            emit(step="pitch", state="skipped", reason=fixed["error"])
        if fixed and "error" not in fixed:
            emit(step="pitch", state="report", **fixed)
    else:
        plan_path.unlink(missing_ok=True)
        (work / "raw.npy").unlink(missing_ok=True)
    # 定调放在修音高后面：用修好的音高算她每个调要唱的音；没有就自己测
    plan = np.load(plan_path) if plan_path.exists() else None
    estimated = None
    if plan is None and (a.key is None or acapella or fallback):
        estimated = sung_f0(dry)
    if a.key is not None:
        key, median, scores = a.key, 0.0, {}
    else:
        key, median, scores = choose_key(plan if plan is not None else estimated, hop_ms=10 if plan is not None else 20,
                                         focus=cfg["voiceFocus"], target_hz=cfg.get("voiceTargetHz") if cfg["voiceFocus"] else None)
    emit(step="key", state="done", key=key, medianHz=round(median), score=scores.get(str(key)))
    # 学崩了就不往下做：报一句原因（插件原样交给她），非 0 退出，不写 song.json
    # RMVPE 不可用时仍校验清唱的音高，不能因指定固定调而绕过质检。
    check_pitch = np.repeat(estimated, 2) if plan is None and (acapella or fallback) else plan
    checked = quality.measure(work, check_pitch)
    broken = quality.verdict(checked, sf.info(str(mix_path)).duration, acapella=acapella)
    if broken:
        if not acapella:
            broken += "。若是无伴奏录音，请选「清唱」再试"
        emit(step="quality", state="failed", reason=broken, **checked)
        sys.exit(1)
    emit(step="quality", state="done", **checked)
    cv_path = work / "cover.wav"
    step("rvc", cv_path, lambda: rvc(cfg, dry_path, cv_path, key, plan_path if plan_path.exists() else None))

    mix, _ = sf.read(mix_path, dtype="float32")
    voc = mix if acapella else sf.read(voc_path, dtype="float32")[0]
    n = min(len(mix), len(voc))
    inst_path = work / "inst.wav"
    # 修音页按伴奏长度对齐试听，清唱存等长的静音轨，绝不叠入原声或旧和声。
    inst = np.zeros_like(mix) if acapella else mix[:n] - voc[:n]
    sf.write(inst_path, inst, SR, subtype="FLOAT")
    # 移调之前把修音页要的存下来（伴奏、和声都是原调的）
    if cfg.get("keepEdit", True):
        keep_edit(work, out, key, scores, cfg["voiceFocus"], has_back=has_back)
    if cfg["voiceFocus"] or not has_back:
        back_path = None
    if not acapella and backing_shift(key):
        shift_backing(inst_path, backing_shift(key))
        if back_path and back_path.exists():
            # 原调和声是拆分缓存的一部分，混音失败后重试也不能再次移调。
            shifted = work / "back-shifted.wav"
            shift_backing(back_path, backing_shift(key), shifted)
            back_path = shifted
    t = time.time()
    mono = mix[:n].mean(1)
    rhythm = beats_of(mono if acapella else inst.mean(1))
    sections = sections_of(mono, rhythm["downbeats"])
    mouth = mouth_of(librosa.load(cv_path, sr=SR, mono=True)[0])
    times["analyze"] = round(time.time() - t, 1); emit(step="analyze", state="done", sec=times["analyze"], bpm=rhythm["bpm"])

    t = time.time()
    mix_song(cv_path, inst_path, back_path, out / "mix.mp3")
    times["mix"] = round(time.time() - t, 1); emit(step="mix", state="done", sec=times["mix"])

    song = {"format": 1, "title": a.title, "artist": a.artist, "source": a.source, "who": a.who, "durationSec": round(n / SR, 2), "keyShift": key, "keyScores": scores, "quality": checked, "leadRescue": rescued, "pitchFix": fixed, "model": Path(cfg["rvcModel"]).stem,
            **rhythm, "sections": sections, "lyrics": lines, "lyricsFrom": found, "mouthHz": MOUTH_HZ, "mouth": mouth, "singingScore": gate["score"], "timings": times}
    song.update(sourceTitle=a.source_title, voiceFocus=cfg["voiceFocus"], indexRate=cfg["indexRate"], voice=cfg.get("voice", ""), **route)
    (out / "song.json").write_text(json.dumps(song, ensure_ascii=False), encoding="utf-8")
    if not cfg.get("keepWork"):
        shutil.rmtree(work, ignore_errors=True)
    emit(step="done", state="done", total=round(sum(times.values()), 1), out=str(out))


if __name__ == "__main__":
    main()
