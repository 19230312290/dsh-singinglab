[首页](../README.md) · [版本记录](../CHANGELOG.md) · [逐句修音](./vocal-editor.md)

# 维护 SingingLab

先记住三个位置。**仓库存源码，Releases 放安装包，DSH 的数据目录保存你的作品。** Git 回退只能恢复已经提交的文件。重学歌曲、覆盖混音和旧插件写入新版工程，都需要单独的歌库备份。

## 第一次接手，先看这三条

在项目目录执行以下只读命令。

```bash
git status -sb
git remote -v
git log -3 --oneline --decorate
```

第一条显示你站在哪个分支，有没有没保存进 Git 的改动。第二条显示推送目的地。第三条显示最近三次提交。看不懂某个文件的来源时先用 `git diff -- 文件路径` 查看内容，暂存过的内容用 `git diff --cached` 看。

| 名称 | 在本项目中代表什么 |
| --- | --- |
| `origin` | 自己的仓库 `19230312290/dsh-singinglab`。新克隆请从这里开始 |
| `upstream` | 可选的原作者仓库 `luckui/dsh-singinglab`，仅用于比对更新 |
| `main` | 经过 PR 合入的主线，可能领先于公开安装包 |
| `dev` | 日常开发起点。完成一轮合入后，把它向前同步到新的 main |
| `feat/…`、`fix/…`、`docs/…` | 一件事一个短分支，改完提交到自己的仓库 |
| `fix/singinglab-stability`、`sync/main-local5` | 历史工作分支，保留供查阅。新需求从当前开发基线开始 |

## 练习一次小改动

第一次建议改一处说明或给现有行为补测试。下面用文档举例。在工作区干净时同步，任何一步出现冲突就停下来检查。

```bash
git fetch origin
git switch dev
git merge --ff-only origin/dev
git rev-list --left-right --count origin/main...dev
git switch -c docs/first-change
```

计数左边是只有 main 的提交数，右边是只有 dev 的提交数。日常从两边都是 0 开始最省事。若只有左边大于 0，先按下文同步 dev。有独立开发提交时先确认它们是否属于这次改动。

编辑 `docs/guide.md` 并保存后，逐步执行以下命令。练习时可以停在检查差异这一步。

```bash
git diff -- docs/guide.md
git add -- docs/guide.md
git diff --cached --check
git diff --cached
git commit -m "docs: 说明第一次怎样导入角色"
git push -u origin docs/first-change
```

在 GitHub 上选择 **base repository = 19230312290/dsh-singinglab**、**base = main**，再选自己的短分支。Fork 页面有时会默认选中原作者仓库，创建前核对一次。查看 Files changed 和 Checks，确认没有私人文件、未解决的讨论或测试失败，再选 **Squash and merge**。这会把本次改动压成 main 的一条提交，方便单独回退。

### 合并后同步

```bash
git fetch origin
git switch main
git merge --ff-only origin/main
git switch dev
git merge --ff-only origin/dev
git merge --ff-only main
git push origin dev
git rev-list --left-right --count origin/main...origin/dev
```

最后应显示 `0 0`。这套做法让 dev 始终可以快进，所以不要直接用长期 dev 分支发起压缩合并。如果快进失败，用 `git log --left-right --oneline main...dev` 查出哪边有独立提交。先保留工作，再决定如何移入短分支，避免强推覆盖历史。

## 去哪里找代码

| 现象 | 从这里看 | 对应测试 |
| --- | --- | --- |
| 台词错位、分唱表换人不对 | [台词与选区](../src/ui/proTools.ts)、[人声检查器](../src/ui/VoiceInspector.tsx) | [proTools](../tests/proTools.test.ts) |
| 视窗拖不动或缩放跳动 | [全曲导航](../src/ui/PitchOverview.tsx)、[坐标计算](../src/ui/overviewMath.ts) | [pitchOverview](../tests/pitchOverview.test.ts) |
| 音符吸附、移调或颤音异常 | [音高计算](../src/pitch.ts)、[编辑器](../src/ui/Editor.tsx) | [pitch](../tests/pitch.test.ts) |
| 试听与保存的角色不同 | [宿主路由](../src/index.ts)、[选区合并](../src/vocalEdits.ts)、[渲染入口](../assets/sing/edit_worker.py) | [版本保存](../tests/editVersion.test.ts) |
| 字音太弱、发闷或角色切换爆音 | [分句处理](../assets/sing/phrase_voice.py)、[音色设置](../assets/sing/voice_focus.py) | [人声处理](../tests/test_phrase_voice.py) |
| 取歌、分轨、定调异常 | [学歌流程](../assets/sing/prepare.py)、[调度](../src/learner.ts) | [清唱](../tests/test_acapella.py)、[音频稳定性](../tests/test_audio_stability.py) |

## 怎么知道没改坏

使用 Node.js 26 和 Python 3.11。第一次克隆或依赖锁变化后运行 `npm ci`。它会重建本仓库的 `node_modules`，请在源码目录执行。日常使用以下命令。

```bash
npm run verify
python -B -m unittest discover -s tests -v
```

- `npm run verify` 依次检查类型、运行 Vitest、构建并检查 npm 包清单。它不会发布，也不会安装到 DSH。
- Python 命令在学歌虚拟环境中运行。也可以在单独的 Python 3.11 虚拟环境里执行 `python -m pip install -r tests/requirements-ci.txt`。FFmpeg 需在 PATH 中，核对日志里有没有跳过。合成测试无需用户声库、账号或 GPU。
- 单独定位一处故障时可运行 `npm test -- tests/proTools.test.ts` 或 `python -B -m unittest discover -s tests -p test_phrase_voice.py -v`。
- [GitHub Actions](../.github/workflows/verify.yml) 对主线和开发线的推送及目标为这两个分支的 PR 执行检查，仅使用只读仓库权限，不自动发布。

### 音质回归

代码测试不能判断一个声音听起来是否自然。把同一份授权干声复制到隔离的测试歌库，固定模型、调号、索引强度和试听响度，一次只动一个参数。

1. 选一处弱字、一个长音和一次角色交接。记录秒数和修改前参数。
2. 先听源人声，再独听角色，最后对比 A 歌库版和 B 修后。留意弱字与换气、长音漂移与自然颤音、交接处的爆音和漏字。
3. 跨两个角色选一小段调增益，核对角色分配和两侧未选中的句子。保存副本、关闭后再打开，核对设置与声音。另开一个没有逐句编辑的旧工程，核对原有保存流程。
4. 记录实际听到的问题。原始录音、模型、工程和含私人信息的截图留在本机。提交前检查暂存文件和 `npm pack --dry-run`，不能只依赖忽略规则。

### 哪些音测到了，哪些漏掉了

在源码目录运行 `python scripts/pitch_coverage.py frames.npz`。这份只读报告用已有的测音结果，不需要加载角色。加 `--start 10 --stop 30` 只看第 10 到 29 帧。加 `--json` 可导出细分数据。

输入是同一起点、每 10 毫秒一帧的一维 NumPy 数组。用 `np.savez` 存入以下字段。

| 字段 | 含义 |
|---|---|
| `target` | 移调后的目标频率，单位 Hz。无音高目标填 0 |
| `crepe`、`rmvpe`、`confidence` | 两个测音器的频率和 CREPE 置信度。缺失处留在原位置，填 0 或 NaN。只有末尾缺帧时才可直接缩短 |
| `keep`（可选） | 旧评估选中的参考点填 1，其余填 0。省略时选中所有有目标的点 |
| `silence`（可选） | 已确认的静音填 1。未明确标记的无目标帧另列，其中可能有呼吸声 |

**先看目标点数，再看跟准数。** 原计入保留旧筛选结果。有效点还要求两边都测到正频率，置信度在 0.5 到 1 之间。两边与目标相差都小于 50 音分才算跟准。漏测时长包含被筛掉的目标和入选后没测准读数的帧。测到但唱偏单列。跟准比例用全部目标作分母。没有有效点时显示「不可评」，JSON 中为 `null`。

每段连续目标的头尾最多各取 4 帧，短段各取约三分之一，单帧归起音。中间帧看前后各 3 帧，音高跨度达到 50 音分归转音，其余归稳定音。先分段再截取统计区间。这里按音高走势粗分，无法直接判断歌词边界或听感。

### 有声音却没测到音高，怎样补查

连续追踪有时会漏掉快速滑音。若已经保存同一次 CREPE 推理的逐帧最强峰，可以用另一种读法复查。运行 `python scripts/pitch_coverage.py frames.npz --inspect-peaks`。只查看一段时可继续加 `--start` 和 `--stop`。**补查不改变原评分或音频。** 没有额外数据时继续用原命令。

在原 NPZ 中额外提供两列。使用与默认路径相同的输入、时间轴、模型和频率范围，从同一份输出里逐帧选置信度最大的频率，不经过连续路径解码。把该频率（Hz）放在 `peak`，对应的置信度放在 `peak_confidence`。两个读法都来自 CREPE，仍需要 RMVPE 交叉核对。

- 候选必须有音高目标、连续路径与 RMVPE 读数。连续路径置信度大于 0 且小于 0.5，逐帧峰置信度为 0.5 到 1。置信度请保留原始精度，以免很小的正数被舍入成代表缺失的 0。缺失值、补齐的尾帧和已达标的置信度不参加补查。
- 逐帧峰和 RMVPE 相差小于 50 音分，记作两者相近。剩余候选记作分歧。两者相近时还要分别和目标比较，才能知道有多少点都接近目标。
- 为了查清漏测原因，被原来 `keep` 排除的候选也会列出。它们与相近、分歧两类有重叠，不能相加。输出沿用原始帧号，文字每项最多展示前 12 个，`--json` 在 `peak_review` 中保留完整列表。

两种读数相近也可能一起出错。补查只提供定位线索，不能拿来补分、判断失声或自动拉平滑音。

## 发布与回退

1. 先核对 [Releases](https://github.com/19230312290/dsh-singinglab/releases)、`package.json` 和 `git status -sb`。新版本要同时更新包版本、依赖锁根版本、README 下载指引及 [CHANGELOG](../CHANGELOG.md)。可用 `npm version --no-git-tag-version` 加目标版本号同步两个版本字段。
2. 在干净副本里运行完整检查及试听，合入后确认 main 的提交号。执行 `npm pack`，检查 tgz 内有网页、宿主、引擎、许可和说明，没有模型、私人歌库和凭据。用独立测试环境做一次安装、开歌、试听与保存。
3. 为已验证的 main 提交创建同版本标签。桌面安装包保留 `dsh-singinglab`。只有 [GitHub Packages](https://github.com/users/19230312290/packages/npm/package/dsh-singinglab) 使用 `@19230312290/dsh-singinglab`。在独立副本里调整包名、Cordis 的两个模块名和网页模块加载名，保留插件 ID、路由与数据目录。分别验证两个包能加载，再计算 SHA-256。发布后，从 [Release](https://github.com/19230312290/dsh-singinglab/releases) 下载附件，从 GitHub Packages 拉取指定版本，逐项比对校验值。两个包只选一个安装。
4. 发现回归时，未提交的改动先看差异。仅取消暂存可用 `git restore --staged -- 文件路径`，文件内容仍在。已合入的改动可在新分支 `git revert 提交号`，测试后通过 PR 回退。已安装版本还要换回旧 tgz，必要时恢复同版本歌库备份，避免旧版覆盖新版数据。
