<p align="center">
  <img src="./docs/singinglab.svg" width="100%" alt="SingingLab · NeimuyukiYo 个人维护版，DeepSeek Harness 的本地 RVC 翻唱插件">
</p>

<p align="center">
  <a href="./docs/guide.md#start"><b>首次使用</b></a> ·
  <a href="./docs/vocal-editor.md">逐句换唱</a> ·
  <a href="./docs/collections.md">整理歌库</a> ·
  <a href="./docs/first-snow.csv">分唱表</a> ·
  <a href="https://github.com/19230312290/dsh-singinglab/releases/tag/v0.0.3-local.17">下载插件</a>
</p>

# 下一句，谁来接？

**SingingLab** 是 **DeepSeek Harness** 的本地翻唱插件。选一段有权使用的音频，导入自己的 RVC 声音模型，就能让不同角色轮流接唱。

这是 [luckui/dsh-singinglab](https://github.com/luckui/dsh-singinglab) 的个人维护分支，沿用 [MIT 许可](./LICENSE)。原版已有 B 站学歌、自动定调、修音和播放器。这个分支增加了本地 MP4 选轨、同曲多角色版本和逐句换唱。

**[下载 local.17 桌面安装包](https://github.com/19230312290/dsh-singinglab/releases/download/v0.0.3-local.17/dsh-singinglab-0.0.3-local.17.tgz)**　·　[安装和升级](./docs/guide.md#start)　·　[本版更新](./CHANGELOG.md)　·　[GitHub Packages](https://github.com/users/19230312290/packages/npm/package/dsh-singinglab)

> **装过原版？** 两个仓库共用 `dsh-singinglab` 标识和默认歌库。请先[备份歌库和设置](./docs/guide.md#versions)，保留旧安装包，再选择其中一个版本安装。直接按包名安装可能得到原版。

1. 在 Windows 的 DSH NEXT 打开「插件管理 → 安装插件」，填入上方 `.tgz` 的下载链接。如果连接超时，先下载到固定目录，再填完整文件路径。
2. 等当前任务结束，退出并重开 DSH NEXT。打开「唱歌 → 学歌设置 → 一键准备」。首次准备需要联网下载运行环境和所选模型。建议使用 NVIDIA 显卡，使用 CPU 会慢得多。
3. 导入有权使用且来源可信的 RVC 角色模型（`.pth`，可选配套 `.index`）。安装包不含角色模型、歌曲或示例歌库。请在可信的本地环境使用。

## 从歌库选一版，听完再修

下面是 **local.17** 的实际界面。点开《花》，选一个翻唱来源，就能在新海天、九条都和如月结那的版本之间切换。选择「新学角色」会保留已有版本。修音时可以只试调一小段，听过再决定是否保存。

<table>
  <tr>
    <td width="50%"><img src="./screenshots/01-library.png" alt="歌库中 13 首歌按歌名归组，共有 24 个演唱版本"></td>
    <td width="50%"><img src="./screenshots/02-versions.png" alt="花的同一清唱来源下有三个角色版本，可继续新学角色"></td>
  </tr>
  <tr><td align="center">按歌名找歌</td><td align="center">选一个角色版本</td></tr>
  <tr>
    <td><img src="./screenshots/03-player.png" alt="花的播放卡片与灯塔背景，可从卡片进入换声"></td>
    <td><img src="./screenshots/04-tune.png" alt="简单修音中选定第四个人声片段，比较调整前后的音高"></td>
  </tr>
  <tr><td align="center">从播放页点「换声」</td><td align="center">只调整选中的人声片段</td></tr>
</table>

截图取自维护者的本地歌库，使用示例背景。封面及相关作品归各自权利人所有。桌面安装包对应 [local.17 发布页](https://github.com/19230312290/dsh-singinglab/releases/tag/v0.0.3-local.17)，仓库里的独立多人工作室实验不包含在这个版本中。

**小雪**唱完「车站的钟慢了半拍」，**青岚**接一句「你把手伸出窗外」。话筒回到小雪手里时，再帮她把唱得轻的字托起来。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="./.github/media/first-snow.png">
  <img src="./.github/media/first-snow.gif" width="100%" alt="《初雪来信》逐句换唱演示。选中第二句，把选段角色从小雪换成青岚，再选中第三句，将小雪的弱字从 0% 调到 45%。">
</picture>

*《初雪来信》 · [逐句换唱教程](./docs/vocal-editor.md) · [静态图](./.github/media/first-snow.png)*<br>
*动图录自专业修音界面。台词为原创示例，角色名、波形和音高均为演示数据。*

## 第一首歌怎么学

打开「唱歌 → 学新歌」，选一种来源。第一次使用，先点齿轮「学歌设置」准备环境、导入角色。引导可以跳过，以后还能重看。

| 手上有什么 | 接下来怎么做 |
| --- | --- |
| 本地 MP4 | 拖入文件，有多条音轨时先试听再选。只提取声音，画面不会自动设为 MV。 |
| B 站视频链接或 BV 号 | 直接粘贴到歌库搜索框。多集视频可以核对分 P、标题和时长，再改选要学的一集。 |
| 只记得歌名 | 在搜索框输入关键词并按回车。没找到时点「去 B 站网页搜」。若内嵌页不可用，可以复制视频地址回来。 |

确认入库歌名和角色后点「开始学歌」。想试试动图里的接唱，打开[示例分唱表](./docs/first-snow.csv)，换成自己的角色名、时间和歌词，在「专业修音 → 台词」里导入。

## 换人的那一秒，值得多听一遍

我是 [NeimuyukiYo](https://github.com/19230312290)。做五人清唱时，最让我头疼的是那句轻声的回应。混在一起，几乎听不见。等到五个人都开口了，又分不清谁是谁。

现在我会把换人的那一小段单独拎出来听。拿上面的四句试试。

1. **先听一个人。** 双击「你把手伸出窗外」，只听青岚的角色声。想知道字头是不是原来就轻，点「原人声」对照。
2. **再听两个人交接。** 在音符区空白处拖出一段，框住第二句的尾巴和第三句的开头，按 <kbd>L</kbd> 开启循环，按空格播放。
3. **只改小雪这一句。** 选中「说掌心接住了冬天」，调一调「弱字」。用 **A 歌库版 / B 修后** 比较同一段混音，听满意再保存。

每个时刻只有一位主唱，适合轮流接唱。多人同时唱的和声需要另外编排。[查看完整编辑器和参数说明 →](./docs/vocal-editor.md)

## 把要练的歌放在一起

可以把同一首歌放进「日语歌」和「待修音」两个文件夹。点封面上的爱心收藏，点「···」改歌名或整理版本。选好文件夹，拖出想听的顺序，再点「顺序播放」或「随机播放」，队列就只取这个文件夹里的歌。

歌曲和演唱版本能分别改名，原名也能搜到。点某个角色旁的「定位文件」，可以在 Windows 资源管理器里选中这一版的成品。

删除文件夹会保留歌曲。角色行的「删除此版本」只移走这一版，歌曲卡片的「删除歌曲」会移走整首歌的全部版本。两种操作都需要确认，可在歌库点「撤销上次删除」。原文件保留在磁盘上。[看歌库整理步骤和备份方法 →](./docs/collections.md)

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

点横幅的「进入播放页」只打开页面。原来暂停的歌会停在原处，正在播放的歌会接着唱。

如果你有本机 Wallpaper Engine 订阅，点首页右上角的「场景设置」换横幅，或从播放卡片的「画面 → 场景设置」换播放页背景。两处可以共用一张壁纸，分别调整人物位置。共用时切页会接着播放，换不同壁纸时会先显示预览或保留上一幅画面。播放 MV 时，壁纸会让出画面。

没有安装 Wallpaper Engine 也能照常用原来的白天和雨夜。视频、实时场景和本地网页的支持范围各有不同，依赖第三方脚本的网页会尝试备用视频或预览图。[查看设置方法与兼容范围 →](./docs/wallpapers.md)

## 项目与维护

需要在项目中集成时，使用 GitHub Packages 上的 `@19230312290/dsh-singinglab@0.0.3-local.17`。[配置 npm 注册表](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry)。它与桌面包共用插件标识和歌库，只安装其中一个。

[维护手册](./docs/maintenance.md) · [自动检查](https://github.com/19230312290/dsh-singinglab/actions) · [最近的改动](https://github.com/19230312290/dsh-singinglab/commits/main/)

这个分支由 [NeimuyukiYo](https://github.com/19230312290) 维护。感谢 [luckui/dsh-singinglab](https://github.com/luckui/dsh-singinglab) 提供原始插件、播放器场景和学歌流程。插件沿用 [MIT 许可](./LICENSE)，推理引擎和模型来源分别见 [第三方声明](./engine/NOTICE.md) 与 [模型目录](./assets/catalog.json)。[壁纸组件许可](./docs/wallpaper-licenses.md) 单独列出。

仓库不附带歌库、角色模型或翻唱成品。请使用已获许可的声音、歌曲和画面，分享作品前确认各项素材的使用范围。
