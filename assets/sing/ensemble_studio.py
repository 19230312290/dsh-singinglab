"""独立多人演唱工作室。运行 python ensemble_studio.py [工程目录]。"""

import argparse
import copy
from datetime import datetime
import os
import json
from pathlib import Path
import queue
import tempfile
import threading
import uuid

import numpy as np
import soundfile as sf

if __package__:
    from .ensemble_transport import Player, clock, coordinate, pcm, peaks, region, touching
    from .studio_presets import ROLES
    from .ensemble_mixer import Mixer, state_text
    from .ensemble_balance_ui import Balance
    from .ensemble_harmony_ui import Harmony
else:
    from ensemble_transport import Player, clock, coordinate, pcm, peaks, region, touching
    from studio_presets import ROLES
    from ensemble_mixer import Mixer, state_text
    from ensemble_balance_ui import Balance
    from ensemble_harmony_ui import Harmony


INK, SOFT, PAPER, RULE, ACCENT = "#182b42", "#566b80", "#eff3f8", "#dce4ec", "#2055af"
WHITE, DARK, ERROR = "#ffffff", "#14263e", "#ae3638"
PALETTE = ("#335ab1", "#04796e", "#8650ac", "#ad5427", "#33728a", "#934a68", "#526b37")


def track_names(doc):
    return {t["id"]: f"{i:02}  {t['name']}" for i, t in enumerate(doc["tracks"], 1)}


def selection_label(seg, names):
    parts = []
    for tid in seg["tracks"]:
        interval = seg["harmony"].get(tid, 0)
        parts.append(names[tid].split("  ", 1)[1] + (f" {interval:+}" if interval else ""))
    return " + ".join(parts) or "仅伴奏"


def set_voices(doc, ids, chosen, intervals):
    for s in doc["segments"]:
        if s["id"] in ids:
            s["tracks"] = list(chosen)
            s["harmony"] = {key: intervals[key] for key in chosen if intervals.get(key)}


def new_directory(parent):
    return parent / ("SingingLab-" + datetime.now().strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:8])


def media_path(folder, doc, name):
    return folder / doc["media"][name]["path"]


def last_export(folder, project_id):
    """仅恢复当前工程内有匹配清单的成品目录，不打开外部路径。"""
    home = folder.resolve()
    exports = home / "exports"
    try:
        if not exports.is_dir() or exports.resolve().parent != home:
            return None
        candidates = sorted(exports.glob("*/manifest.json"),
                            key=lambda p: p.stat().st_mtime_ns, reverse=True)
    except (OSError, RuntimeError):
        return None
    for manifest in candidates:
        try:
            if manifest.resolve() != manifest or manifest.stat().st_size > 8 * 1024 ** 2:
                continue
            report = json.loads(manifest.read_text(encoding="utf-8"))
            if (isinstance(report, dict) and report.get("project_id") == project_id
                    and report.get("mix") == "mix.wav" and (manifest.parent / "mix.wav").is_file()):
                return manifest.parent
        except (ValueError, OSError, RuntimeError):
            continue
    return None


def build_preview(folder, doc, render, mix, temp, progress, cancel, *, generate=False, output=None, dry=False):
    """生成、试听和导出使用同一份配置快照。不把失败的结果替换进播放器。"""
    if generate:
        stems = render.render(folder, doc, progress=progress, cancel=cancel)
    else:
        stems = render.cached(folder, doc)
    if cancel.is_set():
        raise InterruptedError("已停止，已完成的人声仍可复用")
    if output is not None:
        return mix.export(folder, doc, stems, output, dry=dry, cancel=cancel)
    target = temp / uuid.uuid4().hex[:12]
    report = mix.export(folder, doc, stems, target, dry=dry, cancel=cancel)
    if cancel.is_set():
        raise InterruptedError("已停止，已完成的人声仍可复用")
    paths = {}
    for key, name in {"mix": report["mix"], **report["files"]}.items():
        if cancel.is_set():
            raise InterruptedError("已停止，已完成的人声仍可复用")
        paths[key] = pcm(target / name, target / (uuid.uuid4().hex[:12] + ".wav"))
    return target, stems, paths, report


def audition_range(doc):
    """Bounds for comparing the same few seconds, in original sample time."""
    data = doc["alignment"]
    hint = data.get("local_hint")
    if data["status"] != "inconsistent" or not isinstance(hint, dict):
        return None
    a, b = hint.get("start"), hint.get("end")
    if (hint.get("track") not in ("voice", "backing") or type(a) is not int or type(b) is not int
            or not 0 <= a < b <= doc["frames"] or b - a > doc["rate"]):
        return None
    return max(0, a - doc["rate"]), min(doc["frames"], b + doc["rate"])


class Studio:
    def __init__(self, root, project, render, mix, *, linked=False):
        self.linked, self.host_lost = linked, False
        import tkinter as tk
        from tkinter import filedialog, messagebox, ttk

        self.root, self.tk, self.ttk = root, tk, ttk
        self.dialog, self.messages = filedialog, messagebox
        self.project, self.render, self.mix = project, render, mix
        self.editor = self.project_dir = self.result = None
        self.temp = tempfile.TemporaryDirectory(prefix="sl-")
        self.preview = None
        self.player = Player()
        self.sources, self.stems, self.states = {}, {}, {}
        self.position = self.play_frames = 0
        self.scale = max(1., root.winfo_fpixels("1i") / 96)
        self.wave = (np.array([]), 1)
        self.drag = None
        self.busy = self.dirty = self.closing = False
        self.events, self.cancel = queue.Queue(), threading.Event()
        self.selected, self.options, self.controls = [], {}, []
        self.extensions = []
        self.loop, self.snap, self.dry = tk.BooleanVar(), tk.BooleanVar(value=True), tk.BooleanVar()
        self.track_focus = None
        self.ready = False
        self.pixels = self.px(70)
        self.readout, self.title, self.hint = tk.StringVar(value="00:00.000"), tk.StringVar(), tk.StringVar()
        self.status = tk.StringVar(value="新建工程，或打开包含 project.json 的文件夹。原录音始终保留。")
        root.title("SingingLab  ·  多人演唱工作室")
        root.option_add("*Font", "{Microsoft YaHei UI} 10")
        root.configure(bg=PAPER)
        w = min(self.px(1340), root.winfo_screenwidth() - self.px(20))
        h = min(self.px(920), root.winfo_screenheight() - self.px(78))
        root.geometry(f"{w}x{h}+{max(0, (root.winfo_screenwidth()-w)//2)}+{self.px(12)}")
        root.minsize(min(w, self.px(830)), min(h, self.px(580)))
        root.protocol("WM_DELETE_WINDOW", self.close)
        self.make_widgets()
        self.balance = Balance(self, build_preview)
        self.harmony = Harmony(self, build_preview)
        self.ready = True
        self.enabled()
        for key, fn in (("<Control-z>", self.undo), ("<Control-y>", self.redo),
                        ("<Control-s>", self.save), ("<space>", self.play)):
            root.bind(key, lambda e, action=fn: self.shortcut(e, action))
        root.after(35, self.tick)

    @property
    def doc(self):
        return self.editor.doc

    def px(self, n):
        return round(n * self.scale)

    def label(self, parent, text="", fg=INK, size=10, bold=False, **kwargs):
        return self.tk.Label(parent, text=text, bg=parent["bg"], fg=fg,
                             font=("Microsoft YaHei UI", size, "bold" if bold else "normal"), **kwargs)

    def button(self, parent, text, fn, primary=False, *, global_=False, compact=False):
        dark = parent["bg"] == DARK
        bg, fg = (ACCENT, WHITE) if primary else (("#2a415e", WHITE) if dark else ("#e7eef8", INK))
        button = self.tk.Button(parent, text=text, bg=bg, fg=fg, bd=0, relief="flat", cursor="hand2",
                                activebackground="#d3e6ff", activeforeground=INK, command=fn,
                                disabledforeground="#8293a7", padx=self.px(6 if compact else 10), pady=self.px(5))
        self.controls.append((button, global_))
        return button

    def make_widgets(self):
        tk, ttk, px = self.tk, self.ttk, self.px
        head = tk.Frame(self.root, bg=DARK, padx=px(14), pady=px(9))
        head.pack(fill="x")
        self.label(head, "SingingLab", WHITE, 14, True).pack(side="left")
        self.label(head, "   /   多人演唱", "#b1c7e6", 10).pack(side="left")
        actions = [("保存", self.save, False)]
        if self.linked:
            actions.append(("返回歌库", self.close, True))
        else:
            actions.extend([("打开工程", self.open_dialog, True), ("新建", self.create_dialog, True)])
        for label, callback, global_ in actions:
            self.button(head, label, callback, global_=global_).pack(side="right", padx=px(3))
        self.label(head, textvariable=self.title, fg=WHITE, bold=True, anchor="w").pack(
            side="left", fill="x", expand=True, padx=px(18))
        top = tk.Frame(self.root, bg=WHITE, padx=px(12), pady=px(8))
        top.pack(fill="x")
        self.play_btn = self.button(top, "▶ 播放", self.play, True)
        self.play_btn.pack(side="left")
        self.button(top, "回起点", lambda: self.seek(0), compact=True).pack(side="left", padx=px(4))
        self.label(top, textvariable=self.readout, fg=ACCENT, size=11, bold=True,
                   width=11).pack(side="left", padx=px(1))
        self.loop_btn = tk.Checkbutton(top, text="循环选区", bg=WHITE, fg=INK,
                                       variable=self.loop, command=self.adjust_loop)
        self.loop_btn.pack(side="left")
        self.channel = ttk.Combobox(top, state="readonly", width=13)
        self.channel.pack(side="left", padx=px(4))
        self.channel.bind("<<ComboboxSelected>>", self.switch)
        for label, fn in (("导出…", self.export_dialog), ("生成 / 重试", self.generate),
                          ("重做", self.redo), ("撤销", self.undo)):
            self.button(top, label, fn, label == "生成 / 重试", compact=True).pack(side="right", padx=px(2))
        foot = tk.Frame(self.root, bg=DARK, padx=px(12), pady=px(7))
        foot.pack(side="bottom", fill="x")
        self.cancel_btn = self.button(foot, "取消任务", self.stop_job, compact=True)
        self.cancel_btn.pack(side="right")
        self.folder_btn = self.button(foot, "打开导出目录", self.open_result)
        self.folder_btn.pack(side="right", padx=px(6))
        self.status_label = self.label(foot, textvariable=self.status, fg="#dbedff", anchor="w", justify="left")
        self.status_label.pack(fill="x", expand=True, side="left")
        self.status_label.bind("<Configure>", lambda e: self.status_label.configure(wraplength=max(100, e.width-4)))

        rail = tk.Frame(self.root, bg=PAPER, padx=px(12), pady=px(7))
        rail.pack(fill="x")
        for title, fn in (("−", lambda: self.zoom(.72)), ("+", lambda: self.zoom(1.4)),
                          ("全曲", self.fit)):
            self.button(rail, title, fn, compact=True).pack(side="right", padx=px(2))
        self.snap_btn = tk.Checkbutton(rail, text="吸附 50 ms", bg=PAPER, fg=SOFT, variable=self.snap)
        self.snap_btn.pack(side="right", padx=px(4))
        self.dry_btn = tk.Checkbutton(rail, text="干声", bg=PAPER, fg=SOFT, variable=self.dry, command=self.toggle_dry)
        self.dry_btn.pack(side="right", padx=px(2))
        self.bar_extra = tk.Frame(rail, bg=PAPER)
        self.bar_extra.pack(side="right", padx=px(4))
        self.label(rail, textvariable=self.hint, fg=SOFT, anchor="w", size=9).pack(side="left", fill="x", expand=True)

        paned = tk.PanedWindow(self.root, orient="vertical", bg=RULE, sashwidth=px(6), bd=0, relief="flat")
        paned.pack(fill="both", expand=True, padx=px(10), pady=(0, px(8)))
        self.timeline = paned
        self.warning = tk.Frame(self.root, bg="#fff3de", padx=px(12), pady=px(4))
        self.compare = self.button(self.warning, "听原混音", lambda: self.audition(True), compact=True)
        self.compare.pack(side="right")
        self.button(self.warning, "试听疑点", self.audition, primary=True, compact=True).pack(side="right", padx=px(6))
        self.problem = self.label(self.warning, fg="#804010", anchor="w", size=9)
        self.problem.pack(side="left", fill="x", expand=True)
        wave = tk.Frame(paned, bg=WHITE)
        paned.add(wave, height=px(314), minsize=px(145), stretch="always")
        wave.rowconfigure(0, weight=1)
        wave.columnconfigure(1, weight=1)
        self.legend = tk.Canvas(wave, width=px(151), bg=WHITE, bd=0, highlightthickness=0)
        self.legend.grid(row=0, column=0, sticky="nsew")
        self.canvas = tk.Canvas(wave, bg=WHITE, highlightthickness=0, bd=0, cursor="crosshair")
        self.canvas.grid(row=0, column=1, sticky="nsew")
        self.scroll = ttk.Scrollbar(wave, orient="horizontal", command=self.xscroll)
        self.scroll.grid(row=1, column=1, sticky="ew")
        self.vscroll = ttk.Scrollbar(wave, orient="vertical", command=self.yscroll)
        self.vscroll.grid(row=0, column=2, sticky="ns")
        self.canvas.configure(xscrollcommand=self.scroll.set, yscrollcommand=self.vscroll.set)
        self.canvas.bind("<Configure>", lambda e: self.draw())
        self.canvas.bind("<ButtonPress-1>", self.press)
        self.canvas.bind("<B1-Motion>", self.motion)
        self.canvas.bind("<ButtonRelease-1>", self.release)
        self.canvas.bind("<MouseWheel>", self.wheel)
        self.legend.bind("<MouseWheel>", self.wheel)
        self.legend.bind("<Button-1>", self.legend_click)
        lower = tk.Frame(paned, bg=WHITE)
        paned.add(lower, minsize=px(218), stretch="always")
        self.editor_area(lower)
        self.empty()

    def editor_area(self, parent):
        tk, ttk, px = self.tk, self.ttk, self.px
        side = tk.Frame(parent, bg=WHITE, width=px(320), padx=px(10), pady=px(8))
        side.pack(side="right", fill="y")
        side.pack_propagate(False)
        self.label(side, "分配演唱", size=11, bold=True).pack(anchor="w")
        self.summary = self.label(side, "选一句或按住 Shift 连选", fg=SOFT, size=9, anchor="w")
        self.summary.pack(fill="x")
        actions = tk.Frame(side, bg=WHITE)
        actions.pack(side="bottom", fill="x", pady=(px(4), 0))
        self.button(actions, "应用分工", self.assign, True).pack(side="left")
        self.button(actions, "仅伴奏", lambda: self.assign(clear=True), compact=True).pack(side="left", padx=px(5))
        self.button(actions, "加角色", self.add_track, compact=True).pack(side="right")
        self.track_list = tk.Canvas(side, bg=WHITE, highlightthickness=0)
        scroll = ttk.Scrollbar(side, command=self.track_list.yview)
        scroll.pack(side="right", fill="y")
        self.track_list.configure(yscrollcommand=scroll.set)
        self.track_list.pack(fill="both", expand=True)
        self.track_body = tk.Frame(self.track_list, bg=WHITE)
        self.track_list.create_window(0, 0, window=self.track_body, anchor="nw")
        self.track_body.bind("<Configure>", lambda e: self.track_list.configure(scrollregion=self.track_list.bbox("all")))
        tk.Frame(parent, bg=RULE, width=px(1)).pack(side="right", fill="y")
        left = tk.Frame(parent, bg=WHITE, pady=px(8), padx=px(9))
        left.pack(fill="both", expand=True)
        bar = tk.Frame(left, bg=WHITE)
        bar.pack(fill="x", pady=(0, px(7)))
        for label, fn in (("导入歌词", self.import_lyrics), ("在此拆分", self.split), ("合并", self.merge),
                          ("改词与时间", self.edit_line), ("轨道", self.track_dialog)):
            self.button(bar, label, fn, compact=True).pack(side="left", padx=(0, px(4)))
        style = ttk.Style()
        style.theme_use("clam")
        style.configure("En.Treeview", rowheight=px(31), foreground=INK, background=WHITE, fieldbackground=WHITE,
                        relief="flat", borderwidth=0, font=("Microsoft YaHei UI", 10))
        style.configure("En.Treeview.Heading", foreground=SOFT, background=PAPER, padding=(px(3), px(4)),
                        font=("Microsoft YaHei UI", 9), relief="flat")
        style.map("En.Treeview", background=[("selected", "#dceaff")], foreground=[("selected", ACCENT)])
        self.table = ttk.Treeview(left, show="headings", columns=("at", "line", "who"),
                                  style="En.Treeview", selectmode="extended", height=5)
        for name, title, size in (("at", "起点", 102), ("line", "分句  ·  双击编辑", 218), ("who", "演唱角色", 145)):
            self.table.column(name, width=px(size), minwidth=px(60), stretch=name != "at")
            self.table.heading(name, text=title, anchor="w")
        scroll = ttk.Scrollbar(left, command=self.table.yview)
        scroll.pack(side="right", fill="y")
        self.table.configure(yscrollcommand=scroll.set)
        self.table.pack(fill="both", expand=True)
        self.table.bind("<<TreeviewSelect>>", self.select_rows)
        self.table.bind("<Double-1>", lambda e: self.edit_line())

    def shortcut(self, event, fn):
        if event.widget.winfo_toplevel() == self.root and event.widget.winfo_class() not in (
            "Entry", "TEntry", "TCombobox", "TSpinbox", "Button", "Checkbutton"
        ):
            if self.editor and not self.busy:
                fn()
                return "break"

    def notice(self, text):
        self.status_label.configure(fg="#dbedff")
        self.status.set(text if len(text) <= 160 else text[:158] + "…")

    def alert(self, error):
        self.status_label.configure(fg="#ffc8c5")
        self.status.set("操作未完成。原件已保留，请检查提示后重试。")
        self.messages.showerror("请检查", str(error) or "请检查输入文件与引擎后重试", parent=self.root)

    def enabled(self):
        for item, global_ in self.controls:
            item.configure(state="normal" if not self.busy and (global_ or self.editor) else "disabled")
        self.cancel_btn.configure(state="normal" if self.busy and self.job_kind in ("generate", "listen", "export", "analysis") else "disabled")
        self.folder_btn.configure(state="normal" if self.result and not self.busy else "disabled")
        self.channel.configure(state="readonly" if self.sources and not self.busy else "disabled")
        for widget in (self.snap_btn, self.loop_btn, self.dry_btn):
            widget.configure(state="normal" if self.editor and not self.busy else "disabled")
        self.table.configure(selectmode="none" if self.busy else "extended")
        for button in self.extensions:
            button.configure(state="normal" if self.editor and not self.busy else "disabled")
        self.play_btn.configure(text="Ⅱ 暂停" if self.player.playing else "▶ 播放")

    def empty(self):
        self.title.set("未打开工程")
        self.hint.set("用已有的人声和伴奏开始，歌词可以稍后导入。")
        self.canvas.delete("all")
        x, y = self.px(26), self.px(32)
        self.canvas.create_text(x, y, text="先选一首歌，再让每个人唱自己的部分", fill=INK, anchor="nw",
                                font=("Microsoft YaHei UI", 15, "bold"))
        for i, line in enumerate(("01    点上方「新建」，选择独立人声和伴奏，或打开已有工程。",
                                  "02    点击歌词或拖选波形，勾选一位或多位角色，应用分工。",
                                  "03    生成后切换总混音或单独音轨，确认后再导出。")):
            self.canvas.create_text(x, y + self.px(46 + i*30), text=line, fill=SOFT, anchor="nw")

    def popup(self, name):
        win = self.tk.Toplevel(self.root)
        win.title(name)
        win.configure(bg=WHITE, padx=self.px(15), pady=self.px(12))
        win.transient(self.root)
        win.grab_set()
        win.bind("<Escape>", lambda e: win.destroy())
        self.label(win, name, size=13, bold=True).pack(anchor="w", pady=(0, self.px(8)))
        return win

    def field(self, win, label, initial="", picker=None, width=34):
        row = self.tk.Frame(win, bg=WHITE)
        row.pack(fill="x", pady=self.px(4))
        self.label(row, label, anchor="w", width=12).pack(side="left")
        var = self.tk.StringVar(value=initial)
        box = self.ttk.Entry(row, textvariable=var, width=width)
        box.pack(side="left", fill="x", expand=True)

        def browse():
            path = picker()
            if path:
                var.set(path)
                box.xview_moveto(1)
        if picker:
            self.ttk.Button(row, text="浏览…", command=browse, width=7).pack(side="left", padx=(self.px(6), 0))
        return var

    def confirm(self, win, callback, label="确定"):
        def run():
            try:
                callback()
            except Exception as error:
                self.messages.showerror("请检查", str(error), parent=win)
                return
            win.destroy()
        row = self.tk.Frame(win, bg=WHITE)
        row.pack(fill="x", pady=(self.px(10), 0))
        self.tk.Button(row, text=label, command=run, bg=ACCENT, fg=WHITE, bd=0, padx=self.px(14),
                       pady=self.px(6), cursor="hand2").pack(side="right")
        self.ttk.Button(row, text="取消", command=win.destroy).pack(side="right", padx=self.px(8))

    def may_leave(self):
        if not self.dirty:
            return True
        answer = self.messages.askyesnocancel("保存工程", "保存本次改动吗？选“否”会保留自动存档供恢复。", parent=self.root)
        return answer is not None and (not answer or self.save())

    def lyrics_picker(self, parent):
        return self.dialog.askopenfilename(parent=parent, title="导入带时间的歌词", filetypes=[("歌词与字幕", "*.lrc *.srt")])

    def create_dialog(self):
        if not self.may_leave():
            return
        win = self.popup("新建多人演唱工程")
        self.label(win, "需要 WAV 或 FLAC 的独立人声和伴奏。只有混音时，请先分离。", fg=SOFT).pack(anchor="w")
        title = self.field(win, "歌曲名", "我的合唱")
        parent = self.field(win, "保存位置", picker=lambda: self.dialog.askdirectory(parent=win, title="将新建一个工程文件夹"))
        def audio():
            return self.dialog.askopenfilename(parent=win, filetypes=[("无损分轨", "*.wav *.flac")])
        voice = self.field(win, "人声", picker=audio)
        music = self.field(win, "伴奏", picker=audio)
        ref = self.field(win, "原混音（选填）", picker=audio)
        lines = self.field(win, "歌词（选填）", picker=lambda: self.lyrics_picker(win))
        self.label(win, "默认添加结城希亚、九条都。可以在工程里增删角色。", fg=SOFT, size=9).pack(anchor="w")

        def submit():
            if not parent.get().strip() or not Path(parent.get()).is_dir():
                raise ValueError("请选择一个已有的保存位置")
            if not voice.get() or not music.get():
                raise ValueError("选一份独立人声和一份伴奏，单份混音无法直接换声。")
            folder = new_directory(Path(parent.get()))
            args = (folder, title.get().strip(), Path(voice.get()), Path(music.get()))
            opts = dict(lyrics=Path(lines.get()) if lines.get() else None, reference=Path(ref.get()) if ref.get() else None)
            self.job("open", lambda: self.prepare(folder, self.project.create(*args, **opts), False))
        self.confirm(win, submit, "创建工程")

    def open_dialog(self):
        if self.may_leave():
            path = self.dialog.askdirectory(parent=self.root, title="选择含 project.json 的工程文件夹")
            if path:
                self.open(Path(path))

    def open(self, folder):
        folder = Path(folder)
        if folder.is_file():
            folder = folder.parent
        try:
            recover = (folder / "autosave.json").is_file() and self.messages.askyesno(
                "发现自动保存", "恢复上次未手动保存的分工吗？选“否”打开正式保存版。", parent=self.root)
            try:
                doc = self.project.load(folder, recover=recover)
            except (OSError, ValueError) as error:
                if not self.messages.askyesno("工程读取失败", f"{error}\n尝试打开{'正式保存版' if recover else '恢复副本'}吗？",
                                             parent=self.root):
                    return
                recover = not recover
                doc = self.project.load(folder, recover=recover)
            relinks = []
            names = {"voice": "独立人声", "backing": "伴奏", "reference": "原混音"}
            for kind in self.project.missing(folder, doc):
                source = self.dialog.askopenfilename(parent=self.root, title=f"{names[kind]}缺失或内容改变，请定位原件",
                                                     filetypes=[("分轨", "*.wav *.flac")])
                if not source:
                    self.notice("缺失分轨未恢复。保留工程和现有文件，重新打开即可再次定位。")
                    return
                relinks.append((kind, Path(source)))
            def read():
                for kind, path in relinks:
                    self.project.relocate(folder, doc, kind, path)
                return self.prepare(folder, doc, recover)
            self.job("open", read)
        except Exception as error:
            self.alert(error)

    def prepare(self, folder, doc, recover):
        self.project.verify(folder, doc)
        voice = media_path(folder, doc, "voice")
        source = {}
        for key in ("voice", "backing", "reference"):
            if doc["media"][key]:
                path = media_path(folder, doc, key)
                source[key] = pcm(path, Path(self.temp.name) / (uuid.uuid4().hex[:12] + ".wav"))
        return folder, doc, recover, peaks(voice), source, last_export(folder, doc["id"])

    def opened(self, value):
        previous = getattr(self, "original", {})
        self.project_dir, doc, self.dirty, self.wave, self.original, self.result = value
        self.balance.last = None
        self.editor = self.project.Editor(doc)
        self.position = 0
        self.canvas.yview_moveto(0)
        self.selected = [doc["segments"][0]["id"]]
        self.track_focus = doc["tracks"][0]["id"]
        self.states = {}
        self.loop.set(False)
        self.dry.set(False)
        self.clear_preview()
        self.warning.pack_forget()
        if audition_range(doc):
            hint = doc["alignment"]["local_hint"]
            name = "人声" if hint["track"] == "voice" else "伴奏"
            at = clock(hint["start"], doc["rate"])
            self.problem.configure(text=f"{at} 附近的{name}可能错位。对照听前后各一秒，音轨位置不变。")
            if "reference" in self.original:
                self.compare.pack(side="right")
            else:
                self.compare.pack_forget()
            self.warning.pack(fill="x", before=self.timeline, padx=self.px(10), pady=(0, self.px(6)))
        for path in previous.values():
            if path.parent.resolve() == Path(self.temp.name).resolve():
                try:
                    path.unlink(missing_ok=True)
                except OSError:
                    pass
        self.refresh()
        # The warning strip may have just changed the timeline geometry.
        self.root.update_idletasks()
        self.fit()
        self.notice("工程已载入。点击歌词，勾选角色，再点「应用分工」。 " + str(doc["alignment"].get("reason", "")))
        if any(s["tracks"] for s in doc["segments"]):
            self.listen(opening=True)

    def save(self):
        try:
            self.project.save(self.project_dir, self.doc)
            self.dirty = False
            self.header()
            self.notice("工程已保存。 " + str(self.project_dir))
            return True
        except Exception as error:
            self.alert(error)
            return False

    def update(self, fn):
        if not self.editor or self.busy:
            return False
        try:
            if not fn():
                return False
            self.clear_preview()
            self.dirty = True
            self.states.clear()
            self.refresh()
            self.project.save(self.project_dir, self.doc, autosave=True)
            self.notice("已自动保存。生成或重听时会复用未改变的人声。")
            return True
        except Exception as error:
            self.alert(error)
            return False

    def change(self, fn):
        return self.update(lambda: self.editor.change(fn))

    def undo(self):
        self.update(self.editor.undo)

    def redo(self):
        self.update(self.editor.redo)

    def split(self):
        hit = touching(self.doc["segments"], self.position, self.position)
        if not hit:
            self.notice("请先把播放头移入需要拆分的句子。")
            return
        self.update(lambda: self.editor.split(hit[0], self.position))

    def merge(self):
        self.update(lambda: self.editor.merge(self.selected))

    def import_lyrics(self):
        path = self.lyrics_picker(self.root)
        if path and self.messages.askyesno("重新分句", "将按新歌词替换分句并清空分工。可以撤销，继续吗？", parent=self.root):
            self.update(lambda: self.editor.lyrics(Path(path)))

    def edit_line(self):
        if self.busy or not self.editor or len(self.selected) != 1:
            self.notice("请先选择一句。")
            return
        original = next(s for s in self.doc["segments"] if s["id"] == self.selected[0])
        win = self.popup("改词与时间")
        rate = self.doc["rate"]
        lyric = self.field(win, "歌词", original["text"])
        start = self.field(win, "起点（秒）", str(original["start"] / rate))
        end = self.field(win, "终点（秒）", str(original["end"] / rate))
        self.label(win, "时间不得与相邻片段重叠。拖动分界线可联动相邻句。", fg=SOFT, size=9).pack(anchor="w")

        def apply():
            changes = dict(text=lyric.get(), start=round(float(start.get()) * rate), end=round(float(end.get()) * rate))
            def edit(doc):
                next(s for s in doc["segments"] if s["id"] == original["id"]).update(changes)
            check = copy.deepcopy(self.doc)
            edit(check)
            self.project.validate(check)
            self.change(edit)
        self.confirm(win, apply, "应用")

    def add_track(self):
        remaining = [k for k in ROLES if k != "neutral" and k not in {t["role"] for t in self.doc["tracks"]}]
        if not remaining:
            self.notice("已添加全部七位角色。")
            return
        win = self.popup("添加角色轨")
        role = self.ttk.Combobox(win, state="readonly", width=28,
                                 values=[f"{ROLES[k]}  ·  {k.upper()}" for k in remaining])
        role.pack()
        role.current(0)

        def apply():
            def add():
                self.track_focus = self.editor.add_track(remaining[role.current()])
                return True
            self.update(add)
        self.confirm(win, apply, "添加")

    def track_dialog(self):
        return Mixer(self)

    def assign(self, clear=False):
        if not self.selected:
            self.notice("先选一句或按住 Shift 连选多句。")
            return
        try:
            chosen = [key for key, (flag, _) in self.options.items() if flag.get() and not clear]
            intervals = {key: int(self.options[key][1].get()) for key in chosen}
        except ValueError:
            self.alert("和声请填写 −12 到 12 的整数。0 保留该轨原有移调。")
            return
        self.change(lambda doc: set_voices(doc, self.selected, chosen, intervals))

    def header(self):
        doc = self.doc
        self.title.set(("•  " if self.dirty else "") + doc["title"])
        status = {"aligned": "检查通过", "uncertain": "起点待核对", "inconsistent": "局部错位",
                  "shifted": "分轨有偏移"}[doc["alignment"]["status"]]
        channels = doc["media"]["voice"].get("channels", 1)
        self.hint.set(f"{doc['rate']} Hz  ·  人声 {channels} 声道  ·  {clock(doc['frames'], doc['rate'])}  ·  {status}")

    def refresh(self):
        self.header()
        names = track_names(self.doc)
        self.table.delete(*self.table.get_children())
        for row in self.doc["segments"]:
            self.table.insert("", "end", iid=row["id"], values=(
                clock(row["start"], self.doc["rate"]), row["text"] or "未填歌词", selection_label(row, names)))
        self.options.clear()
        for node in self.track_body.winfo_children():
            node.destroy()
        for i, t in enumerate(self.doc["tracks"]):
            tid = t["id"]
            flag = self.tk.BooleanVar()
            value = self.tk.StringVar(value="0")
            self.options[tid] = (flag, value)
            label = self.tk.Checkbutton(self.track_body, text=names[tid], bg=WHITE, fg=PALETTE[i],
                                        anchor="w", variable=flag, font=("Microsoft YaHei UI", 9, "bold"))
            label.grid(row=i, column=0, sticky="w", pady=self.px(3))
            self.ttk.Spinbox(self.track_body, textvariable=value, from_=-12, to=12, width=4).grid(
                row=i, column=1, padx=self.px(4))
            self.label(self.track_body, "半音", SOFT, 9).grid(row=i, column=2)
        chosen = [k for k in self.selected if self.table.exists(k)]
        self.select(chosen or [self.doc["segments"][0]["id"]])
        self.track_list.yview_moveto(0)
        self.enabled()

    def select(self, ids):
        self.selected = list(ids)
        if set(self.table.selection()) != set(ids):
            self.table.selection_set(ids)
        if ids:
            self.table.see(ids[0])
        chosen = [s for s in self.doc["segments"] if s["id"] in ids]
        if chosen:
            for key, (flag, val) in self.options.items():
                flag.set(all(key in s["tracks"] for s in chosen))
                values = {s["harmony"].get(key, 0) for s in chosen}
                val.set(str(values.pop()) if len(values) == 1 else "0")
        self.summary.configure(text=f"已选 {len(chosen)} 句  ·  0 保留本轨移调，± 为附加半音")
        self.draw()

    def select_rows(self, event=None):
        if self.busy or not self.editor:
            return
        keys = list(self.table.selection())
        if keys and set(keys) != set(self.selected):
            self.select(keys)
            self.seek(next(s["start"] for s in self.doc["segments"] if s["id"] == keys[0]))

    def fit(self):
        self.pixels = max(.01, (self.canvas.winfo_width() - self.px(4)) * self.doc["rate"] / self.play_frames)
        self.canvas.xview_moveto(0)
        self.draw()

    def zoom(self, factor):
        width = self.canvas.winfo_width()
        minimum = max(.01, (width - self.px(4)) * self.doc["rate"] / self.play_frames)
        self.pixels = max(minimum, min(self.px(1800), self.pixels * factor))
        self.draw()
        self.follow(center=True)

    def xscroll(self, *args):
        self.canvas.xview(*args)
        self.draw()

    def yscroll(self, *args):
        self.canvas.yview(*args)
        self.legend.yview_moveto(self.canvas.yview()[0])

    def wheel(self, event):
        if self.editor and not self.busy:
            direction = -1 if event.delta > 0 else 1
            if event.state & 4:
                self.zoom(1.3 if direction < 0 else .77)
            elif event.state & 1 or self.canvas.yview() == (0.0, 1.0):
                self.xscroll("scroll", direction, "units")
            else:
                self.yscroll("scroll", direction, "units")
        return "break"

    def xpos(self, pos):
        return pos * self.pixels / self.doc["rate"]

    def draw(self):
        if not self.editor or not self.ready:
            return
        c, l, px = self.canvas, self.legend, self.px
        doc, rate = self.doc, self.doc["rate"]
        c.delete("all")
        l.delete("all")
        rows = doc["tracks"]
        self.lanes, self.row = px(142), px(48)
        height = max(c.winfo_height(), self.lanes + (len(rows) + 1) * self.row)
        width = max(c.winfo_width(), self.xpos(self.play_frames) + px(4))
        c.configure(scrollregion=(0, 0, width, height), yscrollincrement=px(20))
        l.configure(scrollregion=(0, 0, l.winfo_width(), height), yscrollincrement=px(20))
        l.yview_moveto(c.yview()[0])
        left, right = c.canvasx(0), c.canvasx(c.winfo_width())
        font = ("Microsoft YaHei UI", 9)
        def text(widget, x, y, title, color=INK, size=9):
            widget.create_text(x, y, text=title, anchor="w", font=(font[0], size), fill=color)
        for y, label in ((16, "时间  /  秒"), (58, "原人声波形"), (120, "分句  /  拖边界")):
            text(l, px(10), px(y), label, SOFT)
        c.create_rectangle(left, 0, right, px(31), fill="#edf3f9", outline="")
        for i, track in enumerate(rows + [dict(id="backing", name="伴奏")]):
            y = self.lanes + self.row * i
            color = PALETTE[i] if i < len(rows) else SOFT
            ident = f"{i+1:02}" if i < len(rows) else "B"
            text(l, px(8), y + px(14), f"{ident}  {track['name'][:9]}", color, 9)
            current = track if i < len(rows) else doc["backing"]
            title = state_text(current, self.states.get(track["id"], ""))
            if i == len(rows) and doc["duck_db"] and not current["locked"] and not self.dry.get():
                title = f"避让上限 {doc['duck_db']:g} dB" if not current["mute"] else title
            text(l, px(10), y + px(32), title[:15], SOFT, 8)
            c.create_rectangle(left, y+1, right, y+self.row-1, fill="#f5f8fc", outline="")
            if i == len(rows):
                start = self.xpos(doc["backing"]["offset"])
                c.create_rectangle(start, y+px(6), self.xpos(doc["frames"])+start, y+self.row-px(6),
                                   fill="#dce5ee", outline="")
                text(c, max(start, left)+px(6), y+self.row/2, "B   伴奏", SOFT)
        step = next((s for s in (.05, .1, .2, .5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 3600)
                     if self.pixels * s >= px(65)), 7200)
        for n in range(int(left / (step*self.pixels)), int(right / (step*self.pixels))+1):
            x = n * step * self.pixels
            c.create_line(x, 0, x, height, fill=RULE)
            text(c, x+px(5), px(16), f"{n*step:g}", SOFT)
        values, stride = self.wave
        c.create_line(left, px(65), right, px(65), fill=RULE)
        for x in range(int(left), int(right), max(2, px(2))):
            a = max(0, int(x*rate/self.pixels/stride))
            b = int((x + px(2))*rate/self.pixels/stride)
            if a >= len(values):
                break
            amp = min(px(30), float(values[a:max(a+1, b)].max()) * px(32))
            c.create_line(x, px(65)-amp, x, px(65)+amp, fill="#5078bf", width=px(1))
        for index, s in enumerate(doc["segments"]):
            x, end = self.xpos(s["start"]), self.xpos(s["end"])
            selected = s["id"] in self.selected
            if x <= right and end >= left:
                c.create_rectangle(x, px(99), end, self.lanes-1, fill="#d5e6ff" if selected else "#edf3f9",
                                   outline=ACCENT if selected else RULE, width=px(1))
                if end - max(x, left) > px(23):
                    count = max(1, int((end-max(x, left)-px(9)) / px(14)))
                    title = s["text"] or f"第 {index+1} 句"
                    text(c, max(x, left)+px(5), px(120), title[:count], ACCENT if selected else INK)
                c.create_line(x, px(98), x, self.lanes, fill=ACCENT, width=px(2))
            for i, track in enumerate(rows):
                tid = track["id"]
                if tid not in s["tracks"]:
                    continue
                offset = self.xpos(track["offset"])
                start, stop = x+offset, end+offset
                if start > right or stop < left:
                    continue
                y = self.lanes + self.row*i
                c.create_rectangle(start, y+px(5), stop, y+self.row-px(5), fill=PALETTE[i],
                                   outline=INK if selected else WHITE, width=px(1))
                if stop-max(start, left) > px(35):
                    interval = s["harmony"].get(tid, 0)
                    label = f"{i+1:02}" + (f"  和声 {interval:+}" if interval else f"  {track['name']}")
                    count = max(2, int((stop-max(start,left)-px(10))/px(14)))
                    text(c, max(start,left)+px(6), y+self.row/2, label[:count], WHITE)
        self.playhead()

    def playhead(self):
        self.canvas.delete("head")
        x = self.xpos(self.position)
        self.canvas.create_line(x, 0, x, self.px(1000), fill="#e4523c", width=self.px(1.5), tags="head")
        self.canvas.create_polygon(x-self.px(5), 0, x+self.px(5), 0, x, self.px(8), fill="#e4523c", tags="head")
        self.readout.set(clock(self.position, self.doc["rate"]))

    def follow(self, center=False):
        x, left = self.xpos(self.position), self.canvas.canvasx(0)
        width = self.canvas.winfo_width()
        if center or x < left or x > left+width:
            total = max(width, self.xpos(self.play_frames) + self.px(4))
            self.xscroll("moveto", max(0., (x - width*(.5 if center else .12))/total))
        else:
            self.playhead()

    def point(self, event, snap=False):
        return coordinate(self.canvas.canvasx(event.x), self.pixels, self.doc["rate"],
                          self.play_frames if not snap else self.doc["frames"], snap and self.snap.get())

    def press(self, event):
        if not self.editor or self.busy:
            return
        y = self.canvas.canvasy(event.y)
        if self.px(98) <= y < self.lanes:
            x = self.canvas.canvasx(event.x)
            for seg in self.doc["segments"]:
                for edge in ("start", "end"):
                    if abs(self.xpos(seg[edge])-x) <= self.px(5):
                        self.drag = (seg["id"], edge, event.x)
                        return
        if y <= self.px(31):
            self.seek(self.point(event))
            return
        self.drag = (None, self.point(event), event.x)

    def motion(self, event):
        if self.drag is None or self.busy:
            return
        key, begin, _ = self.drag
        self.canvas.delete("drag")
        x = self.xpos(self.point(event, snap=bool(key)))
        if key:
            self.canvas.create_line(x, 0, x, self.px(1000), fill=ACCENT, width=self.px(2), tags="drag")
        else:
            self.canvas.create_rectangle(self.xpos(begin), 0, x, self.px(1000),
                                         fill="#83ade9", stipple="gray25", outline=ACCENT, tags="drag")

    def release(self, event):
        if self.drag is None:
            return
        key, begin, initial = self.drag
        self.drag = None
        self.canvas.delete("drag")
        if self.busy:
            return
        if key and abs(event.x-initial) > self.px(2):
            at = self.point(event, snap=True)
            self.update(lambda: self.editor.boundary(key, begin, at))
            return
        at = self.point(event)
        if key:
            self.select([key])
        else:
            ids = touching(self.doc["segments"], begin, at)
            if ids:
                self.select(ids)
        self.seek(at if key else min(at, begin))

    def legend_click(self, event):
        if self.busy or not self.editor:
            return
        index = int((self.legend.canvasy(event.y)-self.lanes)//self.row)
        tracks = self.doc["tracks"]
        if 0 <= index <= len(tracks):
            self.track_focus = tracks[index]["id"] if index < len(tracks) else "backing"
            self.track_dialog()

    def clear_preview(self):
        self.player.close()
        self.sources = self.original.copy()
        self.channel.configure(values=["原人声", "原伴奏", "原混音"][:len(self.sources)])
        self.channel.current(0)
        self.stems = {}
        self.discard(self.preview)
        self.preview = None
        self.play_frames = self.doc["frames"]
        self.position = min(self.position, self.play_frames)

    def seek(self, at):
        self.position = min(self.play_frames, max(0, at))
        if self.player.playing:
            self.play(force=True)
        self.follow()

    def switch(self, event=None):
        if not self.sources:
            return
        self.play_frames = sf.info(self.current_path()).frames
        self.seek(self.position)
        self.draw()

    def current_path(self):
        return list(self.sources.values())[self.channel.current()]

    def audition(self, reference=False):
        if not self.editor or self.busy:
            return
        bounds = audition_range(self.doc)
        if not bounds:
            return
        track = self.doc["alignment"]["local_hint"]["track"]
        # The backing key changes after rendering. Always compare the original PCM file.
        path = self.original.get("reference" if reference else track)
        if path is None or path not in self.sources.values():
            self.notice("这份工程缺少对应的原始分轨。")
            return
        try:
            self.player.close()
            self.loop.set(False)
            self.channel.current(list(self.sources.values()).index(path))
            self.position, end = bounds
            self.switch()
            self.player.play(self.current_path(), self.position, min(end, self.play_frames))
            self.follow(center=True)
            self.notice(str(self.doc["alignment"].get("reason", "")) + " 本次试听已关闭选区循环。")
        except Exception as error:
            self.alert(error)
        self.enabled()

    def adjust_loop(self):
        if self.player.playing:
            self.play(force=True)

    def play(self, force=False):
        if not self.sources or self.busy:
            return
        try:
            if self.player.playing and not force:
                self.position = self.player.pause()
            else:
                self.position, end = region(self.doc["segments"], self.selected, self.position,
                                            self.play_frames, self.loop.get())
                self.player.play(self.current_path(), self.position, end)
            self.follow()
            self.enabled()
        except Exception as error:
            self.alert(error)

    def job(self, kind, callback, *, success=None, message=""):
        if self.busy:
            return
        self.player.close()
        self.cancel.clear()
        self.job_kind, self.busy = kind, True
        self.job_success = success
        self.enabled()
        self.notice(message or {"open": "正在核对工程和分轨…", "analysis": "正在分析，尚未改动工程…",
                     "generate": "正在生成，已完成的分轨会保留…",
                     "listen": "正在复用已有分轨…", "export": "正在导出分轨与混音，请等写入完成…"}[kind])

        def worker():
            try:
                value = callback()
                if kind == "analysis" and self.cancel.is_set():
                    raise InterruptedError("已取消分析")
                self.events.put(("done", value))
            except Exception as error:
                self.events.put(("error", error))
        threading.Thread(target=worker, daemon=False).start()

    def progress(self, track_id, status, message):
        self.events.put(("progress", (track_id, status, message)))

    def stop_job(self):
        self.cancel.set()
        self.notice("正在停止分析，保留当前设置。" if self.job_kind == "analysis" else
                    "正在停止。已完成的分轨可以在下次生成时复用。")

    def listen(self, opening=False, generate=False):
        doc, folder = copy.deepcopy(self.doc), self.project_dir
        dry = self.dry.get()
        self.opening = opening
        self.states = {t["id"]: "排队" for t in doc["tracks"]}
        self.draw()
        self.job("generate" if generate else "listen",
                 lambda: build_preview(folder, doc, self.render, self.mix, Path(self.temp.name),
                                       self.progress, self.cancel, generate=generate, dry=dry))

    def toggle_dry(self):
        if self.stems:
            self.clear_preview()
            self.listen()
        else:
            self.notice("生成试听和导出时跳过轨道效果。" if self.dry.get() else "生成试听和导出时使用轨道设置。")

    def generate(self):
        if not any(s["tracks"] for s in self.doc["segments"]):
            self.notice("选中一句并勾选角色，再点「应用分工」。当前只有伴奏。")
            return
        self.listen(generate=True)

    def export_dialog(self):
        if not self.stems:
            self.notice("请先生成本次分工。已经生成过的角色会优先复用。")
            return
        alignment = self.doc["alignment"]["status"]
        if self.project.timing_warning(self.doc) and not self.messages.askyesno(
            "请核对分轨时间", "分轨时间有疑问。建议先试听交接处。仍要按现在的设置导出吗？",
            parent=self.root, default="no"
        ):
            return
        win = self.popup("导出混音和独立分轨")
        if alignment == "uncertain":
            self.label(win, "分轨对齐还未确认，建议先试听交接处。", ERROR, 9).pack(anchor="w")
        names = dict(track_names(self.doc), backing="B  伴奏")
        active = self.mix.participants(self.doc)
        self.label(win, "混音包含  " + "、".join(names[k] for k in active), bold=True, justify="left",
                   wraplength=self.px(455)).pack(anchor="w")
        self.label(win, "每轨从零点开始，未参与混音的轨道也会保留。", SOFT, 9).pack(anchor="w")
        mode = "干声模式，跳过轨道效果，另附未调整的原分轨" if self.dry.get() else "沿用试听时的效果设置"
        self.label(win, mode, SOFT, 9).pack(anchor="w")
        default = self.project_dir / "exports"
        if self.linked:
            self.label(win, "导出到工程内的 exports，返回歌库后再选择关联的成品。", SOFT, 9).pack(anchor="w")
            self.label(win, str(default), wraplength=self.px(440), justify="left").pack(anchor="w")
            parent = self.tk.StringVar(value=str(default))
        else:
            parent = self.field(win, "导出位置", str(default), picker=lambda: self.dialog.askdirectory(parent=win))
        self.label(win, "每次新建文件夹，保留之前的导出。", SOFT, 9).pack(anchor="w")
        def submit():
            chosen = Path(parent.get().strip())
            if chosen == default:
                if default.is_symlink() or not default.resolve().is_relative_to(self.project_dir.resolve()):
                    raise ValueError("导出目录指向工程外，请另选保存位置")
                default.mkdir(exist_ok=True)
            if not parent.get().strip() or not chosen.is_dir():
                raise ValueError("请选择已有的导出位置")
            output, dry, doc = new_directory(chosen), self.dry.get(), copy.deepcopy(self.doc)

            def run():
                report = build_preview(self.project_dir, doc, self.render, self.mix, None,
                                       self.progress, self.cancel, output=output, dry=dry)
                return output, report
            self.job("export", run)
        self.confirm(win, submit, "导出副本")

    def open_result(self):
        try:
            os.startfile(self.result)
        except OSError as error:
            self.alert(error)

    def complete(self, kind, value):
        self.busy = False
        self.enabled()
        if self.closing:
            self.finish_close()
            return
        if kind == "error":
            if self.job_kind in ("listen", "generate"):
                for key, status in self.states.items():
                    if status in ("排队", "处理中"):
                        self.states[key] = "已停止" if self.cancel.is_set() else "待生成"
                self.draw()
            if self.cancel.is_set():
                self.notice("已取消分析，当前设置未改变。" if self.job_kind == "analysis" else
                            "已停止。已完成的人声会保留，可以重新生成或导出。")
            elif self.job_kind == "listen" and self.opening:
                self.notice("工程已打开。点「生成 / 重试」更新预览。 " + str(value))
            else:
                self.alert(value)
        elif self.job_kind == "analysis":
            if self.cancel.is_set():
                self.notice("已取消分析，当前设置未改变。")
            else:
                self.notice("分析完成。请先确认需要采用的建议。")
                self.job_success(value)
        elif self.job_kind == "open":
            self.opened(value)
        elif self.job_kind == "export":
            self.result, report = value
            self.enabled()
            warnings = "  ".join(report.get("warnings", []))
            self.notice(f"已导出到 {self.result}")
            if warnings:
                self.messages.showwarning("导出完成，请留意", "\n".join(report["warnings"]), parent=self.root)
        else:
            self.use_preview(value)

    def use_preview(self, value):
        old = self.preview
        self.preview, self.stems, paths, report = value
        self.sources = {**paths, "voice": self.original["voice"], "music": self.original["backing"]}
        if "reference" in self.original:
            self.sources["reference"] = self.original["reference"]
        labels = dict(track_names(self.doc), backing="伴奏", mix="完整混音", voice="原人声",
                      music="原伴奏", reference="原混音")
        self.channel.configure(values=[labels[key] for key in self.sources])
        self.channel.current(0)
        self.states = {t["id"]: "已完成" for t in self.doc["tracks"]}
        self.switch()
        self.enabled()
        self.notice("已就绪。切换完整混音或单独音轨，勾选循环可反复听选中的句子。 " +
                    "  ".join(report.get("warnings", [])))
        if old is not None and old != self.preview:
            self.discard(old)

    def discard(self, folder):
        # 只释放当前进程在私有临时目录中创建的旧试听文件。
        if folder and folder.resolve().parent == Path(self.temp.name).resolve():
            import shutil
            shutil.rmtree(folder, ignore_errors=True)

    def tick(self):
        try:
            while not self.events.empty():
                kind, value = self.events.get_nowait()
                if kind == "progress":
                    key, status, message = value
                    self.states[key] = status
                    if not self.cancel.is_set():
                        self.notice(f"{track_names(self.doc).get(key, '')}  {status}  {message}")
                    self.draw()
                else:
                    self.complete(kind, value)
                    if self.closing:
                        return
            if self.player.playing:
                self.position = self.player.position()
                if not self.player.playing:
                    if self.loop.get():
                        self.play(force=True)
                    else:
                        self.enabled()
                self.follow()
        except Exception as error:
            self.player.playing = False
            self.alert(error)
        self.root.after(35, self.tick)

    def close(self):
        if self.busy:
            if not self.closing and self.messages.askyesno(
                "任务仍在进行", "停止可取消的任务，等文件安全写完后退出吗？", parent=self.root
            ):
                self.closing = True
                self.stop_job()
            return
        self.finish_close()

    def host_exit(self):
        """Keep the last explicit save intact when the DSH session ends."""
        self.host_lost = True
        self.player.close()
        if self.busy:
            self.closing = True
            self.stop_job()
        else:
            self.finish_close()

    def finish_close(self):
        if self.host_lost and self.dirty:
            try:
                self.project.save(self.project_dir, self.doc, autosave=True)
            except Exception as error:
                self.closing = self.host_lost = False
                self.alert(f"宿主已退出，自动保存失败。请保留此窗口，恢复磁盘空间后点「保存」。{error}")
                return
        if self.host_lost or self.may_leave():
            self.closing = True
            self.player.close()
            self.temp.cleanup()
            self.root.destroy()
        else:
            self.closing = False


def main(argv=None):
    import tkinter as tk
    if __package__:
        from . import ensemble_project, ensemble_render, ensemble_mix
    else:
        import ensemble_project, ensemble_render, ensemble_mix
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path, nargs="?")
    args = parser.parse_args(argv)
    if os.name == "nt":
        import ctypes
        ctypes.windll.user32.SetProcessDPIAware()
    root = tk.Tk()
    app = Studio(root, ensemble_project, ensemble_render, ensemble_mix)
    if args.folder:
        root.after(60, lambda: app.open(args.folder))
    root.mainloop()


if __name__ == "__main__":
    main()
