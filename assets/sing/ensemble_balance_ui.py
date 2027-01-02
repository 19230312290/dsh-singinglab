"""逐轨显示自动平衡建议。对比播放只使用临时文件，确认后才编辑工程。"""

from copy import deepcopy
from pathlib import Path

if __package__:
    from .ensemble_mixer import rows
    from .ensemble_transport import Player, clock, region
    from .studio_panel import number
else:
    from ensemble_mixer import rows
    from ensemble_transport import Player, clock, region
    from studio_panel import number


BLUE, GRAY, WHITE, INK = "#2055af", "#566b80", "#ffffff", "#182b42"


def changes(before, after):
    """保留此次实际变更的推子与深度，复原时不覆盖后续手动修改。"""
    old, new = rows(before), rows(after)
    diff = {tid: (old[tid]["gain_db"], new[tid]["gain_db"])
            for tid in old if old[tid]["gain_db"] != new[tid]["gain_db"]}
    return before["id"], diff, (before["duck_db"], after["duck_db"])


def restore(doc, patch):
    identity, gains, (original, current) = patch
    channels = rows(doc)
    if doc["id"] != identity:
        raise ValueError("已切换工程，请在原工程中恢复混音")
    for tid, (_, expected) in gains.items():
        row = channels.get(tid)
        if row is None or row["locked"] or row["gain_db"] != expected:
            raise ValueError("相关轨道已移除、锁定或手动调过音量，已保留现在的设置")
    if original != current and (doc["backing"]["locked"] or doc["duck_db"] != current):
        raise ValueError("伴奏已锁定或修改过避让，已保留现在的设置")
    for tid, (value, _) in gains.items():
        channels[tid]["gain_db"] = value
    if original != current:
        doc["duck_db"] = original


def candidate(engine, doc, proposal, gains, duck, depth):
    if not (gains or duck):
        raise ValueError("至少勾选一项建议，或直接取消")
    draft = deepcopy(doc)
    choice = deepcopy(proposal)
    if duck:
        if doc["backing"]["locked"] or proposal["details"]["backing"]["level_db"] is None:
            raise ValueError("伴奏已锁定或没有足够依据，本次保留原避让设置")
        choice["duck_db"] = number(depth, "伴奏避让", 0, 12)
    engine.apply(draft, choice, gains=gains, duck=duck)
    if draft == doc:
        raise ValueError("所选设置与当前混音相同，无需应用")
    return draft


def apply_mix(doc, before, after):
    if doc != before:
        raise ValueError("工程已经变化，请重新分析")
    doc.update(deepcopy(after))


class Balance:
    def __init__(self, app, builder):
        self.app = app
        self.builder = builder
        self.last = None
        for title, action in (("混音建议", self.analyze), ("复原混音", self.revert)):
            app.button(app.bar_extra, title, action, compact=True).pack(side="left", padx=app.px(2))

    def revert(self):
        app = self.app
        if not self.last or self.last[0] != app.doc["id"]:
            app.notice("尚无可复原的混音。只能复原本次打开工程后最后一次应用的建议。")
            return
        if app.change(lambda doc: restore(doc, self.last)):
            self.last = None
            app.listen(opening=True)

    def analyze(self):
        app = self.app
        if not app.stems:
            app.notice("请先生成这次分工的人声，再分析各轨音量。")
            return
        if app.dry.get():
            app.notice("干声模式会跳过伴奏避让。请先取消「干声」并等待试听更新。")
            return
        if __package__:
            from . import ensemble_balance
        else:
            import ensemble_balance
        self.engine = ensemble_balance
        self.before = deepcopy(app.doc)
        stems, folder = dict(app.stems), app.project_dir
        app.job("analysis", lambda: self.engine.suggest(folder, self.before, stems, cancel=app.cancel),
                success=self.show, message="正在比较主唱、和声与伴奏的有效发声段…")

    def show(self, proposal):
        app, doc = self.app, self.before
        tk, px = app.tk, app.px
        win = app.popup("混音建议")
        self.proposal = proposal
        self.win = win
        app.label(win, "只分析参与混音的干声。锁定轨只作参考，效果仍按工程设置试听。", GRAY, 9).pack(anchor="w")
        grid = tk.Frame(win, bg=WHITE)
        grid.pack(fill="x", pady=px(6))
        for col, title in enumerate(("轨道", "有效段", "当前音量", "建议音量", "原因")):
            app.label(grid, title, GRAY, 9, True).grid(row=0, column=col, padx=px(6), sticky="w")
        has_gain = False
        for i, (key, row) in enumerate(rows(doc).items(), 1):
            detail = proposal["details"][key]
            name = ("B" if key == "backing" else f"{i:02}") + "  " + detail["name"][:11]
            old, new = row["gain_db"], proposal["gains"][key]
            has_gain |= old != new
            for col, value in enumerate((name, f"{detail['seconds']:.1f} 秒", f"{old:+.2f} dB",
                                         f"{new:+.2f} dB", detail["reason"])):
                color = BLUE if col == 3 and new != old else INK
                app.label(grid, value, color, 9, justify="left", wraplength=px(223)).grid(
                    row=i, column=col, padx=px(6), pady=px(2), sticky="w")
        for warning in proposal.get("warnings", []):
            app.label(win, warning, "#95430b", 9, wraplength=px(600), justify="left").pack(anchor="w")
        if doc["alignment"]["status"] == "uncertain":
            app.label(win, "分轨起点待核对。应用前请先听过渡处。", "#95430b", 9).pack(anchor="w")
        can_duck = not doc["backing"]["locked"] and proposal["details"]["backing"]["level_db"] is not None
        self.gains = tk.BooleanVar(value=has_gain)
        self.duck = tk.BooleanVar(value=can_duck and proposal["duck_db"] != doc["duck_db"])
        self.depth = tk.StringVar(value=str(proposal["duck_db"]))
        if not has_gain and not self.duck.get():
            hint = "建议保持现有混音。" + ("若想试试避让，可勾选下方选项并调节深度。" if can_duck else "")
            app.label(win, hint, BLUE, 9).pack(anchor="w")
        tk.Checkbutton(win, text="应用建议音量", bg=WHITE, fg=INK, variable=self.gains,
                       state="normal" if has_gain else "disabled").pack(anchor="w")
        row = tk.Frame(win, bg=WHITE)
        row.pack(fill="x")
        tk.Checkbutton(row, text="有人唱时降低伴奏，最多", bg=WHITE, fg=INK, variable=self.duck,
                       state="normal" if can_duck else "disabled").pack(side="left")
        app.ttk.Spinbox(row, textvariable=self.depth, from_=0, to=12, width=6, increment=.5,
                        state="normal" if can_duck else "disabled").pack(side="left")
        app.label(row, f" dB    当前 {doc['duck_db']:g} dB", GRAY, 9).pack(side="left")
        if doc["duck_db"] and not doc["backing"]["locked"]:
            app.ttk.Button(row, text="关闭避让", command=self.disable_duck).pack(side="right")
        app.label(win, "未勾选的项目保留当前值。建议先在主窗口选中要比较的句子。", GRAY, 9).pack(anchor="w")
        actions = tk.Frame(win, bg=WHITE)
        actions.pack(fill="x", pady=px(8))
        enabled = "normal" if has_gain or can_duck else "disabled"
        for label, command in (("试听对比", self.preview), ("直接应用", self.apply)):
            app.ttk.Button(actions, text=label, command=command, state=enabled).pack(side="left", padx=px(3))
        app.ttk.Button(actions, text="取消", command=win.destroy).pack(side="right")

    def draft(self):
        try:
            return candidate(self.engine, self.before, self.proposal,
                             self.gains.get(), self.duck.get(), self.depth.get())
        except ValueError as error:
            self.app.messages.showerror("请检查建议", str(error), parent=self.win)
            return None

    def disable_duck(self):
        draft = deepcopy(self.before)
        draft["duck_db"] = 0.
        self.win.destroy()
        self.commit(draft)

    def apply(self):
        draft = self.draft()
        if draft is not None:
            self.win.destroy()
            self.commit(draft)

    def commit(self, draft, ready=None):
        app = self.app
        if app.change(lambda doc: apply_mix(doc, self.before, draft)):
            self.last = changes(self.before, draft)
            if ready is None:
                app.listen()
            else:
                app.use_preview(ready)
        elif ready:
            app.discard(ready[0])

    def preview(self):
        draft = self.draft()
        if draft is None:
            return
        self.win.destroy()
        app = self.app
        folder, temp = app.project_dir, Path(app.temp.name)
        app.job("analysis", lambda: self.builder(folder, draft, app.render, app.mix, temp, app.progress, app.cancel),
                success=lambda value: Comparison(self, draft, value), message="正在准备对比试听，尚未改动工程…")


class Comparison:
    """A/B 共用一个设备、同一播放位置。关闭时丢弃临时建议，只有应用才写入。"""

    def __init__(self, owner, draft, result, *, original=None, on_apply=None):
        self.owner, self.draft, self.result = owner, draft, result
        app = self.app = owner.app
        self.player = Player()
        self.win = win = app.popup("对比试听  ·  尚未应用")
        win.protocol("WM_DELETE_WINDOW", self.cancel)
        win.bind("<Escape>", lambda e: self.cancel())
        self.paths = (app.sources["mix"], result[2]["mix"])
        self.on_apply = on_apply
        self.start, self.end = region((original or draft)["segments"], app.selected, -1, draft["frames"], True)
        self.position = self.start
        self.side = app.tk.IntVar(value=1)
        self.closed = False
        self.caption = app.tk.StringVar()
        self.update_time()
        app.label(win, "循环播放主窗口选区。切换版本会从相同位置继续。", GRAY, 9).pack(anchor="w")
        app.label(win, textvariable=self.caption, fg=BLUE, bold=True).pack(anchor="w", pady=app.px(6))
        line = app.tk.Frame(win, bg=WHITE)
        line.pack(fill="x")
        for i, text in enumerate(("A  当前混音", "B  建议混音")):
            app.tk.Radiobutton(line, text=text, variable=self.side, value=i,
                               bg=WHITE, fg=INK, command=self.switch).pack(side="left")
        self.play_btn = app.ttk.Button(line, text="播放", command=self.play)
        self.play_btn.pack(side="right")
        note = ("B 加入所选和声。主唱的分工保持不变。" if original else
                f"预设避让 {draft['duck_db']:g} dB。最终音量还受总线峰值保护影响。")
        app.label(win, note, GRAY, 9).pack(anchor="w")
        line = app.tk.Frame(win, bg=WHITE)
        line.pack(fill="x", pady=app.px(8))
        app.ttk.Button(line, text="应用建议", command=self.apply).pack(side="right")
        app.ttk.Button(line, text="保留当前混音", command=self.cancel).pack(side="left")
        win.after(40, self.tick)

    def update_time(self):
        rate = self.draft["rate"]
        self.caption.set(f"{clock(self.position, rate)}   /   {clock(self.end, rate)}")

    def play(self):
        try:
            if self.player.playing:
                self.position = self.player.pause()
            else:
                if self.position >= self.end:
                    self.position = self.start
                self.player.play(self.paths[self.side.get()], self.position, self.end)
            self.play_btn.configure(text="暂停" if self.player.playing else "播放")
            self.update_time()
        except Exception as error:
            self.player.close()
            self.play_btn.configure(text="播放")
            self.app.messages.showerror("试听失败", str(error), parent=self.win)

    def switch(self):
        if self.player.playing:
            self.play()
            if not self.player.playing:
                self.play()

    def tick(self):
        if self.closed:
            return
        if self.player.playing:
            try:
                self.position = self.player.position()
                if not self.player.playing:
                    self.position = self.start
                    self.play()
                self.update_time()
            except OSError as exc:
                self.player.close()
                self.play_btn.configure(text="播放")
                self.app.messages.showerror("试听失败", str(exc), parent=self.win)
        self.win.after(40, self.tick)

    def close(self):
        self.closed = True
        self.player.close()
        self.win.destroy()

    def cancel(self):
        self.close()
        self.app.discard(self.result[0])

    def apply(self):
        self.close()
        (self.on_apply or self.owner.commit)(self.draft, self.result)
