<p align="center">
  <img src="./docs/singinglab.svg" width="100%" alt="SingingLab · NeimuyukiYo 个人维护版，DeepSeek Harness 的本地 RVC 翻唱插件">
</p>

<p align="center">
  <a href="https://github.com/19230312290/dsh-singinglab/releases/tag/v0.0.3-local.10"><b>下载插件</b></a> ·
  <a href="./docs/guide.md">安装指南</a> ·
  <a href="./docs/vocal-editor.md">逐句修音</a> ·
  <a href="./docs/first-snow.csv">分唱表</a>
</p>

# SingingLab · 让不同的声音接唱同一首歌

SingingLab 是一款 **DeepSeek Harness 本地翻唱插件**。你可以从 B 站选择音源，用自己的 RVC 模型翻唱，逐句修音，再配上同步歌词和 MV。

我是 [NeimuyukiYo](https://github.com/19230312290)。做五人清唱时，我碰到两个问题。轻声回应几乎听不见，几个人一起唱时，又很难分清谁是谁。最想单独听一遍的，往往就是换人的那一句。

所以我把修音页做成了现在的样子。**点一句，看到谁在唱，单独听清这一句，再放回整首里听。**

## 先选你要用的版本

| 想做什么 | 从这里开始 |
| --- | --- |
| 安装后直接点歌、切换角色版本、按句调音、配歌词和 MV | [下载 local.10 桌面安装包](https://github.com/19230312290/dsh-singinglab/releases/download/v0.0.3-local.10/dsh-singinglab-0.0.3-local.10.tgz) · [首次使用](./docs/guide.md) |
| 把几句交给另一个角色，单独处理弱字、闷哑和齿音 | [查看 local.11 源码](https://github.com/19230312290/dsh-singinglab/tree/main) · [构建与试用](./docs/vocal-editor.md) |

**源码和安装包有版本差异。** 主线源码已包含 local.11 的逐句换唱和人声检查器。当前公开桌面包仍为 local.10，需要新版功能请按上面的指南从源码构建。两版共用插件标识和数据目录，切换前请备份歌库与设置。

## 四句台词，两个人接唱

![专业修音演示，顶部按时间对应小雪和青岚的台词，右侧只调整第一句的人声](./docs/phrase-editor.png)

*开发版界面实截，使用原创示例《初雪来信》和模拟的音高、波形数据。小雪和青岚是演示用的角色名。*

| 时间 | 主唱 | 台词 | 这一句怎么处理 |
| --- | --- | --- | --- |
| 0.55–2.90 秒 | 小雪 | 车站的钟慢了半拍 | 先听清「慢」的字头，尝试轻检索与去闷哑 |
| 3.10–5.20 秒 | 青岚 | 你把手伸出窗外 | 保持原参数，听两人交接的音量差 |
| 5.40–7.95 秒 | 小雪 | 说掌心接住了冬天 | 只给这一句加 1 dB，轻托弱字 |
| 8.20–10.65 秒 | 青岚 | 等我回头只剩一滴水 | 单独收一点齿音，再听整段 |

[打开可导入的 CSV](./docs/first-snow.csv) · [看懂每一列和每个滑杆](./docs/vocal-editor.md)

在「专业修音」里双击时间线上的台词，先独听角色声，再用 **A 歌库版 / B 修后** 比较同一段混音。底部蓝框拖中间平移，拖两端缩放。每个时刻只分配一位主唱，目前支持轮唱，不会自动生成多声部合唱。

## 同一首歌，保留几种唱法

「歌名 → 翻唱来源 → 角色版本」是歌库的三层结构。想比较不同角色唱同一句时，可以从同一来源新学角色，保留原来的成品、歌词和修音记录。只想换一张画面，也可以单独给这个版本配图、导入本地 MV 或选择 B 站分 P。

<table>
  <tr>
    <td width="50%"><img src="./docs/player-day.jpg" alt="内置日间播放器，窗前显示同步歌词"></td>
    <td width="50%"><img src="./docs/player-night.jpg" alt="内置夜间播放器，雨夜海面与播放卡片"></td>
  </tr>
  <tr><td align="center">日间 · 跟着歌词定位</td><td align="center">夜间 · 保留喜欢的画面</td></tr>
</table>

- **第一次用**　从「学歌设置 → 一键准备」开始，再导入有权使用的 RVC 声音模型。[安装、选模型与学第一首歌](./docs/guide.md#start)
- **已经有歌库**　先分清新学、重学和保存的区别。[版本管理与备份](./docs/guide.md#versions)
- **遇到问题**　[高音、分轨与播放排查](./docs/guide.md#trouble) · [查看本分支的更新记录](https://github.com/19230312290/dsh-singinglab/commits/main/)

## 参与维护

[从第一次改动开始](./docs/maintenance.md) · [版本记录](./CHANGELOG.md) · [自动检查](https://github.com/19230312290/dsh-singinglab/actions)

## 项目来源

由 [NeimuyukiYo](https://github.com/19230312290) 维护这个分支。感谢 [luckui/dsh-singinglab](https://github.com/luckui/dsh-singinglab) 提供原始插件、播放器场景和学歌流程。插件沿用 [MIT 许可](./LICENSE)，推理引擎和模型来源分别见 [第三方声明](./engine/NOTICE.md) 与 [模型目录](./assets/catalog.json)。

仓库不附带歌库、角色模型或翻唱成品。请使用已获许可的声音、歌曲和画面，分享作品前确认各项素材的使用范围。
