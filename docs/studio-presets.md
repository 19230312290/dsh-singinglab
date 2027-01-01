# 为一位角色保存一套调音设置

先选一份已经唱好的人声 WAV。选角色只会填入一组建议数值，所有开关都留给你决定。这里不会加载声线模型或改变原曲音高。

在引擎的 Python 环境里，从项目根目录运行以下命令。系统需要能找到 FFmpeg。

```powershell
python assets/sing/studio_presets.py voice.wav take1 --role na --enable eq
python assets/sing/studio_presets.py voice.wav take2 --config take1/config.json
```

第一行给希亚试一点均衡。第二行用同样的设置从原人声再做一遍。每次换一个新目录，里面有 `voice.wav`、可编辑的 `config.json` 和记录处理结果的 `report.json`。导入预设会使用文件中的全部开关，不能再叠加命令行的角色和开关。

## 怎么选起点

| 角色 | 可以先试的调整 |
| --- | --- |
| neutral 通用 | 均衡保持平直。先听单个效果。 |
| yn 如月结那 | 轻加 0.5 dB 高频，压缩和混响都较轻。 |
| my 九条都 | 高频降 1 dB，中频加 0.5 dB。留意咬字有没有发闷。 |
| sr 新海天 | 略收 2.5 kHz 附近和高频，注意保留字头。 |
| hk 香坂春风 | 轻提中频，混响尾音较短。 |
| na 结城希亚 | 低频降 1 dB，轻提中频，换气只减 1.5 dB。 |
| kr 新海翔 | 低频减 0.5 dB，压缩比较低。 |
| to 西奥多·斯特拉托斯 | 高频先减 1.5 dB，注意齿音和清晰度。 |

以上数值用于开始对比。录音和唱法会影响效果，不能用它们判断电音或音色问题已经解决。想从零开始时选通用，不带 `--enable` 就会原样复制。

## 开关和伴奏

多个效果按换气 `breath`、均衡 `eq`、动态压缩 `compressor`、混响 `reverb` 的顺序处理。命令行启用换气会处理全部候选。只想减轻一口气，或想用同次演唱的音高轨保护字音，可以在[调音台](studio-panel.md#只减轻一口气)里扫描、试听并选择。单处或带保护的呼吸设置不会自动应用到下首歌，另存的预设会关闭呼吸并保留减轻量。

```powershell
python assets/sing/studio_presets.py voice.wav take3 --role hk --enable eq reverb --reference before.wav --backing backing.wav
```

同时指定同一版本的原混音和伴奏，才会额外输出 `mix.wav`。先核对原始三轨起点和局部时间。明显错位、不能确认、时长或采样率不同都会停止。通过后才处理人声，混响多出的时间仅在伴奏末尾补静音。

全关或所有步骤都原样返回时，直接复制原人声和原混音。实际处理时按人声和伴奏的现有电平相加，必要时整体降低音量，避免超峰。原混音中其他母带处理不会自动还原，对比时注意音量差。
