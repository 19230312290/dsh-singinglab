"""Conservative harmony suggestions on selected passages of a user's isolated recording."""

from collections import Counter
from copy import deepcopy
import hashlib
import json
import math
from pathlib import Path
from uuid import uuid4

import numpy as np
from scipy.signal import correlate, find_peaks, resample_poly
import soundfile as sf

if __package__:
    from . import ensemble_project as project
else:
    import ensemble_project as project

# Rounded inward from the E40 voiced training distribution. These are suggestion
# guards, not supported range claims. They never constrain manual pitch edits.
RANGES = {"yn": (153, 572), "my": (221, 478), "sr": (163, 514), "hk": (178, 631),
          "na": (195, 358), "kr": (74, 242), "to": (66, 180)}
NAMES = "C C♯ D E♭ E F F♯ G A♭ A B♭ B".split()
KEYS = {name + suffix: {(root + step) % 12 for step in scale}
        for root, name in enumerate(NAMES) for suffix, scale in
        ((" 大调", (0, 2, 4, 5, 7, 9, 11)), (" 小调", (0, 2, 3, 5, 7, 8, 10)))}
TRIADS = [(root, minor, {root, (root + (3 if minor else 4)) % 12, (root + 7) % 12})
          for root in range(12) for minor in (False, True)]
RATE = 12000
STEP = 480  # Independent analyses every 40 ms.


def _note(x):
    """Reject weak, noisy and strongly ambiguous fundamental periods."""
    x = x - x.mean()
    if np.mean(x * x) < 1e-6:
        return None
    original = x
    x = resample_poly(x, 2, 1)
    ac = correlate(x, x, mode="full", method="fft")[len(x) - 1:]
    hi = min(410, len(x) // 3)
    energy = np.r_[0., np.cumsum(x * x)]
    lag = np.arange(hi + 1)
    normalized = 2 * ac[:hi + 1] / np.maximum(1e-12, energy[-1 - lag] + energy[-1] - energy[lag])
    peaks = find_peaks(normalized)[0]
    if not len(peaks):
        return None
    a, b, c = normalized[peaks - 1], normalized[peaks], normalized[peaks + 1]
    offsets = .5 * (a - c) / (a - 2 * b + c)
    heights = b - .25 * (a - c) * offsets
    best = heights.max()
    if best < .76:
        return None
    # Check the earliest candidate *before* restricting the range. Otherwise
    # a very high voice can be mislabelled using a multiple of its period.
    i = np.flatnonzero(heights >= best - .065)[0]
    period = (peaks[i] + offsets[i]) / 2
    if period < 14:
        return None
    # A prominent upper harmonic can create a spurious subharmonic period.
    # Without energy at the candidate fundamental, abstain.
    spec = abs(np.fft.rfft(original * np.hanning(len(original)), n=4096))
    k = round(4096 / period)
    if spec[k - 2:k + 3].max() < .08 * spec.max():
        return None
    return 69 + 12 * math.log2(RATE / (440 * period))


def _chroma(x):
    """A triad needs independent support for all three notes and a unique winner."""
    if len(x) < RATE // 4 or np.mean(x * x) < 1e-7:
        return None
    spectrum = abs(np.fft.rfft((x - x.mean()) * np.hanning(len(x)), n=16384))
    peaks = find_peaks(spectrum, height=spectrum.max() * .08, distance=6)[0]
    chroma = np.zeros(12)
    partials = []
    for i in peaks:
        a, b, c = spectrum[i - 1:i + 2]
        hz = RATE * (i + .5 * (a - c) / (a - 2 * b + c)) / 16384
        if 30 <= hz <= 1700:
            partials.append(hz)
        if 65 <= hz <= 1700:
            note = 69 + 12 * math.log2(hz / 440)
            if abs(note - round(note)) < .38:
                chroma[round(note) % 12] += spectrum[i]
    if not chroma.sum() or all(abs(hz / partials[0] - round(hz / partials[0])) < .02
                               for hz in partials):
        return None
    chroma /= chroma.sum()
    return chroma


def _rank(chroma):
    if chroma is None:
        return None
    scores = sorted(((sum(chroma[list(notes)]), index) for index, (_, _, notes) in enumerate(TRIADS)),
                    reverse=True)
    score, i = scores[0]
    if score < .60 or score - scores[1][0] < .065 or min(chroma[list(TRIADS[i][2])]) < .09:
        return None
    return TRIADS[i]


def _chord(x):
    return _rank(_chroma(x))


def _consensus(frames):
    # Support can flicker on a sustained note, e.g. when drums mask one
    # chord tone. Require agreement across the note, not just one frame.
    usable = [x for x in frames if x is not None]
    if len(usable) < .8 * len(frames) or not usable:
        return None
    winner = _rank(np.mean(usable, axis=0))
    votes = [c for c in map(_rank, usable) if c]
    if not winner or len(votes) < max(3, .4 * len(frames)) or any(c != winner for c in votes):
        return None
    return winner


def _choice(note, chord, scale, limits, lead_key, target_key):
    if note is None or abs(note - round(note)) > .34:
        return None, "气声、滑音或音高不稳"
    if chord is None:
        return None, "伴奏和弦不明确"
    root, minor, tones = chord
    melody = round(note) + lead_key
    if not tones <= scale or melody % 12 not in tones:
        return None, "调性或主唱与和弦不符"
    for interval in (3, 4, -3, -4, 5, -5):
        shift = interval + lead_key - target_key
        hz = 440 * 2 ** ((note + lead_key + interval - 69) / 12)
        if (shift and abs(shift) <= 12 and (melody + interval) % 12 in tones
                and limits[0] <= hz <= limits[1]):
            return (melody, NAMES[root] + ("m" if minor else ""), shift), None
    return None, "超出该角色建议音域"


def _stamp(doc):
    return hashlib.sha256(json.dumps(doc, sort_keys=True).encode()).hexdigest()


def _slice(f, start, size):
    f.seek(start)
    data = f.read(size, always_2d=True).mean(axis=1)
    d = math.gcd(f.samplerate, RATE)
    return resample_poly(data, RATE // d, f.samplerate // d)


def suggest(folder, doc, selected, lead, target, key, *, cancel=None):
    """Return a draft, never update the project or its cached audio here."""
    folder = Path(folder)
    project.verify(folder, doc)
    tracks = {row["id"]: row for row in doc["tracks"]}
    choice = set(selected)
    if lead == target or lead not in tracks or target not in tracks or key not in KEYS or not choice:
        raise ValueError("请先选择片段、调性和两条不同的角色轨")
    a, b = tracks[lead], tracks[target]
    if doc["alignment"]["status"] in ("shifted", "inconsistent") or len({
        doc["backing"]["offset"], a["offset"], b["offset"]
    }) > 1:
        raise ValueError("检测到错位或单轨偏移。请先核对起点，或手动编写和声")
    parts = [s for s in doc["segments"] if s["id"] in choice]
    rate = doc["rate"]
    if len(parts) != len(choice) or sum(s["end"] - s["start"] for s in parts) > 120 * rate:
        raise ValueError("请重新选择不超过两分钟的片段")
    result = dict(stamp=_stamp(doc), target=target, lead=lead, key=key, items=[], skipped={})
    skipped = Counter()
    with sf.SoundFile(folder / doc["media"]["voice"]["path"]) as voice, \
            sf.SoundFile(folder / doc["media"]["backing"]["path"]) as bed:
        for s in parts:
            if lead not in s["tracks"] or s["harmony"].get(lead) or target in s["tracks"]:
                skipped["需要主唱独立领唱，和声轨在本句须空闲"] += 1
                continue
            start, size = s["start"], s["end"] - s["start"]
            if size < .4 * rate:
                skipped["片段太短"] += 1
                continue
            x, y = _slice(voice, start, size), _slice(bed, start, size)
            span = []
            last = None

            def finish():
                pitches = [row[1] for row in span]
                if len(span) < 6 or np.ptp(pitches) > .55 or np.std(pitches) > .17:
                    if span:
                        skipped["短音、转音或颤音"] += 1
                    return
                evidence = _consensus([row[2] for row in span])
                value, reason = _choice(float(np.median(pitches)), evidence, KEYS[key],
                                        RANGES[b["role"]], a["key"], b["key"])
                if not value:
                    skipped[reason] += 1
                    return
                note, chord, shift = value
                frequencies = 440 * 2 ** ((np.asarray(pitches) + b["key"] + shift - 69) / 12)
                low, high = RANGES[b["role"]]
                if frequencies.min() < low or frequencies.max() > high:
                    skipped["超出该角色建议音域"] += 1
                    return
                left = start + round((span[0][0] - STEP // 2) * rate / RATE)
                right = start + round((span[-1][0] + STEP // 2) * rate / RATE)
                result["items"].append(dict(segment=s["id"], start=left, end=right,
                                            pitch=note, chord=chord, shift=int(shift)))

            for i in range(600, min(len(x), len(y)) - 599, STEP):
                if cancel is not None and cancel.is_set():
                    raise InterruptedError("已停止分析，原分工没有改变")
                pitch = _note(x[i - 600:i + 600])
                value = round(pitch) if pitch is not None else None
                if value is None:
                    skipped["气声、滑音或音高不稳"] += 1
                if value != last:
                    finish()
                    span = []
                if value is not None:
                    span.append((i, pitch, _chroma(y[max(0, i - 2400):i + 2400])))
                last = value
            finish()
    result["skipped"] = dict(skipped.most_common())
    return result


def apply(doc, draft, edits):
    """A zero edit omits this note. Existing assignments and offsets are preserved."""
    if _stamp(doc) != draft["stamp"] or len(edits) != len(draft["items"]):
        raise ValueError("工程发生变化，请重新分析")
    target, lead = draft["target"], draft["lead"]
    keys = {t["id"]: t["key"] for t in doc["tracks"]}
    groups = {}
    for suggestion, shift in zip(draft["items"], edits):
        if type(shift) is not int or abs(shift) > 12:
            raise ValueError("请填写 −12 到 12 之间的整数，0 表示跳过")
        if shift:
            if keys[target] + shift == keys[lead]:
                raise ValueError("该音程会变成齐唱。请更换音程或用 0 跳过")
            groups.setdefault(suggestion["segment"], []).append((suggestion["start"], suggestion["end"], shift))
    updated = []
    for part in doc["segments"]:
        notes = groups.pop(part["id"], [])
        if not notes:
            updated.append(part)
            continue
        if lead not in part["tracks"] or target in part["tracks"]:
            raise ValueError("此处已有其他分工，已保留原轨")
        cursor = part["start"]
        first = len(updated)

        def append(left, right, amount):
            if right <= left:
                return
            sub = deepcopy(part)
            sub.update(start=left, end=right)
            sub.update(id=uuid4().hex, text="")
            if amount:
                sub["tracks"].append(target)
                sub["harmony"][target] = amount
            updated.append(sub)

        for start, stop, value in notes:
            if not cursor <= start < stop <= part["end"]:
                raise ValueError("和声建议超出选区")
            append(cursor, start, 0)
            append(start, stop, value)
            cursor = stop
        append(cursor, part["end"], 0)
        # The small lead-in is rarely a useful place for the lyric label.
        # Keep the existing row ID and text over the longest supported note.
        anchor = max((s for s in updated[first:] if target in s["tracks"]),
                     key=lambda s: s["end"] - s["start"])
        anchor.update(id=part["id"], text=part["text"])
    if groups:
        raise ValueError("找不到原来的分句")
    project.validate(dict(doc, segments=updated))
    doc["segments"] = updated
    if any(edits):
        doc["harmony_key"] = draft["key"]
