"""SingingLab 独立调音台。仅在用户选择的目录导出副本。"""

import copy
from datetime import datetime
import math
import os
from pathlib import Path
import queue
import subprocess
import tempfile
import threading
import uuid
import wave

# 键、用途、最小值、最大值、步长、显示单位。湿声以百分比输入。
SECTIONS = {
    "breath": ("呼吸", "减轻换气声，先从 2–3 dB 试起。", (
        ("reduction_db", "减轻", 0, 9, .5, "dB"),
    )),
    "eq": ("均衡", "低频管厚度，中频管字头，高频管明亮度。", (
        ("low_db", "低频", -12, 12, .5, "dB"),
        ("mid_db", "中频", -12, 12, .5, "dB"),
        ("mid_hz", "中频中心", 300, 5000, 50, "Hz"),
        ("high_db", "高频", -12, 12, .5, "dB"),
    )),
    "compressor": ("动态压缩", "把特别响的字压轻。补偿会抬高整段音量。", (
        ("threshold_db", "阈值", -60, 0, 1, "dB"),
        ("ratio", "压缩比", 1, 20, .1, "∶1"),
        ("attack_ms", "启动", 1, 200, 1, "ms"),
        ("release_ms", "恢复", 10, 2000, 10, "ms"),
        ("makeup_db", "补偿", -12, 12, .5, "dB"),
    )),
    "reverb": ("混响", "增加空间感。怕盖住字头时先降低湿声比例。", (
        ("wet", "湿声比例", 0, 50, 1, "%"),
        ("decay_s", "衰减时间", .2, 4, .1, "秒"),
        ("predelay_ms", "预延时", 0, 120, 1, "ms"),
    )),
}
BG, INK, MUTED, ACCENT = "#f0f2f7", "#1f2a44", "#53617b", "#3159b9"


def number(raw, name, low, high):
    try:
        value = float(raw)
    except (TypeError, ValueError):
        value = math.nan
    if not low <= value <= high:
        raise ValueError(f"{name} 需要填写 {low} 到 {high} 之间的数字")
    return value


def configuration(role, values, switches, bypass=False):
    result = {"version": 1, "role": role}
    for name, (title, _, fields) in SECTIONS.items():
        settings = {"enabled": bool(switches[name]) and not bypass}
        for key, label, lo, hi, _, _ in fields:
            value = number(values[key], f"{title}的{label}", lo, hi)
            settings[key] = value / 100 if key == "wet" else value
        result[name] = settings
    return result


def new_destination(parent):
    if not parent.strip() or not Path(parent).is_dir():
        raise ValueError("请先选择一个已有的导出位置")
    return Path(parent) / ("SingingLab-" + datetime.now().strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:8])


def input_file(name, label):
    path = Path(name)
    if path.suffix.lower() != ".wav" or not path.is_file():
        raise ValueError(f"请选择有效的{label} WAV 文件")
    return path


def render(engine, paths, mixed, settings, scan=None, index=None):
    """在工作线程使用本次点击时的快照。引擎负责校验采样、对齐和安全写入。"""
    voice = input_file(paths["voice"], "人声")
    reference, backing = None, None
    if mixed:
        reference = input_file(paths["reference"], "原混音")
        backing = input_file(paths["backing"], "伴奏")
        if len({p.resolve() for p in (voice, reference, backing)}) != 3:
            raise ValueError("请分别选择人声、原混音和伴奏，不能重复使用同一个文件")
    target = new_destination(paths["parent"])
    options = {} if scan is None and index is None else {"breath_scan": scan, "breath_index": index}
    report = engine.export(voice, target, copy.deepcopy(settings), reference=reference, backing=backing, **options)
    expected = "mix.wav" if mixed else "voice.wav"
    if report["output"] != expected or not (target / expected).is_file():
        raise ValueError("未找到预期的导出文件，请检查结果目录")
    return reference or voice, target / expected, report


def describe(report):
    text = "已原样导出" if report["bypass"] else "已导出"
    breath = report.get("breath")
    if breath:
        text += f"  ·  呼吸候选 {len(breath['candidates'])} 处，处理 {len(breath['applied'])} 处"
        if breath["applied"]:
            first = breath["applied"][0]
            text += f"  ·  首处 {first['start']/100:.2f}–{first['stop']/100:.2f} 秒"
    return text


def preview(path, start, stop, seconds=15):
    """只解码请求的片段。退出或切换时停止当前片段，不操作系统音量。"""
    import winsound

    with tempfile.TemporaryDirectory(prefix="singinglab-listen-") as folder:
        wav = Path(folder) / "clip.wav"
        cmd = ["ffmpeg", "-nostdin", "-loglevel", "error", "-ss", str(start), "-i", str(path),
               "-t", str(seconds), "-vn", "-ar", "44100", "-ac", "2", "-c:a", "pcm_s16le", str(wav)]
        with subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)) as proc:
            while proc.poll() is None:
                if stop.wait(.05):
                    proc.kill()
                    return
            if proc.returncode:
                raise ValueError("试听解码失败，请核对文件及 FFmpeg")
        if stop.is_set():
            return
        with wave.open(str(wav), "rb") as audio:
            duration = audio.getnframes() / audio.getframerate()
        if not duration:
            raise ValueError("起点超过音频长度，请把起点调小")
        if not stop.is_set():
            winsound.PlaySound(str(wav), winsound.SND_FILENAME | winsound.SND_ASYNC | winsound.SND_NODEFAULT)
            try:
                stop.wait(duration + .15)
            finally:
                winsound.PlaySound(None, 0)


class Panel:
    def __init__(self, root, engine):
        # 让命令行功能与无界面的单测无需加载 Tk。
        import tkinter as tk
        from tkinter import filedialog, messagebox, ttk

        self.root, self.engine, self.tk = root, engine, tk
        self.dialog, self.messages = filedialog, messagebox
        self.events = queue.Queue()
        self.audio_lock = threading.Lock()
        self.cancel = None
        self.busy = self.closing = False
        self.previous = None
        self.controls = []
        self.paths = {k: tk.StringVar() for k in ("voice", "reference", "backing", "parent")}
        self.roles = list(engine.ROLES)
        self.fields = {}
        self.switches = {k: tk.BooleanVar() for k in SECTIONS}
        self.bypass, self.mixed = tk.BooleanVar(), tk.BooleanVar()
        self.offset = tk.StringVar(value="0")
        self.status = tk.StringVar(value="先选人声与导出位置，再勾选想试的效果。所有改动都另存为副本。")
        root.title("SingingLab · 独立调音台")
        self.scale = max(1., root.winfo_fpixels("1i") / 96)
        px = self.px
        sw, sh = root.winfo_screenwidth(), root.winfo_screenheight()
        width, height = min(px(980), sw - px(32)), min(px(870), sh - px(86))
        root.geometry(f"{width}x{height}")
        root.minsize(min(width, px(530)), min(height, px(420)))
        root.configure(bg=BG)
        root.option_add("*Font", "{Microsoft YaHei UI} 10")
        root.protocol("WM_DELETE_WINDOW", self.close)

        header = tk.Frame(root, bg=INK, padx=px(18), pady=px(11))
        header.pack(fill="x")
        self.label(header, "SingingLab", 15, "white", bold=True).pack(side="left")
        self.label(header, "  /  独立调音台", 11, "#d8e1ff").pack(side="left")
        self.label(header, "仅导出副本", 10, "#c4e9df").pack(side="right")

        bottom = tk.Frame(root, bg="white", padx=px(14), pady=px(10))
        bottom.pack(side="bottom", fill="x")
        self.notice = self.label(bottom, "", 10, MUTED, anchor="w", justify="left", textvariable=self.status)
        self.notice.pack(fill="x", pady=(0, px(6)))
        bar = tk.Frame(bottom, bg="white")
        bar.pack(fill="x")
        self.button(bar, "导出副本", self.run, primary=True).pack(side="right")
        self.check(bar, "暂时关闭全部效果", self.bypass, self.summary).pack(side="left")
        self.count = self.label(bar, "", 10, ACCENT, bold=True)
        self.count.pack(side="left", padx=px(8))

        scroll = ttk.Scrollbar(root, orient="vertical")
        scroll.pack(side="right", fill="y")
        self.canvas = tk.Canvas(root, bg=BG, highlightthickness=0, yscrollcommand=scroll.set)
        self.canvas.pack(fill="both", expand=True)
        scroll.configure(command=self.canvas.yview)
        body = tk.Frame(self.canvas, bg=BG)
        frame_id = self.canvas.create_window((0, 0), window=body, anchor="nw")
        self.body = body
        self.columns = None
        body.bind("<Configure>", lambda e: self.canvas.configure(scrollregion=self.canvas.bbox("all")))
        self.canvas.bind("<Configure>", lambda e: self.resize(e.width, frame_id))
        root.bind_all("<MouseWheel>", self.wheel)
        root.bind_all("<FocusIn>", self.reveal, add="+")

        files = self.card(body)
        self.label(files, "1   选择文件", 12, bold=True).grid(row=0, column=0, columnspan=2, sticky="w")
        files.columnconfigure(1, weight=1)
        self.file_row(files, 1, "人声", "voice")
        self.file_row(files, 2, "导出位置", "parent")
        self.check(files, "同时导出混音，先检查三轨时间对齐", self.mixed, self.mix_mode).grid(
            row=3, column=0, columnspan=3, sticky="w", pady=(px(6), 0))
        self.stems = tk.Frame(files, bg="white")
        self.stems.columnconfigure(1, weight=1)
        self.file_row(self.stems, 0, "原混音", "reference")
        self.file_row(self.stems, 1, "伴奏", "backing")

        profiles = self.card(body)
        self.label(profiles, "2   选择角色预设", 12, bold=True).pack(anchor="w")
        row = tk.Frame(profiles, bg="white")
        row.pack(fill="x", pady=px(5))
        self.role = ttk.Combobox(row, values=list(engine.ROLES.values()), state="readonly", width=12)
        self.role.pack(side="left", fill="x", expand=True)
        self.role.bind("<<ComboboxSelected>>", lambda e: self.reset())
        self.role.bind("<MouseWheel>", self.wheel)
        self.button(row, "还原", self.reset).pack(side="left", padx=px(4))
        self.button(row, "导入预设", self.load).pack(side="left")
        self.button(row, "另存预设", self.save).pack(side="left", padx=(px(4), 0))
        self.label(profiles, "切换角色会重置参数，不会换声。预设里的效果需要手动勾选。", 9, MUTED,
                   wraplength=px(435), justify="left").pack(anchor="w")

        self.effects = tk.Frame(body, bg=BG)
        self.effects.pack(fill="x", padx=px(8), pady=px(4))
        self.cards = []
        for name, (title, hint, fields) in SECTIONS.items():
            card = tk.Frame(self.effects, bg="white", padx=px(12), pady=px(9))
            self.cards.append(card)
            card.columnconfigure(1, weight=1)
            self.check(card, title, self.switches[name], self.summary, 12).grid(
                row=0, column=0, sticky="w", columnspan=4)
            self.label(card, hint, 9, MUTED, wraplength=px(360), justify="left").grid(
                row=1, column=0, sticky="w", columnspan=4, pady=(0, px(5)))
            for pos, field in enumerate(fields, 2):
                self.control(card, pos, *field)
            if name == "breath":
                self.breath_controls(card, ttk)

        listen = self.card(body)
        self.label(listen, "3   对比上次导出", 12, bold=True).pack(anchor="w")
        self.history = self.label(listen, "导出后，A 和 B 从同一秒开始，各播放最多 15 秒。", 9, MUTED,
                                  justify="left", anchor="w", wraplength=px(420))
        self.history.pack(anchor="w", fill="x", pady=px(5))
        play = tk.Frame(listen, bg="white")
        play.pack(fill="x")
        self.label(play, "起点").pack(side="left")
        self.entry(play, self.offset, width=6).pack(side="left", padx=px(4))
        self.label(play, "秒").pack(side="left")
        self.original = self.button(play, "A 原声", lambda: self.listen(0))
        self.original.pack(side="left", padx=(px(10), px(4)))
        self.processed = self.button(play, "B 成品", lambda: self.listen(1))
        self.processed.pack(side="left")
        self.button(play, "停止", self.stop).pack(side="left", padx=px(4))
        self.open_result = self.button(listen, "打开结果文件夹", self.open_folder)
        self.open_result.pack(anchor="w", pady=(px(6), 0))
        self.reset()
        self.set_busy(False)
        root.after(80, self.poll)

    def px(self, value):
        return round(value * self.scale)

    def label(self, parent, text, size=10, color=INK, *, bold=False, **options):
        return self.tk.Label(parent, text=text, bg=parent["bg"], fg=color,
                             font=("Microsoft YaHei UI", size, "bold" if bold else "normal"), **options)

    def card(self, parent):
        frame = self.tk.Frame(parent, bg="white", padx=self.px(12), pady=self.px(10))
        frame.pack(fill="x", padx=self.px(12), pady=(self.px(9), 0))
        return frame

    def button(self, parent, text, action, primary=False):
        b = self.tk.Button(parent, text=text, command=action, cursor="hand2", relief="flat", bd=0,
                           bg=ACCENT if primary else "#e8eefb", fg="white" if primary else ACCENT,
                           activebackground="#dce5ff", activeforeground=INK, padx=self.px(10), pady=self.px(5))
        self.controls.append(b)
        return b

    def check(self, parent, text, var, action, size=10):
        c = self.tk.Checkbutton(parent, text=text, variable=var, command=action, anchor="w",
                                bg="white", activebackground="white", fg=INK, selectcolor="white",
                                font=("Microsoft YaHei UI", size, "bold" if size > 10 else "normal"))
        self.controls.append(c)
        return c

    def entry(self, parent, var, width=12):
        e = self.tk.Entry(parent, textvariable=var, bg="#f7f9fd", fg=INK, bd=0, relief="flat", width=width,
                          highlightcolor=ACCENT, highlightbackground="#dae1ef", highlightthickness=1)
        self.controls.append(e)
        return e

    def file_row(self, parent, row, label, key):
        self.label(parent, label, color=MUTED, width=8, anchor="w").grid(row=row, column=0, sticky="w")
        e = self.entry(parent, self.paths[key])
        e.grid(row=row, column=1, sticky="ew", ipady=self.px(4), padx=self.px(5))
        self.button(parent, "浏览…", lambda: self.browse(key, e)).grid(row=row, column=2, pady=self.px(2))

    def control(self, parent, row, key, label, low, high, step, unit):
        self.label(parent, label, 10, width=8, anchor="w").grid(row=row, column=0, sticky="w")
        value = self.tk.StringVar()
        self.fields[key] = value
        bar = self.tk.Scale(parent, from_=low, to=high, resolution=step, orient="horizontal",
                            length=self.px(90), sliderlength=self.px(17), width=self.px(9), showvalue=False,
                            bg="white", fg=INK, troughcolor="#dfe7f7", activebackground=ACCENT,
                            highlightthickness=0, bd=1, command=lambda raw: value.set(raw))
        bar.grid(row=row, column=1, sticky="ew", padx=self.px(5))
        bar.bind("<MouseWheel>", self.wheel)
        self.controls.append(bar)
        edit = self.entry(parent, value, width=6)
        edit.grid(row=row, column=2, sticky="e", ipady=self.px(2), pady=self.px(2))
        self.label(parent, unit, 9, MUTED, width=4, anchor="w").grid(row=row, column=3, sticky="w")

        def sync(*_):
            try:
                val = number(value.get(), label, low, high)
            except ValueError:
                edit.configure(highlightbackground="#b13d44")
                return
            edit.configure(highlightbackground="#dae1ef")
            # 通过独立 Tk 变量刷新滑块，保留输入框中更精确的值。
            slider.set(val)

        slider = self.tk.DoubleVar()
        bar.configure(variable=slider)
        value.trace_add("write", sync)

    def breath_controls(self, card, ttk):
        px = self.px
        self.scan_result = None
        tools = self.tk.Frame(card, bg="white")
        tools.grid(row=3, column=0, columnspan=4, sticky="ew", pady=(px(6), px(4)))
        self.button(tools, "扫描换气", self.scan_breath).pack(side="left")
        self.button(tools, "音高保护…", self.choose_guide).pack(side="left", padx=px(4))
        self.remove_guide = self.button(tools, "移除保护", self.clear_scan)
        self.remove_guide.pack(side="left")
        row = self.tk.Frame(card, bg="white")
        row.grid(row=4, column=0, columnspan=4, sticky="ew")
        self.scope = ttk.Combobox(row, state="readonly", width=12)
        self.scope.pack(side="left", fill="x", expand=True)
        self.scope.bind("<<ComboboxSelected>>", self.select_breath)
        self.scope.bind("<MouseWheel>", self.wheel)
        self.listen_one = self.button(row, "听这处", self.hear_breath)
        self.listen_one.pack(side="left", padx=px(4))
        self.button(row, "停止", self.stop).pack(side="left")
        self.breath_hint = self.label(card, "", 9, MUTED, wraplength=px(340), justify="left")
        self.breath_hint.grid(row=5, column=0, columnspan=4, sticky="w", pady=(px(5), 0))
        self.paths["voice"].trace_add("write", self.clear_scan)
        self.show_scan(None)

    def breath_index(self):
        pos = self.scope.current()
        return pos - 1 if pos > 0 else None

    def show_scan(self, result):
        self.scan_result = result
        values = ["整段 · 全部候选"]
        if result:
            values += [f"仅第 {i} 处 · {a/100:.2f}–{b/100:.2f} 秒"
                       for i, (a, b) in enumerate(result.candidates, 1)]
        self.scope.configure(values=values)
        self.scope.current(0)
        self.update_scope()

    def select_breath(self, _):
        self.stop()
        self.update_scope()
        index = self.breath_index()
        if index is not None:
            start = max(0., self.scan_result.candidates[index][0] / 100 - 1.5)
            self.offset.set(f"{start:.2f}")

    def update_scope(self):
        scan = self.scan_result
        chosen = self.breath_index() is not None
        self.scope.configure(state="disabled" if self.busy or not scan or not scan.candidates else "readonly")
        self.listen_one.configure(state="normal" if chosen and not self.busy else "disabled")
        self.remove_guide.configure(state="normal" if scan and scan.guide and not self.busy else "disabled")
        if not scan:
            tip = "只调一处？先扫描，再从列表里选。音高保护需同一次演唱的 JSON。"
        else:
            tip = scan.message or f"找到 {len(scan.candidates)} 处。勾选「呼吸」后才会处理。"
            if scan.guide:
                tip += f" 音高保护已开 · {scan.guide.name}"
            if scan.guide or chosen:
                tip += " 选区和保护仅限本首，另存预设时呼吸关闭。"
        self.breath_hint.configure(text=tip)

    def clear_scan(self, *_):
        if self.scan_result is not None:
            self.stop()
            self.switches["breath"].set(False)
            self.show_scan(None)
            self.summary()
            self.status.set("已清除上次扫描和音高保护，呼吸已关闭。")

    def choose_guide(self):
        if not self.paths["voice"].get().strip():
            self.alert("请先选择人声，再选同一次演唱、起点相同的音高 JSON")
            return
        file = self.dialog.askopenfilename(parent=self.root, title="选择同一次演唱、同起点的音高 JSON",
                                           filetypes=[("JSON", "*.json")])
        if file:
            self.scan_breath(Path(file))

    def scan_breath(self, guide=None):
        source = self.paths["voice"].get().strip()
        if guide is None and self.scan_result is not None:
            guide = self.scan_result.guide
        self.clear_scan()
        self.switches["breath"].set(False)
        self.summary()
        self.task("scan", lambda: (source, self.engine.scan_breath(input_file(source, "人声"), guide)))

    def hear_breath(self):
        scan, index = self.scan_result, self.breath_index()
        if scan is not None and index is not None:
            start = max(0., scan.candidates[index][0] / 100 - 1.5)
            self.offset.set(f"{start:.2f}")
            self.play_clip(Path(self.paths["voice"].get().strip()), start, "人声换气", scan)

    def resize(self, width, frame_id):
        self.canvas.itemconfigure(frame_id, width=width)
        self.notice.configure(wraplength=max(100, width - self.px(34)))
        cols = 2 if width >= self.px(826) else 1
        if cols != self.columns:
            self.columns = cols
            self.effects.columnconfigure(0, weight=1, uniform="module")
            self.effects.columnconfigure(1, weight=cols - 1, uniform="module" if cols == 2 else "")
            for i, card in enumerate(self.cards):
                card.grid(row=i // cols, column=i % cols, padx=self.px(4), pady=self.px(4), sticky="nsew")

    def wheel(self, event):
        if self.body.winfo_height() > self.canvas.winfo_height():
            self.canvas.yview_scroll(-1 if event.delta > 0 else 1, "units")
        return "break"

    def reveal(self, event):
        if not hasattr(event.widget, "winfo_rooty") or not str(event.widget).startswith(str(self.body) + "."):
            return
        top = event.widget.winfo_rooty() - self.body.winfo_rooty()
        view, height = self.canvas.canvasy(0), self.canvas.winfo_height()
        if top < view or top + event.widget.winfo_height() > view + height:
            self.canvas.yview_moveto(max(0, top - height // 3) / max(1, self.body.winfo_height()))

    def browse(self, key, entry):
        if key == "parent":
            file = self.dialog.askdirectory(parent=self.root, title="选择导出位置，程序会新建子目录")
        else:
            file = self.dialog.askopenfilename(parent=self.root, title="选择 WAV 文件", filetypes=[("WAV", "*.wav")])
        if file:
            self.paths[key].set(file)
            entry.xview_moveto(1)

    def mix_mode(self):
        if self.mixed.get():
            self.stems.grid(row=4, column=0, columnspan=3, sticky="ew")
        else:
            self.stems.grid_remove()

    def summary(self):
        count = sum(v.get() for v in self.switches.values())
        self.count.configure(text="本次导出全关" if self.bypass.get() else f"已选 {count} 项")

    def apply(self, config):
        self.role.current(self.roles.index(config["role"]))
        for name, (_, _, fields) in SECTIONS.items():
            self.switches[name].set(config[name]["enabled"])
            for key, *_ in fields:
                val = config[name][key]
                self.fields[key].set(format(val * 100, ".12g") if key == "wet" else str(val))
        self.bypass.set(False)
        self.summary()

    def reset(self):
        current = self.role.current()
        self.apply(self.engine.preset(self.roles[current] if current >= 0 else "neutral"))

    def config(self, bypass=False):
        return configuration(self.roles[self.role.current()], {k: v.get() for k, v in self.fields.items()},
                             {k: v.get() for k, v in self.switches.items()}, bypass)

    def alert(self, message):
        self.notice.configure(fg="#a62b37")
        self.status.set("操作未完成，原件保留。可修改后重试。")
        self.messages.showerror("请检查", str(message), parent=self.root)

    def set_busy(self, value):
        self.busy = value
        for item in self.controls:
            item.configure(state="disabled" if value else "normal")
        self.role.configure(state="disabled" if value else "readonly")
        self.update_scope()
        if not self.previous:
            for button in (self.original, self.processed, self.open_result):
                button.configure(state="disabled")

    def task(self, kind, fn):
        if self.busy:
            return
        self.stop()
        self.set_busy(True)
        self.notice.configure(fg=MUTED)
        self.status.set({"render": "正在检查文件并导出，请稍候…", "scan": "正在只读扫描人声，未开启效果…"}
                        .get(kind, "正在读取或保存预设…"))

        def worker():
            try:
                self.events.put((kind, fn(), None))
            except Exception as error:
                self.events.put(("error", str(error), None))

        threading.Thread(target=worker, daemon=False).start()

    def load(self):
        path = self.dialog.askopenfilename(parent=self.root, title="选择预设", filetypes=[("JSON", "*.json")])
        if path:
            self.task("load", lambda: self.engine.load(Path(path)))

    def save(self):
        try:
            settings = self.engine.portable(self.config(), self.scan_result, self.breath_index())
            path = self.dialog.asksaveasfilename(parent=self.root, title="另存为新预设，不带选区和音高轨",
                                                 defaultextension=".json", filetypes=[("JSON", "*.json")],
                                                 confirmoverwrite=False)
            if path:
                self.task("save", lambda: self.engine.save(Path(path), settings))
        except ValueError as exc:
            self.alert(exc)

    def run(self):
        try:
            settings = self.config(self.bypass.get())
        except ValueError as exc:
            self.alert(exc)
            return
        paths = {k: v.get().strip() for k, v in self.paths.items()}
        mixed = self.mixed.get()
        scan, index = self.scan_result, self.breath_index()
        self.task("render", lambda: render(self.engine, paths, mixed, settings, scan, index))

    def poll(self):
        while not self.events.empty():
            kind, value, token = self.events.get_nowait()
            if token is not None:
                if token is self.cancel:
                    self.cancel = None
                    if kind == "error":
                        self.alert(value)
                    else:
                        self.status.set("试听结束。")
                continue
            if self.closing:
                self.root.destroy()
                return
            self.set_busy(False)
            if kind == "error":
                self.alert(value)
            elif kind == "scan":
                source, scan = value
                if self.paths["voice"].get().strip() != source:
                    self.status.set("人声已切换，请重新扫描换气。")
                    continue
                self.show_scan(scan)
                self.status.set(scan.message or f"找到 {len(scan.candidates)} 处换气。请选择范围，再勾选「呼吸」。")
            elif kind == "load":
                self.apply(value)
                self.status.set("预设已导入。请检查各项开关，再导出试听。")
            elif kind == "save":
                self.status.set("已保存预设。选区、音高轨和临时关闭状态只用于当前窗口。")
            elif kind == "render":
                self.previous = value[:2]
                self.set_busy(False)
                self.history.configure(text=f"A  {value[0].name}    /    B  {value[1].parent.name} · {value[1].name}")
                self.status.set(describe(value[2]))
                self.canvas.yview_moveto(1)
        self.root.after(80, self.poll)

    def listen(self, index):
        try:
            start = number(self.offset.get(), "试听起点（秒）", 0, 86400)
        except ValueError as exc:
            self.alert(exc)
            return
        self.play_clip(self.previous[index], start, "AB"[index])

    def play_clip(self, path, start, title, scan=None):
        self.stop()
        token = self.cancel = threading.Event()
        self.notice.configure(fg=ACCENT)
        self.status.set(f"正在准备或播放 {title}，从 {start:g} 秒起，最多 {4 if scan else 15} 秒。")

        def play():
            try:
                with self.audio_lock:
                    if scan is not None and not token.is_set():
                        scan.verify(path)
                    if not token.is_set():
                        if scan is None:
                            preview(path, start, token)
                        else:
                            preview(path, start, token, seconds=4)
                self.events.put(("done", None, token))
            except Exception as exc:
                self.events.put(("error", str(exc), token))

        threading.Thread(target=play, daemon=False).start()

    def stop(self):
        if self.cancel:
            self.cancel.set()
            self.cancel = None
            self.status.set("已停止试听。")

    def open_folder(self):
        try:
            os.startfile(self.previous[1].parent)
        except OSError as exc:
            self.alert(exc)

    def close(self):
        self.stop()
        if self.busy:
            self.closing = True
            self.status.set("正在安全收尾，完成后会自动关闭。")
        else:
            self.root.destroy()


def main():
    import tkinter as tk
    if __package__:
        from . import studio_presets as engine
    else:
        import studio_presets as engine
    if os.name == "nt":
        import ctypes
        ctypes.windll.user32.SetProcessDPIAware()
    root = tk.Tk()
    Panel(root, engine)
    root.mainloop()


if __name__ == "__main__":
    main()
