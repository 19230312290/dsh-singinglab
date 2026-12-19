<div align="center">

<img src="https://raw.githubusercontent.com/luckui/dsh-singinglab/main/docs/hero.jpg" alt="大肥鱼唱歌实验室" width="100%">

# 🐟 dsh-singinglab · 大肥鱼唱歌实验室

**DeepSeek Harness 的唱歌插件：跟她说想听什么，她去 B 站学会，在你的电脑上唱给你听。**

[![npm](https://img.shields.io/npm/v/dsh-singinglab?color=3fa3ff&label=npm)](https://www.npmjs.com/package/dsh-singinglab)
[![license](https://img.shields.io/badge/license-MIT-ff8fb6)](LICENSE)
[![DSH plugin](https://img.shields.io/badge/DeepSeek%20Harness-plugin-262b45)](https://github.com/deepseek-ai)
[![live](https://img.shields.io/badge/B站直播间-来点歌-fb7299)](https://live.bilibili.com/26835777)

</div>

---

大肥鱼每天晚上在直播间唱歌，学会了六百多首。哑掉的、跑调的、突然掉八度的，我们一首一首听过来，把这些经验做成了这个插件：

- 🎤 **一句话点歌**：「我想听晴天」。她自己去 B 站找，学完就放给你听。
- 🎚️ **自动定调**会兼顾整首音域和副歌里的持续高音，降低唱破的风险。
- 🩹 **自动修音高**会核对短暂的高八度尖峰，也会尝试修复被和声拉低一个八度的音。
- ✍️ **修音页**：没修到的，在频谱上把音符拖回去；也可以直接跟她说「第二段副歌不对」。
- 🌊 **会动的播放器**：歌词映在窗玻璃上，海面跟着音乐闪光，夜里会下雨。
- 💻 **全在本地**：在你自己的显卡上学歌和唱歌，用的是你给她的声音。

## 🖼️ 长这样

<table>
  <tr>
    <td width="50%"><img src="https://raw.githubusercontent.com/luckui/dsh-singinglab/main/docs/player-day.jpg" alt="白天的播放器"></td>
    <td width="50%"><img src="https://raw.githubusercontent.com/luckui/dsh-singinglab/main/docs/player-night.jpg" alt="夜里的播放器"></td>
  </tr>
  <tr>
    <td align="center"><sub>☀️ 白天：歌词映在窗上，跟着唱到的那句亮起来</sub></td>
    <td align="center"><sub>🌙 夜里：主题跟着系统走，也能在播放卡片上切换</sub></td>
  </tr>
</table>

<img src="https://raw.githubusercontent.com/luckui/dsh-singinglab/main/docs/editor.jpg" alt="修音页">
<p align="center"><sub>✍️ 修音页：背景是这首歌自己的频谱。白线是她要唱的音，蓝色带子是她唱着不哑的音域。拖音符改音高，空格试听；右上角可以升降调。</sub></p>

## 🚀 安装

### 最省事：让 DSH 帮你装

在 DSH 里跟她说：

> 帮我装一下 dsh-singinglab 唱歌插件，装好后把学歌也准备好。

她会装好插件，然后重启。侧栏会多出 **「唱歌」**，里面是歌库和播放器。学歌要的环境和模型她也会自己装好。

整个过程只有一样东西要你给：**她的声音**，也就是一个 RVC 声音模型（`.pth`，最好带上同名的 `.index`）。告诉她文件在哪，或者拖进唱歌面板的「学歌设置」里。

### 命令行

```bash
dsh plugin --profile web add dsh-singinglab
```

### 要什么样的电脑

| | |
|---|---|
| 🎮 **显卡** | NVIDIA，显存 8 GB 以上比较稳。没有 N 卡也能学，但非常慢 |
| 💾 **磁盘** | 学歌环境约 5 GB；推荐配方的模型约 6.3 GB，快速配方不到 1 GB |
| 🖥️ **系统** | Windows 10 / 11 或 Linux |

<details>
<summary><b>🤖 给 DSH 的安装步骤（AI 照着做）</b></summary>

1. 用插件管理工具把 npm 包 `dsh-singinglab` 装到当前 profile（命令行等价于 `dsh plugin --profile web add dsh-singinglab`），然后重启 DSH。
2. 重启后侧栏会出现「唱歌」，每个会话都会多出 `singinglab_*` 工具（插件不带预设，不用换模式）。调 `singinglab_status` 看还缺什么。
3. 调 `singinglab_prepare` 装学歌环境：插件自己的 Python 3.11 + PyTorch，装在 `<DSH_HOME>/dsh-singinglab/engine`，不碰用户别的 Python。它还会下载推荐配方要的模型，全程走国内镜像，需要几分钟到半小时。进度用 `singinglab_status` 看。
4. 问用户要 RVC 声音模型的路径，用 `singinglab_import_voice` 导入。
5. 用户说想听什么：
   - 用 `singinglab_search` 找。
   - 用 `singinglab_learn` 学，学会了自动放。
   - 已经会唱的用 `singinglab_play` 放。

   不打开唱歌页面也能放出来。对话里的卡片上有「去唱歌」按钮，点了会切到播放器看歌词。

</details>

## 🎵 用起来

- **歌库**：她会唱的歌都在这里。搜一首她不会的，回车，她会去 B 站找；点「学这首」开始学。
- **播放器**：一张会动的壁纸，就是上面截图里那样。
- **修音**：在播放卡片上点调教按钮进去。
  - 频谱可以切换成原曲、伴奏、人声、主唱、和声、干声。
  - 试听可以切换成乐器音、她的声音、原唱人声、歌库里的版本。
  - 修完点保存。
- **学歌设置**
  - **一键准备**：缺什么补什么。
  - **她的声音**：可以放好几个，选一个用。
  - **高级**：
    - 配方：推荐、快速、自定义三种，每一步都能选做法，修音高和定调可以关。
    - 模型货架：每个模型是什么、多大、什么许可证。
    - 导入：用电脑里已有的模型文件。

### 学歌的九步

```
取音频 → 分离人声 → 拆主唱 → 去混响 → 对歌词 → 修音高 → 定调 → 换成她的声音 → 混音
```

推荐配方就是大肥鱼在直播里学歌用的那一套。

### 播放画面和歌词

- 按住播放器顶部的六点把手、唱片或歌名拖动，双击歌名复位。点「收起」后，右上角会留下「展开」。点左上角箭头回到歌库，音乐继续播放。
- 拖动进度条时预览时间，松手跳转。左右方向键每次跳 5 秒。播放器会先读完当前歌曲的 MP3，以便在宿主不支持分段读取时也能定位。
- 点「歌词」或无歌词画面上的「＋ 导入歌词」，选择 LRC、SRT、TXT 或粘贴文本。预览后可整体校时，负数提前，正数延后。纯文本按全曲时长均分。导入结果独立保存在数据目录的 `lyrics/` 下，重学歌曲时保留，移除导入即可恢复原歌词。
- 点「画面」给这首歌选择图片、本地 MV 或 B 站视频。图片和 MV 在当前设备的浏览器存储中保留副本，清理站点数据会移除副本。选择「内置场景」可恢复。MV 默认静音，跟随歌曲暂停和跳转。视频起点填 2 表示歌曲开始时跳过视频开头 2 秒，本地视频也可填负数延后开始。
- B 站接受 BV 号或带 BV 号的完整视频链接，支持分 P。官方播放器默认静音，跳转时重新加载，受网络延迟和平台外嵌权限影响。需要更精确的同步时，建议使用本地 MV。

### 音色、搜索与改名

- 在「学歌设置」切换「新歌突出她的音色」。内置配方默认开启。有声音索引时将检索权重提到至少 0.75，同时不把原唱和声混回成品。分轨仍保留。关闭后使用原配方的检索权重和和声。手动配方可以在配置文件设置 `voiceFocus`。
- 已有歌曲可以在「修音」里切换「突出她的音色」，框选一句按空格试听，再用「歌库里的版本」对比。点击「保存这首」会用已有的干声和这首歌原来的模型重新演唱。没有干声的老歌需要重学。RVC 会沿用音源的咬字和节奏，强化检索有时会让辅音发闷。若合成高音听起来仍像原唱，可先试降一两个半音，注意低音是否变沙。
- 歌库支持按歌名、UP 主、文件夹名和 MP3 文件名搜索。新学的歌曲还可按原视频标题搜索。搜索翻唱时可粘贴含歌手的完整标题，或粘贴 BV 号和分 P 链接。
- 学成后自动按歌名和来源整理文件夹，成品以「翻唱成品.mp3」结尾。打开「歌曲与分轨说明.txt」可查看主唱、和声、干声等文件的用途。未完成的任务沿用 BV 目录，供重试时继续使用。旧歌不会在扫描时被自动改名。
- 文件夹和成品可改成中文名，保留 `song.json` 和原有的 `edit/`。插件优先读 `mix.mp3`，没有时读取目录内唯一的 MP3。若有多个 MP3，请将成品命名为 `mix.mp3`。回到歌库或切回窗口会刷新。修音保存和重学沿用当前文件名，渲染期间请勿改名。

### 高音和分轨

建议先用「推荐」配方重学一首有问题的歌，保留自动定调和修音高。更新插件不会改写已学好的歌。重学会替换该曲的手动修音，想保留修改可以先备份该曲目录。

- 自动定调仍按默认声音的实测音域估算。全曲参与打分，额外考虑最难唱的 2% 持续音。若低于 A#3 的音超过 15%，继续降调的代价会增加。手动指定的调号始终优先。换音色后可用修音页试听并调整。
- 自动修音会核对两侧音高和干声波形，只对符合条件的 10–60 毫秒高八度尖峰降八度。修音页保留原始测量。快速配方跳过拆和声和这一步修音。
- 开启「新歌突出她的音色」和自动定调后，高音区会在相近风险的候选中优先贴近目标音域，最多比原先额外调整 3 个半音。默认参照值为 351 Hz，手动配方可用 `voiceTargetHz` 指定。实际音色仍受模型、原唱咬字与演唱方式影响。
- 主唱连续掉量且前后存在主唱时，优先按相邻声段的左右声道比例补回主唱，保留两侧和声。声像不明确时沿用整轨补漏。同位置合唱仍可能混入主唱。可在修音页切换主唱、和声和干声试听。
- 推荐配方可勾选「精细分离主唱和和声」，在主唱拆分时多次推理取平均。该步骤更耗时，默认关闭。已生成的歌曲需要重学才会重新分离。
- 内置 BS-RoFormer 每次处理一块。单输出拆主唱模型的和声由人声减去主唱得到。歌曲目录的 `song.json` 中，`leadRescue.spans` 记录恢复区间（秒），`residualBack` 标记相减生成的和声。

## 📜 第三方和许可证

- **插件本身**：[MIT](LICENSE)。
- **`engine/`**：两个项目的推理代码，都是 MIT，见 [`engine/NOTICE.md`](engine/NOTICE.md)：
  - [Applio](https://github.com/IAHispano/Applio)：RVC 推理。
  - [Music-Source-Separation-Training](https://github.com/ZFTurbo/Music-Source-Separation-Training)：人声分离。
- **模型**：各有各的许可证，写在 `assets/catalog.json` 和学歌设置的模型货架里。
- **B 站的音频**：学出来的歌只给你自己听，不要拿去商用或二次发布。

## 🛠️ 开发

```bash
npm install
node build.mjs     # 构建
npm test           # 测试
# 以下命令用装有 engine/requirements.txt 依赖的学歌环境运行
python -m unittest discover -s tests -v
```

宿主端接口见 `src/index.ts` 开头的注释。

<div align="center">
<br>
<sub>想听她唱歌？晚上来 <a href="https://live.bilibili.com/26835777">B 站直播间</a> 点歌 🐟</sub>
</div>
