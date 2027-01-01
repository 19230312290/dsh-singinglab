# 离线对比人声和伴奏

这个命令只往新目录导出文件。默认原样复制已有混音。日常学歌、修音和保存流程都不调用它。

## 先准备三份 WAV

在仓库根目录打开终端，使用 SingingLab 引擎的 Python 环境。需要 NumPy、SoundFile，开启混音还需要能运行带有 loudnorm 的 FFmpeg。

- `original.wav` 是现有混音，用来和新结果比较。
- `voice.wav` 是准备好的独立人声。
- `backing.wav` 是已经移好调的伴奏。如需保留和声，请先把和声放进伴奏。

三份文件应从同一时间开始，采样率和采样点数也要相同。只支持单声道或立体声的无损 PCM、浮点 WAV。工具会对照参考混音检查波形偏移，不自动移调、移动、裁剪或补齐。

## 先确认关闭时原样输出

```sh
python assets/sing/offline_mix.py original.wav bypass
```

`bypass/mix.wav` 和原件逐字节一致。关闭时无需分轨和 FFmpeg。

## 尝试把人声往前提一点

```sh
python assets/sing/offline_mix.py original.wav take1 --enable --voice voice.wav --backing backing.wav --voice-db 1 --backing-db -1 --ceiling-dbtp -1.5
```

人声和伴奏各自的增益默认 0 dB，可设为 −60 至 +24 dB。这个例子把人声提高 1 dB，伴奏降低 1 dB。新混音只用这两轨相加，单声道人声在左右两边等量播放。原混音只做对照，不参与叠加。

峰值上限默认 −1.5 dBTP，可设为 −24 至 −0.1。工具比较采样峰值和 FFmpeg 测到的真峰值，留出 0.02 dB 的舍入余量。有超出上限的风险时，整首左右声道一起调低相同幅度。导出后再次测量。这样能保留强弱起伏，代价是个别特别响的瞬间可能让整首歌变轻。

- `take1/before.wav` 保留原混音。`take1/mix.wav` 是新混音，使用 32 位浮点 WAV。
- `take1/voice.wav` 和 `take1/backing.wav` 是输入副本。
- `take1/config.json` 保存启用状态、两轨增益和峰值上限。
- `take1/report.json` 记录处理耗时、长度、声道、满幅采样数、整体衰减和处理前后的响度、峰值。满幅采样数按绝对值达到 1 统计。极短或很轻的片段可能没有可测的综合响度，显示为空。

试听时看报告里 `before.lufs` 和 `after.lufs` 的差，把更响的那份按差值调低再比较。避免把音量增加当成更清晰。

## 按原配置再次导出

```sh
python assets/sing/offline_mix.py take1/before.wav take2 --voice take1/voice.wav --backing take1/backing.wav --config take1/config.json
```

配置中 `enabled` 为 true 会启用混音。读取配置时无需另加手动参数。换用同样的输入和工具版本即可复跑。若想回退，继续使用原来的文件即可。

**输出目录必须是新名字，父目录需要存在。** 遇到全静音、空文件、非有限值、分轨长度不一致、测量或写入失败时会报错，原件仍可继续使用。

## 等长也要检查对齐

用包含同一版人声和伴奏的混音作为参考。在源码目录先运行以下命令，不会写文件。

~~~bash
python assets/sing/track_alignment.py original.wav voice.wav backing.wav
~~~

启用离线混音时也会自动检查。发现明显错位或前后偏移不同会停止导出，并提示哪一轨早或晚。默认容差是 5 毫秒。希望检查不出时也停止，在混音命令中加上 --require-alignment。旧配置没有这一项时仍允许导出无法确认的输入，终端和报告会明确标记。

每个声道分别检查，最多抽取九处，每处最长三秒。用频谱相位比较分轨和原混音中的共同波形，寻找前后最多 250 毫秒的偏移。检查命令加 --json 可查看逐窗偏移采样数和搜索范围，正数表示当前分轨偏晚。加 --tolerance-ms 可调整单次检查的容差。检测成功返回 0，明显错位返回 1，输入不合法返回 2，无法确认返回 3。

短于半秒、持续单音、静音、背景太弱或参考曲来自另一次演唱，都可能无法确认。片段中没有抽到的局部错位也可能漏检。参考混音本身若已经错位，这种方法无法推断它原本应当怎么唱。请保留处理前的同源参考，尤其不要把有意改变节奏的另一个版本当成参考。
