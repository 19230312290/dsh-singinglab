<p align="center">
  <img src="./docs/singinglab.svg" width="100%" alt="SingingLab · NeimuyukiYo 个人维护版，DeepSeek Harness 的本地 RVC 翻唱插件">
</p>

<p align="center">
  <a href="./docs/guide.md#start"><b>首次使用</b></a> ·
  <a href="./docs/vocal-editor.md">逐句换唱</a> ·
  <a href="./docs/collections.md">整理歌库（开发版）</a> ·
  <a href="./docs/first-snow.csv">分唱表</a> ·
  <a href="https://github.com/19230312290/dsh-singinglab/releases/tag/v0.0.3-local.10">下载插件</a>
</p>

# 下一句，谁来接？

**SingingLab** 是 **DeepSeek Harness** 的本地翻唱插件。用自己的 RVC 声音模型，像给剧本选角一样，给每句歌词挑主唱。

**小雪**唱完「车站的钟慢了半拍」，**青岚**接一句「你把手伸出窗外」。话筒回到小雪手里时，再帮她把唱得轻的字托起来。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="./.github/media/first-snow.png">
  <img src="./.github/media/first-snow.gif" width="100%" alt="《初雪来信》逐句换唱演示。选中第二句，把选段角色从小雪换成青岚，再选中第三句，将小雪的弱字从 0% 调到 45%。">
</picture>

*《初雪来信》 · [local.11 源码版](./docs/vocal-editor.md#build) · [静态图](./.github/media/first-snow.png)*<br>
*动图录自专业修音界面。台词为原创示例，角色名、波形和音高均为演示数据。*

## 想试试？选一个起点

- **先唱一首**　[下载 local.10 桌面安装包](https://github.com/19230312290/dsh-singinglab/releases/download/v0.0.3-local.10/dsh-singinglab-0.0.3-local.10.tgz) · [安装与选模型](./docs/guide.md#start)<br>
  从 B 站选歌，换个声音翻唱，跟着同步歌词听一遍，再配上喜欢的 MV。
- **像动图里那样接唱**　[构建 local.11 源码版](./docs/vocal-editor.md#build) · [打开示例分唱表](./docs/first-snow.csv)<br>
  把表里的小雪和青岚换成你声音库里的名字，按自己的歌调整时间和歌词，再到「专业修音 → 台词」导入。

> 公开安装包 local.10 还没有动图里的逐句换唱。两个版本共用歌库和设置，切换前请[先备份](./docs/guide.md#versions)。

## 换人的那一秒，值得多听一遍

我是 [NeimuyukiYo](https://github.com/19230312290)。做五人清唱时，最让我头疼的是那句轻声的回应。混在一起，几乎听不见。等到五个人都开口了，又分不清谁是谁。

现在我会把换人的那一小段单独拎出来听。拿上面的四句试试。

1. **先听一个人。** 双击「你把手伸出窗外」，只听青岚的角色声。想知道字头是不是原来就轻，点「原人声」对照。
2. **再听两个人交接。** 在音符区空白处拖出一段，框住第二句的尾巴和第三句的开头，按 <kbd>L</kbd> 开启循环，按空格播放。
3. **只改小雪这一句。** 选中「说掌心接住了冬天」，调一调「弱字」。用 **A 歌库版 / B 修后** 比较同一段混音，听满意再保存。

每个时刻只有一位主唱，适合轮流接唱。多人同时唱的和声需要另外编排。[查看完整编辑器和参数说明 →](./docs/vocal-editor.md)

## 把要练的歌放在一起

开发版可以把同一首歌放进「日语歌」和「待修音」两个文件夹。点封面上的爱心收藏，点「···」改歌名或整理版本。选好文件夹，拖出想听的顺序，再点「顺序播放」或「随机播放」，队列就只取这个文件夹里的歌。

歌曲和演唱版本能分别改名，原名也能搜到。删除文件夹会保留全部歌曲。公开安装包 local.10 暂无这些操作。[看歌库整理步骤和备份方法 →](./docs/collections.md)

## 同一首歌，留几种唱法

想听同一首歌由不同的人唱？从同一个音源新学一个角色版本，原来的成品、歌词和修音记录都能保留。每个版本还可以单独配图、导入本地 MV，或选择 B 站分 P。

<table>
  <tr>
    <td width="50%"><img src="./docs/player-day.jpg" alt="日间播放器，窗前显示同步歌词"></td>
    <td width="50%"><img src="./docs/player-night.jpg" alt="夜间播放器，雨夜海面与播放卡片"></td>
  </tr>
  <tr><td align="center">白天 · 跟着歌词找一句</td><td align="center">夜里 · 配着雨景听整首</td></tr>
</table>

[管理角色版本与备份](./docs/guide.md#versions) · [高音、分轨与播放排查](./docs/guide.md#trouble) · [版本记录](./CHANGELOG.md)

## 给歌库和播放器换一幅风景

开发版支持本机 Wallpaper Engine 订阅。点首页右上角的「场景设置」换横幅，或从播放卡片的「画面 → 场景设置」换播放页背景。两处可以共用一张壁纸，分别调整人物位置。共用时切页会接着播放，换不同壁纸时会先显示预览或保留上一幅画面。播放 MV 时，壁纸会让出画面。

没有安装 Wallpaper Engine 也能照常用原来的白天和雨夜。视频、实时场景和本地网页的支持范围各有不同，依赖第三方脚本的网页会尝试备用视频或预览图。公开安装包 local.10 暂无此入口。[查看设置方法与兼容范围 →](./docs/wallpapers.md)

## 项目与维护

[维护手册](./docs/maintenance.md) · [自动检查](https://github.com/19230312290/dsh-singinglab/actions) · [最近的改动](https://github.com/19230312290/dsh-singinglab/commits/main/)

这个分支由 [NeimuyukiYo](https://github.com/19230312290) 维护。感谢 [luckui/dsh-singinglab](https://github.com/luckui/dsh-singinglab) 提供原始插件、播放器场景和学歌流程。插件沿用 [MIT 许可](./LICENSE)，推理引擎和模型来源分别见 [第三方声明](./engine/NOTICE.md) 与 [模型目录](./assets/catalog.json)。

仓库不附带歌库、角色模型或翻唱成品。请使用已获许可的声音、歌曲和画面，分享作品前确认各项素材的使用范围。
