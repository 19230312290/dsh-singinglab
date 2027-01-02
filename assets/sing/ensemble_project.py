"""Portable ensemble projects. All positions are integer samples on the source clock."""

from copy import deepcopy
from decimal import Decimal
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import tempfile
from uuid import uuid4

import numpy as np
from scipy.signal import resample_poly
from scipy.io import wavfile
import soundfile as sf

if __package__:
    from . import studio_presets, ensemble_alignment
else:
    import studio_presets
    import ensemble_alignment

ROLES = {k: v for k, v in studio_presets.ROLES.items() if k != "neutral"}
KINDS = ("voice", "backing", "reference")


def _require(ok, message):
    if not ok:
        raise ValueError(message)


def timing_warning(doc):
    """Keep export confirmation and automatic-edit guards when the evidence conflicts."""
    timing = doc["alignment"]
    return timing["status"] in ("shifted", "inconsistent") or timing.get("original_status") == "inconsistent"


def _number(value, low, high, *, integer=False):
    _require(type(value) in ((int,) if integer else (int, float)) and low <= value <= high,
             f"参数必须在 {low} 到 {high} 之间" + ("，且为整数" if integer else ""))


def track(role):
    _require(role in ROLES, "请选择已安装的角色")
    return dict(id=uuid4().hex, role=role, name=ROLES[role], model="voice-nine-" + role,
                key=0, index_rate=0., protect=.33, offset=0, gain_db=0., pan=0., mute=False,
                solo=False, bypass=False, locked=False, deess=False, effects=studio_presets.preset(role))


def segment(start, end, text="", tracks=()):
    return dict(id=uuid4().hex, start=start, end=end, text=text, tracks=list(tracks), harmony={})


def validate(doc):
    """Do not interpret filenames, model keys or sample numbers from an unvalidated session."""
    try:
        _require(type(doc) is dict and type(doc["version"]) is int and doc["version"] == 1,
                 "当前只能打开第 1 版多人演唱工程")
        ids = set()

        def identity(value):
            _require(isinstance(value, str) and re.fullmatch("[0-9a-f]{32}", value) and value not in ids,
                     "工程编号无效或重复，请使用恢复副本")
            ids.add(value)

        identity(doc["id"])
        _require(isinstance(doc["title"], str) and doc["title"].strip(), "请填写歌名")
        rate, n = doc["rate"], doc["frames"]
        _number(rate, 16000, 192000, integer=True)
        _number(n, 1, rate * 60 * 60 * 24, integer=True)
        _require(set(doc["media"]) == set(KINDS), "工程音轨记录不完整")
        for key in KINDS:
            row = doc["media"][key]
            if key == "reference" and row is None:
                continue
            _require(row["path"] == f"media/{key}.wav" and re.fullmatch("[0-9a-f]{64}", row["sha256"]),
                     "分轨绑定损坏，请用备份恢复")
            _require(re.fullmatch("[0-9a-f]{64}", row["source_sha256"])
                     and row["rate"] == rate and row["frames"] == n, "分轨时间基准或指纹损坏")
        _require(doc["alignment"]["status"] in ("aligned", "uncertain", "shifted", "inconsistent"),
                 "对齐报告损坏")
        _number(doc["duck_db"], 0, 12)
        rows = doc["tracks"]
        _require(type(rows) is list and 1 <= len(rows) <= len(ROLES), "请保留 1 至 7 条角色轨")
        roles, allowed = set(), set()
        for row in rows + [doc["backing"]]:
            _number(row["offset"], -2 * rate, 2 * rate, integer=True)
            _number(row["gain_db"], -60, 12)
            for key in ("mute", "solo", "locked"):
                _require(type(row[key]) is bool, "轨道开关无效")
            if row is doc["backing"]:
                continue
            identity(row["id"])
            role = row["role"]
            _require(role in ROLES and role not in roles and row["model"] == "voice-nine-" + role,
                     "角色重复或模型与角色不一致")
            _require(isinstance(row["name"], str) and row["name"].strip(), "轨道名称不能为空")
            roles.add(role)
            allowed.add(row["id"])
            _number(row["key"], -24, 24, integer=True)
            _number(row["pan"], -1, 1)
            _number(row["index_rate"], 0, 1)
            _number(row["protect"], 0, .5)
            for key in ("deess", "bypass"):
                _require(type(row[key]) is bool, "效果开关无效")
            studio_presets._validate(row["effects"])
        last = 0
        _require(type(doc["segments"]) is list and doc["segments"], "至少需要一个时间段")
        for item in doc["segments"]:
            identity(item["id"])
            _number(item["start"], last, n - 1, integer=True)
            _number(item["end"], item["start"] + 1, n, integer=True)
            last = item["end"]
            assigned = item["tracks"]
            _require(isinstance(item["text"], str) and type(assigned) is list
                     and len(assigned) == len(set(assigned)) and set(assigned) <= allowed, "歌词或分工无效")
            _require(type(item["harmony"]) is dict and set(item["harmony"]) <= set(assigned),
                     "和声必须属于本句演唱者")
            for value in item["harmony"].values():
                _number(value, -12, 12, integer=True)
    except (KeyError, TypeError, AttributeError, IndexError) as exc:
        raise ValueError("工程缺少必要字段或数据格式错误，请尝试恢复副本") from exc
    return doc


def digest(path):
    with Path(path).open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def _stamp(minutes, seconds, rate, hours="0"):
    seconds = Decimal(seconds.replace(",", "."))
    _require(seconds < 60, "时间码中的秒数应小于 60")
    return round((3600 * int(hours) + 60 * int(minutes) + seconds) * rate)


def parse_lyrics(path, rate, frames):
    """Round absolute timestamps once. Preserve unassigned intros, gaps and blank LRC end markers."""
    path = Path(path)
    _require(path.stat().st_size <= 4_194_304, "歌词文件太大")
    text = path.read_text(encoding="utf-8-sig").strip()
    if path.suffix.lower() == ".srt":
        result = []
        for part in re.split(r"\n[ \t]*\n", text):
            lines = part.strip().splitlines()
            if lines and lines[0].isdigit():
                lines.pop(0)
            _require(lines, "字幕时间码缺失")
            ends = lines[0].split("-->")
            _require(len(ends) == 2, "字幕时间码应包含起止时间")
            times = []
            for raw in ends:
                m = re.fullmatch(r"\s*(\d+):([0-5]\d):(\d\d(?:[.,]\d+)?)\s*", raw)
                _require(m, "字幕时间码无效")
                times.append(_stamp(m[2], m[3], rate, m[1]))
            start, end = times
            _require(0 <= start < end <= frames and (not result or result[-1]["end"] <= start),
                     "字幕越界或相互重叠，请检查时间码")
            result.append(segment(start, end, " ".join(lines[1:])))
    else:
        offset = re.search(r"(?i)\[offset:([+-]?\d+)\]", text)
        delta = round(Decimal(offset[1]) * rate / 1000) if offset else 0
        tag = re.compile(r"\[(\d+):(\d\d(?:\.\d+)?)\]")
        starts = {}
        for line in text.splitlines():
            label = tag.sub("", line).strip()
            for m in tag.finditer(line):
                pos = _stamp(m[1], m[2], rate) + delta
                _require(0 <= pos <= frames and (pos != frames or not label), "歌词时间超出音频范围")
                if label or pos not in starts:
                    starts[pos] = " / ".join(filter(None, (starts.get(pos), label)))
        times = sorted(starts)
        result = [segment(a, b, starts[a]) for a, b in zip(times, times[1:] + [frames]) if starts[a]]
    _require(result, "未找到带时间的歌词，可以先手动分句再导入 LRC 或 SRT")
    return result


def _audio(source, target, rate=None):
    source = Path(source)
    original = digest(source)
    with sf.SoundFile(source) as src:
        _require(src.format in ("WAV", "WAVEX", "FLAC") and src.channels in (1, 2) and src.frames,
                 "请提供非空的单声道或立体声 WAV、FLAC 分轨")
        _number(src.samplerate, 16000, 192000, integer=True)
        rate = rate or src.samplerate
        peak = 0.
        for block in src.blocks(65536, always_2d=True):
            _require(np.isfinite(block).all(), "音轨存在无效的声音数据")
            peak = max(peak, float(np.max(abs(block))))
        if rate != src.samplerate:
            src.seek(0)
            divisor = math.gcd(rate, src.samplerate)
            data = resample_poly(src.read(always_2d=True), rate // divisor, src.samplerate // divisor, axis=0)
            size = round(src.frames * rate / src.samplerate)
            # libsndfile can add a creation timestamp to float WAV. Restoring the
            # same source a day later must reproduce the exact media fingerprint.
            wavfile.write(target, rate, data[:size].astype(np.float32))
        elif src.format == "FLAC":
            src.seek(0)
            with sf.SoundFile(target, "w", rate, src.channels, subtype=src.subtype) as out:
                for block in src.blocks(65536):
                    out.write(block)
        else:
            shutil.copyfile(source, target)
        _require(digest(source) == original, "导入时源文件发生变化，请重试")
        return dict(path="media/" + target.name, sha256=digest(target), source_sha256=original,
                    source_rate=src.samplerate, channels=src.channels, frames=sf.info(target).frames,
                    peak=peak, rate=rate)


def create(root, title, voice, backing, *, reference=None, lyrics=None, roles=("na", "my")):
    root = Path(root)
    _require(voice and backing, "需要分开的人声和伴奏，单份混音无法直接换声")
    if root.exists() or root.is_symlink():
        raise FileExistsError("请为新工程选择尚不存在的目录")
    with tempfile.TemporaryDirectory(dir=root.parent, prefix=".import-") as tmp:
        folder = Path(tmp) / "project"
        media = folder / "media"
        media.mkdir(parents=True)
        v, b, ref = (media / (k + ".wav") for k in KINDS)
        vocal = _audio(voice, v)
        rate, frames = vocal["rate"], vocal["frames"]
        _require(vocal["peak"] > 0, "人声全程静音，请选择可用的独立人声")
        music = _audio(backing, b, rate)
        original = _audio(reference, ref, rate) if reference else None
        _require(all(x is None or x["frames"] == frames for x in (music, original)),
                 "分轨换算后的长度不同，请先核对起点和尾字。未自动拉伸或裁剪")
        _require(not studio_presets._duplicate(v, b), "人声与伴奏相同，请先分离混合录音")
        if original:
            _require(not studio_presets._duplicate(v, ref) and not studio_presets._duplicate(b, ref),
                     "原混音不能是分轨副本")
            alignment = ensemble_alignment.check(ref, v, b)
        else:
            alignment = dict(status="uncertain", reason="没有同版原混音，请试听交接点并按需微调偏移")
        parts = parse_lyrics(lyrics, rate, frames) if lyrics else [segment(0, frames)]
        doc = dict(version=1, id=uuid4().hex, title=title, rate=rate, frames=frames,
                   media=dict(voice=vocal, backing=music, reference=original), alignment=alignment,
                   tracks=[track(role) for role in roles], segments=parts, duck_db=0.,
                   backing=dict(offset=0, gain_db=0., mute=False, solo=False, locked=False))
        (folder / "identity").write_text(_identity(doc), encoding="ascii")
        save(folder, doc)
        folder.rename(root)
    return doc


def _safe(root, path):
    target = root / path
    _require(target.resolve().is_relative_to(root.resolve()) and not target.is_symlink(),
             "工程文件指向外部位置，请检查文件夹")
    return target


def missing(root, doc):
    validate(doc)
    result = []
    for kind, row in doc["media"].items():
        if row is not None:
            path = _safe(Path(root), row["path"])
            if not path.is_file() or digest(path) != row["sha256"]:
                result.append(kind)
    return result


def verify(root, doc):
    problems = missing(root, doc)
    _bound(Path(root), doc)
    _require(not problems, "工程分轨缺失或内容已变，请重新定位原件：" + "、".join(problems))
    for row in doc["media"].values():
        if row:
            data = sf.info(Path(root) / row["path"])
            _require((data.frames, data.samplerate) == (doc["frames"], doc["rate"]), "音频与工程时间基准不符")
    return doc


def relocate(root, doc, kind, source):
    """Restore a missing binding from its exact copy or the original before conversion."""
    root = Path(root)
    _bound(root, validate(doc))
    _require(kind in KINDS and doc["media"][kind], "没有这条分轨")
    info = doc["media"][kind]
    target = _safe(root, info["path"])
    target.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        staged = Path(tmp) / target.name
        if digest(source) == info["sha256"]:
            shutil.copyfile(source, staged)
        else:
            _require(digest(source) == info["source_sha256"], "不是原始分轨，请核对版本")
            _audio(source, staged, doc["rate"])
        _require(digest(staged) == info["sha256"], "原始文件转换结果不一致，已取消恢复")
        if target.exists():
            if digest(target) == info["sha256"]:
                return
            shutil.copyfile(target, root / ("changed-" + uuid4().hex + ".wav"))
        os.replace(staged, target)


def _read(path):
    _require(path.stat().st_size <= 32 * 1024 * 1024, "工程描述文件过大")
    return validate(json.loads(path.read_text(encoding="utf-8-sig"), object_pairs_hook=studio_presets._unique))


def _identity(doc):
    raw = json.dumps([doc["id"], doc["media"]], sort_keys=True, allow_nan=False)
    return hashlib.sha256(raw.encode()).hexdigest()


def _bound(root, doc):
    path = _safe(root, "identity")
    _require(path.is_file() and path.read_text(encoding="ascii") == _identity(doc),
             "工程与原始分轨记录不一致，已停止匹配。请还原同一份工程或选择恢复副本")
    return doc


def load(root, recover=False):
    root = Path(root)
    if not recover:
        return _bound(root, _read(_safe(root, "project.json")))
    for name in ("autosave.json", "previous.json"):
        try:
            return _bound(root, _read(_safe(root, name)))
        except (OSError, ValueError):
            pass
    raise ValueError("未找到可读的自动保存或上一版，请保留当前文件夹")


def _atomic(path, raw):
    with tempfile.TemporaryDirectory(dir=path.parent, prefix=".save-") as tmp:
        staged = Path(tmp) / path.name
        with staged.open("xb") as f:
            f.write(raw)
            f.flush()
            os.fsync(f.fileno())
        os.replace(staged, path)


def save(root, doc, *, autosave=False):
    root = Path(root)
    validate(doc)
    _bound(root, doc)
    raw = (json.dumps(doc, ensure_ascii=False, allow_nan=False, indent=2) + "\n").encode()
    _require(len(raw) <= 32 * 1024 * 1024, "工程过大，请减少分段或缩短歌词")
    main, auto = _safe(root, "project.json"), _safe(root, "autosave.json")
    if main.exists():
        try:
            prior = _bound(root, _read(main))
        except (ValueError, UnicodeError):
            prior = None
        if prior is not None:
            _require(prior["id"] == doc["id"] and prior["media"] == doc["media"],
                     "该目录属于另一份工程或绑定已变化，已停止保存")
        if not autosave:
            if prior is not None:
                _atomic(_safe(root, "previous.json"), main.read_bytes())
            else:
                _atomic(root / ("broken-" + uuid4().hex + ".json"), main.read_bytes())
    _atomic(auto if autosave else main, raw)
    if not autosave:
        auto.unlink(missing_ok=True)


class Editor:
    """Validated edit transactions. History never owns audio data."""

    def __init__(self, doc):
        self.doc = deepcopy(validate(doc))
        self._past, self._future = [], []

    def change(self, fn):
        new = deepcopy(self.doc)
        fn(new)
        validate(new)
        if new == self.doc:
            return False
        self._past = self._past[-79:] + [self.doc]
        self.doc = new
        self._future.clear()
        return True

    def undo(self):
        if not self._past:
            return False
        self._future.append(self.doc)
        self.doc = self._past.pop()
        return True

    def redo(self):
        if not self._future:
            return False
        self._past.append(self.doc)
        self.doc = self._future.pop()
        return True

    def assign(self, ids, track_ids):
        ids, chosen = set(ids), list(track_ids)
        def edit(doc):
            found = set()
            for part in doc["segments"]:
                if part["id"] in ids:
                    found.add(part["id"])
                    part["tracks"] = chosen.copy()
                    part["harmony"] = {k: v for k, v in part["harmony"].items() if k in chosen}
            _require(ids and ids == found, "请重新选择要分配的片段")
        return self.change(edit)

    def split(self, segment_id, at):
        def edit(doc):
            index = self._index(doc, segment_id)
            item = doc["segments"][index]
            _require(item["start"] < at < item["end"], "切点需要落在片段内部")
            second = dict(deepcopy(item), id=uuid4().hex, start=at, text="")
            item["end"] = at
            doc["segments"].insert(index + 1, second)
        return self.change(edit)

    @staticmethod
    def _index(doc, key):
        for i, s in enumerate(doc["segments"]):
            if s["id"] == key:
                return i
        raise ValueError("找不到片段，请重新选择")

    def merge(self, ids):
        keys = set(ids)
        def edit(doc):
            indices = sorted(self._index(doc, key) for key in keys)
            _require(len(keys) >= 2 and indices[-1] - indices[0] + 1 == len(indices), "请选择相邻的片段")
            parts = doc["segments"]
            selected = parts[indices[0]:indices[-1] + 1]
            merged = selected[0]
            _require(all(p["tracks"] == merged["tracks"] and p["harmony"] == merged["harmony"]
                         for p in selected), "合并前请先统一演唱者与和声")
            merged["text"] = " ".join(p["text"] for p in selected if p["text"])
            merged["end"] = selected[-1]["end"]
            parts[indices[0]:indices[-1] + 1] = [merged]
        return self.change(edit)

    def boundary(self, segment_id, edge, at):
        _require(edge in ("start", "end"), "请选择左边界或右边界")
        def edit(doc):
            index = self._index(doc, segment_id)
            items = doc["segments"]
            neighbor = index + (-1 if edge == "start" else 1)
            other = "end" if edge == "start" else "start"
            if 0 <= neighbor < len(items) and items[neighbor][other] == items[index][edge]:
                items[neighbor][other] = at
            items[index][edge] = at
        return self.change(edit)

    def lyrics(self, path):
        return self.change(lambda doc: doc.update(segments=parse_lyrics(path, doc["rate"], doc["frames"])))

    def add_track(self, role):
        channel = track(role)
        self.change(lambda doc: doc["tracks"].append(channel))
        return channel["id"]

    def remove_track(self, track_id):
        def edit(doc):
            _require(any(t["id"] == track_id for t in doc["tracks"]), "未找到该轨道")
            doc["tracks"] = [t for t in doc["tracks"] if t["id"] != track_id]
            for part in doc["segments"]:
                part["tracks"] = [t for t in part["tracks"] if t != track_id]
                part["harmony"].pop(track_id, None)
        return self.change(edit)
