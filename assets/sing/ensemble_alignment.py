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


def _linearize(mix, voice, backing, rate, factors):
    """Recover a mildly compressed reference for comparison only.

    Estimate z + c*z^3 + d*z^5 = a*x + b*y in alternating 250 ms windows.
    Use no shifted samples or delay parameters. Reject the fit unless it also
    reduces reconstruction error in the intervening, unseen windows.
    """
    width = round(rate / 4)
    count = len(mix) // width
    if count < 12:
        return None
    x, y, z = (v[:count * width].reshape(count, width) for v in (voice, backing, mix))

    def power(v):
        return np.einsum("ij,ij->i", v, v)

    a, b = factors
    scale = np.minimum(a * a * power(x), b * b * power(y))
    baseline = power(z - a * x - b * y)
    active = scale > width * 1e-10
    train = np.arange(count) % 2 == 0
    # Ignore discrepancies too small to need a correction, or too large for
    # a reliable same-source fit. Cap the per-window regression work.
    good = active & (baseline > 1e-9 * scale) & (baseline < .025 * scale)
    if np.sum(good & train) < 4 or np.sum(good & ~train) < 4:
        return None
    stride = max(1, width // 400)
    estimates = []
    for pos in np.flatnonzero(good & train):
        u = z[pos, ::stride]
        t = u * u
        basis = np.stack((x[pos, ::stride], y[pos, ::stride], -u * t, -u * t * t), axis=1)
        try:
            fit, _, rank, _ = np.linalg.lstsq(basis, u, rcond=1e-8)
        except np.linalg.LinAlgError:
            return None
        if rank == 4:
            estimates.append(fit)
    if len(estimates) < 4:
        return None
    ga, gb, c, d = np.median(estimates, axis=0)
    peak2 = np.max(np.abs(mix)) ** 2
    # Bound the inverse gain at the loudest sample and require monotonicity.
    if not (0 <= c * peak2 <= .25 and 0 <= d * peak2 ** 2 <= .1
            and abs(ga / a - 1) < .1 and abs(gb / b - 1) < .1):
        return None
    square = mix * mix
    corrected = mix * (1 + square * (c + d * square))
    error = corrected[:count * width].reshape(count, width) - ga * x - gb * y
    improved = power(error) < baseline * .1
    if np.mean(improved[active & ~train]) < .75:
        return None
    return corrected, ga, gb


def _pairs(mix, voice, backing, rate):
    factors = _gains(mix, voice, backing, rate)
    if factors is None:
        return
    vocal, music = voice * factors[0], backing * factors[1]
    yield "voice", vocal, mix - music
    yield "backing", music, mix - vocal
    # Only try a nonlinear reference after both original probes missed.
    restored = _linearize(mix, voice, backing, rate, factors)
    if restored is not None:
        corrected, a, b = restored
        yield "voice", voice * a, corrected - backing * b
        yield "backing", backing * b, corrected - voice * a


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
                    pairs = _pairs(mix, v, b, rate)
                for track, stem, target in pairs:
                    hit = _match(stem, target, rate, tolerance_ms)
                    if hit:
                        i, j, lag = hit
                        return dict(track=track, channel=channel + 1, start=start + i, end=start + j,
                                    lag_samples=lag, lag_ms=round(lag * 1000 / rate, 3))
            if start + width == n:
                break
    return None


def _mix_ratio(z, x, y, fixed=None):
    """Check a static, unshifted sum at every sample, including quiet sections."""
    # A one-to-one mixer sends almost equal sums to almost equal outputs.
    # Adjacent reference levels with different sources give dx*a + dy*b ~ 0.
    order = np.argsort(z)
    dz, dx, dy = (np.diff(t[order]) for t in (z, x, y))
    close = ((dz > 0) & (dz < 1e-5 * z.std()) &
             (np.abs(dx) > .1 * x.std()) & (np.abs(dy) > .1 * y.std()))
    if close.sum() < 300:
        return None
    if fixed is None:
        d = dx[close]
        ratio = -np.dot(d, dy[close]) / np.dot(d, d)
        if not .01 <= ratio <= 100:
            return None
        combined = x * ratio + y
        energy = np.dot(combined, combined)
        if energy < .1 * (np.dot(x, x) * ratio ** 2 + np.dot(y, y)):
            return None
        b = np.dot(combined, z) / energy
        a = ratio * b
        if not (.01 <= a <= 100 and .01 <= b <= 100):
            return None
    else:
        a, b = fixed

    # With z sorted, the proposed pre-limiter sum must also be sorted.
    # Check both slope bounds against ALL earlier samples, not just adjacent
    # pairs. Only allow round-off local to the samples being compared.
    v, m, ref = (a * x)[order], (b * y)[order], z[order]
    before = v + m
    eps = 4 * np.finfo(np.float32).eps * (abs(v) + abs(m) + abs(ref))
    for data in (before - .4 * ref, 3 * ref - before):
        if np.any(np.maximum.accumulate(data - eps) > data + eps):
            return None
        if np.any((ref > 0) & (data < -eps)) or np.any((ref < 0) & (data > eps)):
            return None
    return a, b


def _same_mix(reference, voice, backing):
    """Require the same gains throughout every channel. Fail closed on gaps."""
    with ExitStack() as stack:
        files = [stack.enter_context(sf.SoundFile(p)) for p in (reference, voice, backing)]
        channels = max(f.channels for f in files)
        n, rate = files[0].frames, files[0].samplerate
        width = min(n, 8 * rate, 352800)
        if width < 2 * rate:
            return False
        gains = [None] * channels
        for origin in range(0, n, width):
            blocks = track_alignment._read(files, min(origin, n - width), width)
            for ch in range(channels):
                signals = (d[:, min(ch, d.shape[1] - 1)] for d in blocks)
                gains[ch] = _mix_ratio(*signals, fixed=gains[ch])
                if gains[ch] is None:
                    return False
    return True


def check(reference, voice, backing):
    """Retain conflicting measurements as uncertain. A silent backing track cannot certify alignment."""
    result = track_alignment.check(reference, voice, backing)
    tracks = result["tracks"]
    states = {row["status"] for group in tracks.values() for row in group}
    if (result["status"] == "inconsistent" and states == {"inconsistent", "aligned"}
            and _same_mix(reference, voice, backing)):
        result.update(status="uncertain", original_status="inconsistent",
                      reason="分轨与原混音的波形能对上，但时间检查有分歧。请先试听，不要整体挪轨。")
        return result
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
