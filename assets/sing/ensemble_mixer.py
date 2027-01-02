"""轨道设置窗口。切换轨道只修改草稿，应用时一起提交，撤销可一步恢复。"""

from copy import deepcopy
from pathlib import Path

if __package__:
    from . import studio_panel as panel, studio_presets as presets
else:
    import studio_panel as panel
    import studio_presets as presets


DARK, SUBTLE, BLUE, WHITE = "#182b42", "#566b80", "#2055af", "#ffffff"
VOICE_KEYS = ("key", "index_rate", "protect")
ROUTING = ("mute", "solo", "locked")
FIELD = {
    "gain_db": ("音量", -60, 12, .5, "dB"),
    "offset": ("起点微调", -2000, 2000, 1, "毫秒"),
    "pan": ("左右声像", -100, 100, 5, "%"),
    "key": ("移调", -24, 24, 1, "半音"),
    "index_rate": ("索引比例", 0, 1, .05, ""),
    "protect": ("辅音保护参数", 0, .5, .01, ""),
}


def rows(doc):
    return {**{row["id"]: row for row in doc["tracks"]}, "backing": doc["backing"]}


def snapshot(track, rate):
    data = {key: track[key] for key in (*FIELD, *ROUTING) if key in track}
    data["offset"] = round(track["offset"] * 1000 / rate, 6)
    if "role" in track:
        data.update(pan=track["pan"] * 100, bypass=track["bypass"], deess=track["deess"])
    return data


def read_track(track, data, rate, effects=None):
    values = deepcopy(track)
    for key in ROUTING:
        values[key] = bool(data[key])
    for key, (name, lo, hi, _, _) in FIELD.items():
        if key not in track:
            continue
        number = panel.number(data[key], name, lo, hi)
        if key == "offset":
            number = round(number * rate / 1000)
        elif key == "pan":
            number /= 100
        elif key == "key":
            if not number.is_integer():
                raise ValueError("请用整数半音移调")
            number = int(number)
        values[key] = number
    if "role" in track:
        values.update(deess=bool(data["deess"]), bypass=bool(data["bypass"]),
                      effects=deepcopy(presets._validate(effects)))
    return values


def replace_tracks(doc, pending):
    """只写回当前工程的轨道，保留稳定编号和角色引用。"""
    current = rows(doc)
    for tid, candidate in pending.items():
        if tid not in current or any(current[tid].get(k) != candidate.get(k) for k in ("id", "role", "model")):
            raise ValueError("角色轨已更改，请重新打开轨道设置")
        if abs(candidate["offset"]) >= doc["frames"]:
            raise ValueError("起点偏移超过整首歌的长度，请调小")
    for tid, candidate in pending.items():
        current[tid].update(deepcopy(candidate))


def needs_render(doc, pending):
    return any(track_id in pending and any(pending[track_id][key] != track[key] for key in VOICE_KEYS)
               for track_id, track in rows(doc).items() if track_id != "backing")


def state_text(track, status=""):
    if track.get("mute"):
        return "静音" + (" · " + status if status else "")
    flags = [name for key, name in (("solo", "独听"), ("bypass", "旁路"), ("locked", "已锁定")) if track.get(key)]
    if status in ("处理中", "排队", "失败", "已取消", "已停止"):
        flags.insert(0, status)
    elif not flags:
        flags.append(status or "点此设置")
    if track["gain_db"]:
        flags.append(f"{track['gain_db']:+.1f} dB")
    return " · ".join(flags)


class Mixer:
    """先在窗口内比较各轨设置，应用后才改动工程和刷新试听。"""

    def __init__(self, app):
        self.app = app
        self.tk, self.ttk, self.px = app.tk, app.ttk, app.px
        self.win = app.popup("轨道设置")
        self.pending = {}
        self.tracks = rows(app.doc)
        self.ids = list(self.tracks)
        self.key = app.track_focus if app.track_focus in self.tracks else self.ids[0]
        names = [f"{i:02}   {row['name']}  ·  {row['role'].upper()}" for i, row in enumerate(app.doc["tracks"], 1)]
        self.select = self.ttk.Combobox(self.win, width=38, state="readonly", values=[*names, "B   伴奏"])
        self.select.pack(fill="x")
        self.select.current(self.ids.index(self.key))
        self.select.bind("<<ComboboxSelected>>", self.switch)
        self.text(self.win, "可以连续调整多轨，点「应用设置」一起生效。关闭窗口会放弃未应用的改动。")
        self.body = self.frame(self.win)
        self.body.pack(fill="both", expand=True)
        self.build()
        app.confirm(self.win, self.apply, "应用设置")

    def frame(self, parent):
        return self.tk.Frame(parent, bg=WHITE)

    def text(self, parent, value, color=SUBTLE):
        self.app.label(parent, value, color, 9, wraplength=self.px(480), justify="left").pack(
            anchor="w", pady=self.px(3))

    def tab(self, label):
        tab = self.tk.Frame(self.tabs, bg=WHITE, padx=self.px(10), pady=self.px(7))
        self.tabs.add(tab, text=label)
        return tab

    def check(self, parent, label, value):
        var = self.tk.BooleanVar(value=value)
        self.tk.Checkbutton(parent, text=label, variable=var, bg=WHITE, fg=DARK,
                            activebackground=WHITE, cursor="hand2").pack(side="left", padx=(0, self.px(8)))
        return var

    def line(self, parent):
        row = self.frame(parent)
        row.pack(fill="x", pady=self.px(2))
        return row

    def number(self, parent, spec, value):
        label, lo, hi, step, unit = spec
        row = self.line(parent)
        self.app.label(row, label, width=13, anchor="w").pack(side="left")
        var = self.tk.StringVar(value=str(value))
        self.ttk.Spinbox(row, width=12, from_=lo, to=hi, increment=step,
                         textvariable=var).pack(side="left", padx=(0, self.px(9)))
        self.app.label(row, f"{unit}    {lo} ～ {hi}", SUBTLE, 9).pack(side="left")
        return var

    def build(self):
        for child in self.body.winfo_children():
            child.destroy()
        track = self.pending.get(self.key, self.tracks[self.key])
        values = snapshot(track, self.app.doc["rate"])
        self.fields, self.effects, self.flags = {}, {}, {}
        routing = self.line(self.body)
        for key, name in (("mute", "静音"), ("solo", "独听"), ("locked", "锁定自动调整")):
            self.fields[key] = self.check(routing, name, values[key])
        self.tabs = self.ttk.Notebook(self.body)
        self.tabs.pack(fill="x", pady=self.px(5))
        general = self.tab("音量与时间")
        for name in ("gain_db", "offset", "pan"):
            if name in values:
                self.fields[name] = self.number(general, FIELD[name], values[name])
        self.text(general, "正值推迟，负值提前。移到零点之前的声音不会写入混音。")
        self.text(general, "可多轨独听，静音优先。锁定只限制自动调整，不影响手动修改。")
        if self.key == "backing":
            self.text(general, "伴奏保留原有左右声道，不套用人声效果。")
            return
        self.text(general, "声像 −100 靠左，0 居中，+100 靠右。")
        voice = self.tab("换声")
        for name in VOICE_KEYS:
            self.fields[name] = self.number(voice, FIELD[name], values[name])
        self.text(voice, "这些参数会改变人声，需要重新生成。索引比例为 0 时不使用索引。")
        self.text(voice, "整轨移调会叠加到每句的和声上。只改一两句时，请在主窗口分配半音。")
        for name, (title, hint, fields) in panel.SECTIONS.items():
            section = self.tab("呼吸和齿音" if name == "breath" else title)
            switches = self.line(section)
            self.flags[name] = self.check(switches, "启用" + title, False)
            if name == "breath":
                self.fields["deess"] = self.check(switches, "减轻齿音", values["deess"])
            for field, *spec in fields:
                self.effects[field] = self.number(section, spec, 0)
            self.text(section, hint)
            if name == "breath":
                self.text(section, "减轻齿音需要可比较的原人声。检测不可靠时会保留原声。")
        bypass = self.line(self.body)
        self.fields["bypass"] = self.check(bypass, "旁路本轨全部效果", values["bypass"])
        if self.app.dry.get():
            self.app.label(bypass, "当前为干声模式，效果暂不参与混音", BLUE, 9).pack(side="left")
        controls = self.line(self.body)
        for label, callback in (("恢复角色预设", self.reset), ("读取预设", self.load), ("另存预设", self.save)):
            self.ttk.Button(controls, text=label, command=callback).pack(side="left", padx=(0, self.px(5)))
        self.ttk.Button(controls, text="移除此轨", command=self.remove).pack(side="right")
        self.text(self.body, "预设只保存呼吸、均衡、压缩、混响。齿音和其他轨道设置保存在工程里。")
        self.load_effects(track["effects"])

    def load_effects(self, config):
        self.preset_role = config["role"]
        for key, switch in self.flags.items():
            switch.set(config[key]["enabled"])
            for name, value in config[key].items():
                if name != "enabled":
                    self.effects[name].set(str(value * 100 if name == "wet" else value))

    def config(self):
        return panel.configuration(self.preset_role, {k: v.get() for k, v in self.effects.items()},
                                   {k: v.get() for k, v in self.flags.items()})

    def reset(self):
        self.load_effects(presets.preset(self.tracks[self.key]["role"]))

    def load(self):
        path = self.app.dialog.askopenfilename(parent=self.win, filetypes=[("调音预设", "*.json")])
        if path:
            try:
                self.load_effects(presets.load(Path(path)))
            except (ValueError, OSError) as exc:
                self.app.messages.showerror("预设读取失败", str(exc), parent=self.win)

    def save(self):
        path = self.app.dialog.asksaveasfilename(parent=self.win, defaultextension=".json",
                                                filetypes=[("调音预设", "*.json")], confirmoverwrite=False)
        if path:
            try:
                presets.save(Path(path), self.config())
            except FileExistsError:
                self.app.messages.showerror("未覆盖旧预设", "请另取一个文件名。", parent=self.win)
            except (ValueError, OSError) as exc:
                self.app.messages.showerror("预设保存失败", str(exc), parent=self.win)

    def stage(self):
        data = {key: var.get() for key, var in self.fields.items()}
        config = None if self.key == "backing" else self.config()
        updated = read_track(self.tracks[self.key], data, self.app.doc["rate"], config)
        if abs(updated["offset"]) >= self.app.doc["frames"]:
            raise ValueError("起点偏移超过整首歌的长度，请调小")
        self.pending[self.key] = updated

    def switch(self, event=None):
        try:
            self.stage()
        except ValueError as error:
            self.select.current(self.ids.index(self.key))
            self.app.messages.showerror("请检查当前轨道", str(error), parent=self.win)
            return
        self.key = self.ids[self.select.current()]
        self.build()

    def remove(self):
        if len(self.tracks) <= 2:
            self.app.messages.showerror("无法移除", "至少保留一个演唱角色。", parent=self.win)
            return
        if self.app.messages.askyesno("移除角色轨", "从所有分句中移除此角色，并放弃窗口内未应用的设置吗？"
                                      "原人声和角色模型会保留。", parent=self.win):
            self.win.destroy()
            self.app.update(lambda: self.app.editor.remove_track(self.key))

    def apply(self):
        self.stage()
        app = self.app
        refresh = bool(app.stems)
        changed_voice = needs_render(app.doc, self.pending)
        app.track_focus = self.key
        if not app.change(lambda doc: replace_tracks(doc, self.pending)):
            return
        if not app.mix.participants(app.doc):
            app.notice("当前没有可听的轨道。请取消静音，或检查独听设置。")
        elif changed_voice:
            app.notice("已修改换声参数，请点「生成 / 重试」更新人声。")
        elif refresh:
            app.listen()
        else:
            app.notice("设置已保存。点「生成 / 重试」时会复用已完成的人声。")
