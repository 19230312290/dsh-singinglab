"""Editable harmony draft. Audition a separate render before changing assignments."""

from copy import deepcopy
from pathlib import Path

if __package__:
    from . import ensemble_harmony as engine
    from .ensemble_balance_ui import Comparison
    from .ensemble_transport import clock
else:
    import ensemble_harmony as engine
    from ensemble_balance_ui import Comparison
    from ensemble_transport import clock

WHITE, GRAY = "#ffffff", "#566b80"


class Harmony:
    def __init__(self, app, builder):
        self.app, self.builder = app, builder
        app.button(app.bar_extra, "和声建议", self.open, compact=True).pack(side="left", padx=app.px(2))

    def open(self):
        app = self.app
        if len(app.doc["tracks"]) < 2 or not app.selected:
            app.notice("请先加一条和声角色轨，再选主唱的句子。")
            return
        self.before = deepcopy(app.doc)
        self.selected = app.selected.copy()
        self.win = win = app.popup("给选中的句子加和声")
        self.ids = [t["id"] for t in app.doc["tracks"]]
        names = [f"{i:02}  {t['name']}" for i, t in enumerate(app.doc["tracks"], 1)]
        app.label(win, f"已选 {len(app.selected)} 段。只分析主唱已分配、和声角色空闲的地方。", GRAY, 9).pack(anchor="w")

        def field(name, values):
            row = app.tk.Frame(win, bg=WHITE)
            row.pack(fill="x", pady=app.px(5))
            app.label(row, name, width=10, anchor="w").pack(side="left")
            box = app.ttk.Combobox(row, values=values, state="readonly", width=26)
            box.pack(side="left", expand=True, fill="x")
            return box

        self.lead = field("主唱轨", names)
        self.target = field("和声轨", names)
        self.key = field("这段的调性", list(engine.KEYS))
        first = next((s for s in app.doc["segments"] if s["id"] in self.selected and s["tracks"]), None)
        index = self.ids.index(first["tracks"][0]) if first else 0
        self.lead.current(index)
        self.target.current(1 if index == 0 else 0)
        if app.doc.get("harmony_key") in list(engine.KEYS):
            self.key.set(app.doc["harmony_key"])
        app.label(win, "有转调时分段选调。拿不准时，可在主窗口手动指定音程。", GRAY, 9).pack(anchor="w")
        if app.doc["alignment"]["status"] != "aligned":
            app.label(win, "起点未确认，请先核对人声与伴奏是否同步。", "#a34e19", 9).pack(anchor="w")
        app.ttk.Button(win, text="分析选区", command=self.analyze).pack(anchor="e", pady=app.px(8))

    def analyze(self):
        a, b, key = self.ids[self.lead.current()], self.ids[self.target.current()], self.key.get()
        if a == b or key not in engine.KEYS:
            self.app.messages.showerror("请确认分工", "请选择不同的主唱和和声轨，并指定这一段的调性。", parent=self.win)
            return
        self.win.destroy()
        app, folder = self.app, self.app.project_dir
        app.job("analysis", lambda: engine.suggest(folder, self.before, self.selected,
                                                  a, b, key, cancel=app.cancel),
                success=self.show, message="正在核对音高、和弦和角色音域，原分工保持不变…")

    def show(self, draft):
        app = self.app
        self.draft = draft
        self.edits = [r["shift"] for r in draft["items"]]
        self.win = win = app.popup("和声建议  ·  " + draft["key"])
        reason = "、".join(list(draft["skipped"])[:3])
        if not self.edits:
            app.label(win, "所选范围没有把握足够的长音。原分工已保留。", bold=True).pack(anchor="w")
            app.label(win, reason or "可以试选有清晰伴奏的稳定长音。", GRAY, 9,
                      wraplength=app.px(450)).pack(anchor="w", pady=app.px(6))
            app.ttk.Button(win, text="返回时间轴", command=win.destroy).pack(anchor="e")
            return
        target = next(t["name"] for t in self.before["tracks"] if t["id"] == draft["target"])
        keys = {t["id"]: t["key"] for t in self.before["tracks"]}
        self.difference = keys[draft["target"]] - keys[draft["lead"]]
        app.label(win, f"给 {target} 加入 {len(self.edits)} 处和声。加减半音在该轨原有移调上计算。").pack(anchor="w")
        frame = app.tk.Frame(win, bg=WHITE)
        frame.pack(fill="x", pady=app.px(6))
        headers = ("起点", "终点", "和弦", "主唱音", "加减半音", "相对主唱")
        self.table = table = app.ttk.Treeview(frame, columns=headers, show="headings", style="En.Treeview",
                                             height=min(7, len(self.edits)), selectmode="browse")
        for label, width in zip(headers, (102, 102, 62, 68, 86, 90)):
            table.column(label, width=app.px(width), anchor="center")
            table.heading(label, text=label)
        scroll = app.ttk.Scrollbar(frame, orient="vertical", command=table.yview)
        table.configure(yscrollcommand=scroll.set)
        scroll.pack(side="right", fill="y")
        table.pack(side="left", fill="both", expand=True)
        rate = self.before["rate"]
        for i, row in enumerate(draft["items"]):
            note = int(row["pitch"])
            table.insert("", "end", iid=str(i), values=(clock(row["start"], rate), clock(row["end"], rate),
                         row["chord"], engine.NAMES[note % 12] + str(note // 12 - 1), f"{row['shift']:+d}",
                         f"{row['shift'] + self.difference:+d}"))
        row = app.tk.Frame(win, bg=WHITE)
        row.pack(fill="x")
        app.label(row, "选中一行后调整").pack(side="left")
        self.step = app.ttk.Combobox(row, values=list(range(-12, 13)), state="readonly", width=6)
        self.step.pack(side="left", padx=app.px(5))
        self.step.bind("<<ComboboxSelected>>", lambda e: self.edit(int(self.step.get())))
        table.bind("<<TreeviewSelect>>", lambda e: self.step.set(self.edits[int(table.selection()[0])])
                   if table.selection() else None)
        table.selection_set("0")
        for label, value in (("跳过此处", 0), ("恢复建议", None)):
            app.ttk.Button(row, text=label, command=lambda v=value: self.edit(v)).pack(side="left", padx=app.px(3))
        if reason:
            app.label(win, "已略过部分位置，原因包括" + reason, GRAY, 9,
                      wraplength=app.px(500)).pack(anchor="w", pady=app.px(4))
        app.label(win, "首次试听要生成新音高，可能需要一些时间。0 表示跳过。", GRAY, 9).pack(anchor="w")
        row = app.tk.Frame(win, bg=WHITE)
        row.pack(fill="x", pady=app.px(8))
        can_preview = "mix" in app.sources and not app.dry.get()
        if can_preview:
            app.ttk.Button(row, text="先对比试听", command=lambda: self.commit(True)).pack(side="left")
        else:
            app.label(row, "关闭干声并生成原混音后可对比。", GRAY, 9).pack(side="left")
        app.ttk.Button(row, text="应用到时间轴", command=self.commit).pack(side="left", padx=app.px(4))
        app.ttk.Button(row, text="取消", command=win.destroy).pack(side="right")

    def edit(self, value):
        if self.table.selection():
            i = int(self.table.selection()[0])
            shift = self.draft["items"][i]["shift"] if value is None else value
            self.edits[i] = shift
            self.table.set(str(i), "加减半音", f"{shift:+d}" if shift else "跳过")
            self.table.set(str(i), "相对主唱", f"{shift + self.difference:+d}" if shift else "—")
            self.step.set(shift)

    def commit(self, preview=False):
        app = self.app
        doc = deepcopy(self.before)
        try:
            engine.apply(doc, self.draft, self.edits)
        except ValueError as exc:
            app.messages.showerror("请检查和声", str(exc), parent=self.win)
            return
        self.win.destroy()
        if doc == self.before:
            app.notice("所有建议均已跳过。")
        elif preview:
            folder, temp = app.project_dir, Path(app.temp.name)
            app.job("analysis", lambda: self.builder(folder, doc, app.render, app.mix, temp,
                                                     app.progress, app.cancel, generate=True),
                    success=lambda value: Comparison(self, doc, value, original=self.before, on_apply=self.accept),
                    message="正在生成和声试听。关闭对比窗口即可保留原分工。")
        else:
            self.accept(doc)

    def accept(self, draft, ready=None):
        app = self.app
        if app.doc != self.before:
            if ready:
                app.discard(ready[0])
            app.notice("工程已变动，请重新选择和声。")
            return
        if app.change(lambda d: d.update(deepcopy(draft))):
            if ready:
                app.use_preview(ready)
            else:
                app.notice("已加入和声。点「生成 / 重试」试听，点「撤销」可恢复原分工。")
        elif ready:
            app.discard(ready[0])
