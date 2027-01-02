"""Import a library version into its own project. Invoked only by the local DSH test host."""
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import threading

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from scipy.io import wavfile
import soundfile as sf

if __package__:
    from . import ensemble_project as project
else:
    import ensemble_project as project


def source_files(directory):
    edit = directory / "edit"
    if edit.resolve() != edit:
        raise ValueError("分轨目录指向别处，请先恢复原分轨")
    paths = {}
    for key, names in (("voice", ("dry.flac", "dry.wav")),
                       ("backing", ("inst.mp3", "inst.wav", "inst.flac")),
                       ("reference", ("orig.mp3", "orig.wav", "orig.flac"))):
        source = next((edit / n for n in names if (edit / n).is_file()), None)
        if source:
            if source.resolve() != source:
                raise ValueError("分轨指向其他目录，未导入")
            paths[key] = source
        elif key != "reference":
            raise ValueError("缺少独立人声或伴奏。请保留原工程，重新指定有修音分轨的歌曲。")
    return paths


def phrases(doc, lines):
    # Use starts, not subtitle ends. Keep the entire original clock including pickups and releases.
    n, rate = doc["frames"], doc["rate"]
    points = {}
    for item in lines:
        time = item.get("start")
        if type(time) in (int, float) and 0 <= time < n / rate and item.get("text"):
            points.setdefault(round(time * rate), []).append(str(item["text"]))
    marks = sorted(k for k in points if k < n)
    if not marks:
        return [project.segment(0, n, "", [doc["tracks"][0]["id"]])]
    return [project.segment(a if i else 0, b, " / ".join(points[a]), [doc["tracks"][i % 2]["id"]])
            for i, (a, b) in enumerate(zip(marks, marks[1:] + [n]))]


def record(request, hashes, folder, doc):
    return dict(song=request["id"], sources=hashes, project=doc["id"],
                media={k: v["sha256"] for k, v in doc["media"].items() if v},
                identity=(folder / "identity").read_text(encoding="ascii"))


def prepare(request, cancelled=None):
    folder = Path(request["folder"])
    song = Path(request["directory"]).resolve()
    token = hashlib.sha256(request["id"].encode()).hexdigest()
    if folder.name != token or folder.resolve() != folder:
        raise ValueError("工程位置与歌曲编号不一致")
    paths = source_files(song)
    hashes = {key: project.digest(path) for key, path in paths.items()}
    if hashes != request["sources"]:
        raise ValueError("歌库分轨已变，请重新打开")
    if folder.exists():
        path = folder / "binding.json"
        if not path.is_file() or path.resolve() != path:
            raise ValueError("缺少工程绑定，请恢复完整工程副本")
        binding = json.loads(path.read_text(encoding="utf-8"))
        try:
            doc = project.load(folder)
        except (OSError, ValueError):
            doc = project.load(folder, recover=True)
        if binding != record(request, hashes, folder, doc):
            raise ValueError("原曲或工程绑定已变化，请恢复匹配的源文件。没有覆盖现有存档。")
        return folder
    folder.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=folder.parent, prefix=".new-") as work:
        parts = {}
        for key, source in paths.items():
            if cancelled and cancelled.is_set():
                raise InterruptedError("已取消导入")
            if source.suffix != ".mp3":
                parts[key] = source
            else:
                # Decode the library's MP3 without resampling, shifting or trimming the tail.
                samples, rate = sf.read(source, dtype="float32")
                parts[key] = Path(work) / (key + ".wav")
                wavfile.write(parts[key], rate, samples)
                del samples
        new = Path(work) / "stage"
        doc = project.create(new, request["title"], **parts)
        doc["segments"] = phrases(doc, request["lines"])
        project.save(new, doc)
        # The initial blank arrangement is internal to the import, not an earlier user edit.
        (new / "previous.json").unlink(missing_ok=True)
        (new / "binding.json").write_text(json.dumps(record(request, hashes, new, doc)), encoding="utf-8")
        if {k: project.digest(p) for k, p in source_files(song).items()} != hashes:
            raise ValueError("导入期间原分轨已改变，请重新选择")
        if cancelled and cancelled.is_set():
            raise InterruptedError("已取消导入")
        if folder.exists() or folder.is_symlink():
            raise FileExistsError("工程位置已被占用，请重新打开")
        new.rename(folder)
    return folder


def run():
    import tkinter as tk
    import ensemble_mix
    import ensemble_render
    import ensemble_studio
    if os.name == "nt":
        import ctypes
        ctypes.windll.user32.SetProcessDPIAware()
    message = json.loads(sys.stdin.buffer.readline())
    stopped = threading.Event()

    def monitor():
        # EOF covers both orderly shutdown and a lost host process.
        try:
            os.read(sys.stdin.fileno(), 1)
        finally:
            stopped.set()

    threading.Thread(target=monitor, daemon=True).start()
    folder = prepare(message, stopped)
    if stopped.is_set():
        return
    root = tk.Tk()
    app = ensemble_studio.Studio(root, project, ensemble_render, ensemble_mix, linked=True)
    root.after(60, lambda: app.open(folder))

    def check_host():
        if stopped.is_set():
            app.host_exit()
        else:
            root.after(250, check_host)
    root.after(250, check_host)
    root.mainloop()


if __name__ == "__main__":
    try:
        run()
    except Exception as error:
        print(str(error) or type(error).__name__, file=sys.stderr, flush=True)
        sys.exit(1)
