"""Additional, read-only timing evidence for imports with a same-source mix."""

from contextlib import ExitStack

import numpy as np
from scipy.signal import correlate
import soundfile as sf

if __package__:
    from . import track_alignment
else:
    import track_alignment


def _gains(mix, voice, music, rate):
    """Robust two-track gain estimate. Decline unrelated or heavily processed references."""
    width = round(rate / 4)
    count = len(mix) // width
    if count < 8:
        return None
    x, y, z = (v[:count * width].reshape(count, width) for v in (voice, music, mix))

    def dot(a, b):
        return np.einsum("ij,ij->i", a, b)

    xx, yy, xy = dot(x, x), dot(y, y), dot(x, y)
    xz, yz = dot(x, z), dot(y, z)
    det = xx * yy - xy * xy
    good = (det > .1 * xx * yy) & (np.minimum(xx, yy) > width * 1e-10)
    if good.sum() < max(6, count * .3):
        return None
    a = np.median((xz * yy - yz * xy)[good] / det[good])
    b = np.median((yz * xx - xz * xy)[good] / det[good])
    if not (.01 <= abs(a) <= 100 and .01 <= abs(b) <= 100):
        return None
    err = z - a * x - b * y
    # Typical residual must be at least 16 dB below even the quieter track.
    limit = .025 * np.minimum(a * a * xx, b * b * yy)
    if np.mean(dot(err, err)[good] <= limit[good]) < .65:
        return None
    return a, b


def _solo_gain(mix, voice, rate):
    """Prove the reference is a scaled copy of this solo, outside a local edit."""
    width = round(rate / 4)
    count = len(voice) // width
    x, z = (v[:count * width].reshape(count, width) for v in (voice, mix))
    xx = np.einsum("ij,ij->i", x, x)
    zz = np.einsum("ij,ij->i", z, z)
    active = np.maximum(xx, zz) > width * 1e-10
    shared = np.minimum(xx, zz) > width * 1e-10
    if shared.sum() < 6:
        return None
    gain = np.median(np.einsum("ij,ij->i", x, z)[shared] / xx[shared])
    if not .01 <= abs(gain) <= 100:
        return None
    err = z - gain * x
    # A single shared phrase in an unrelated recording is not enough.
    matches = shared & (np.einsum("ij,ij->i", err, err) <= .001 * zz)
    if matches.sum() < max(6, .8 * active.sum()):
        return None
    return gain


def _match(x, target, rate, tolerance_ms):
    """Find an actual displaced waveform, not just two voices following the same beat."""
    width, hop, limit, guard = (round(ms * rate / 1000) for ms in (35, 10, 80, 2))

    def energy(data):
        total = np.r_[0., np.cumsum(data * data, dtype=np.float64)]
        return total[width:] - total[:-width]

    xx, yy, err = energy(x), energy(target), energy(x - target)
    starts = np.arange(0, len(xx), hop)
    active = (xx[starts] > width * 1e-11) & (err[starts] > .15 * xx[starts])
    candidates = starts[active]
    # Bound FFT work even if processing changes the entire quieter stem.
    # Preserve neighbouring windows around the strongest discrepancies.
    if len(candidates) > 64:
        scores = err[candidates]
        peaks = candidates[np.argpartition(scores, -12)[-12:]]
        candidates = np.intersect1d(candidates, (peaks[:, None] + np.arange(-2, 3) * hop).ravel())
    run = []
    for pos in candidates:
        lo, hi = max(0, pos - limit), min(len(yy), pos + limit + 1)
        corr = correlate(target[lo:hi + width - 1], x[pos:pos + width], mode="valid", method="fft")
        # Relative squared reconstruction error. This retains polarity and
        # amplitude, unlike a normalized correlation of two periodic notes.
        ratio = (xx[pos] + yy[lo:hi] - 2 * corr) / xx[pos]
        k = int(ratio.argmin())
        lag = int(pos - lo - k)
        if abs(lag) * 1000 / rate <= tolerance_ms or ratio[k] > .003:
            continue
        other = min(ratio[:max(0, k - guard)].min(initial=np.inf),
                    ratio[k + guard + 1:].min(initial=np.inf))
        if other < max(.001, 15 * ratio[k]):
            continue
        if run and (pos - run[-1][0] > hop * 2 or abs(lag - run[-1][1]) > 1):
            run.clear()
        run.append((int(pos), lag))
        if len(run) == 3:
            return run[0][0], run[-1][0] + width, int(np.median([delay for _, delay in run]))
    return None


def _probe(reference, voice, backing, tolerance_ms, *, solo=False):
    with ExitStack() as stack:
        files = [stack.enter_context(sf.SoundFile(p)) for p in (reference, voice, backing)]
        n, rate = files[0].frames, files[0].samplerate
        channels = max(f.channels for f in files)
        width = min(n, max(2 * rate, min(8 * rate, 352800)))
        if width < 2 * rate:
            return None
        # The overlapping context covers both the lag search and three
        # analysis windows. No clip of the song is loaded in full by design.
        step = width - round(.4 * rate)
        for origin in range(0, n, step):
            start = min(origin, n - width)
            blocks = track_alignment._read(files, start, width)
            for channel in range(channels):
                mix, v, b = (data[:, min(channel, data.shape[1] - 1)] for data in blocks)
                if solo:
                    if np.any(b):
                        continue
                    gain = _solo_gain(mix, v, rate)
                    if gain is None:
                        continue
                    pairs = (("voice", v * gain, mix),)
                else:
                    factors = _gains(mix, v, b, rate)
                    if factors is None:
                        continue
                    vocal, music = v * factors[0], b * factors[1]
                    pairs = (("voice", vocal, mix - music), ("backing", music, mix - vocal))
                for track, stem, target in pairs:
                    hit = _match(stem, target, rate, tolerance_ms)
                    if hit:
                        i, j, lag = hit
                        return dict(track=track, channel=channel + 1, start=start + i, end=start + j,
                                    lag_samples=lag, lag_ms=round(lag * 1000 / rate, 3))
            if start + width == n:
                break
    return None


def check(reference, voice, backing):
    """Keep existing warnings. A silent backing track cannot certify alignment."""
    result = track_alignment.check(reference, voice, backing)
    tracks = result["tracks"]
    solo = (result["status"] == "uncertain" and bool(tracks.get("backing"))
            and all(c.get("detail", {}).get("active") == 0 for c in tracks["backing"])
            and all(c["status"] == "aligned" for c in tracks["voice"]))
    if result["status"] == "aligned" or solo:
        hint = _probe(reference, voice, backing, result["tolerance_ms"], solo=solo)
        if hint is not None:
            name = "人声" if hint["track"] == "voice" else "伴奏"
            direction = "晚" if hint["lag_samples"] > 0 else "早"
            when = hint["start"] / result["sample_rate"]
            message = (f"约 {when:.2f} 秒处的{name}可能{direction}了 {abs(hint['lag_ms']):g} 毫秒。"
                       "请试听这一小段，音轨位置保持不变。")
            result.update(status="inconsistent", reason=message, local_hint=hint)
    return result
