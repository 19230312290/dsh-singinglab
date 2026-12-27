import React, { useState, useSyncExternalStore } from 'react';
import { getEngine } from './engine';
import { interactionUrl, type SceneMedia } from './media';
import { BiliInteraction, type InteractionAction } from './BiliInteraction';
import { Progress } from './Progress';
import { Icon } from './icons';

interface Props {
  media: SceneMedia;
  disabled: boolean;
  toggleDanmaku: () => void;
}

/** 互动控件与中央开关键为兄弟节点。点击间隙、Tab 或空格均不触发背景播放。 */
export function BiliTools({ media, disabled, toggleDanmaku }: Props) {
  const engine = getEngine();
  const playing = useSyncExternalStore(engine.subscribe, () => engine.state.playing);
  const [panel, setPanel] = useState<{ action: InteractionAction; url: string } | null>(null);
  const [link, setLink] = useState('');
  const address = () => interactionUrl(media.name, engine.time + media.offset);
  const open = (action: InteractionAction) => {
    const url = address();
    if (url) setPanel({ action, url: url + (action === '评论' ? '#reply' : '') });
  };
  const share = async () => {
    const url = address();
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      engine.notify('已复制 B 站视频链接，包含当前播放时间');
    } catch { setLink(url); }
  };
  return <>
    <div className="sl-mv-tools">
      <button title="打开 B 站原视频，翻唱继续播放" onClick={() => open('B 站互动')}>B 站互动</button>
    </div>
    <div className="sl-bili-actions" role="group" aria-label="原视频互动">
      <button title="在原视频页确认点赞" onClick={() => open('去点赞')}>
        <Icon name="thumb" size={20} />去点赞
      </button>
      <button title="在 B 站查看或发表评论" onClick={() => open('评论')}>
        <Icon name="comment" size={20} />评论
      </button>
      <button title="复制带当前时间的原视频链接" onClick={() => void share()}>
        <Icon name="share" size={20} />分享
      </button>
      <button title="在 B 站原视频页关注、收藏或投币" onClick={() => open('更多')}>
        <Icon name="more" size={20} />更多
      </button>
    </div>
    <div className="sl-bili-foot">
      <Progress label="MV 进度" />
      <button className="sl-bili-play" aria-label={playing ? '暂停翻唱' : '播放翻唱'} onClick={() => engine.toggle()}>
        <Icon name={playing ? 'pause' : 'play'} />
      </button>
      <div className="sl-bili-dm">
        <button disabled={disabled} aria-pressed={!!media.danmaku} onClick={toggleDanmaku}>
          {media.danmaku ? '隐藏弹幕' : '显示弹幕'}
        </button>
        <button className="sl-bili-send" onClick={() => open('发弹幕')}>
          <Icon name="comment" size={16} />发弹幕
        </button>
      </div>
    </div>
    {link && <div className="sl-bili-copy">
      <label>复制视频链接<input aria-label="视频链接" readOnly autoFocus onFocus={e => e.target.select()} value={link} /></label>
      <button aria-label="关闭分享" onClick={() => setLink('')}><Icon name="close" size={16} /></button>
    </div>}
    {panel && <BiliInteraction {...panel} close={() => setPanel(null)} />}
  </>;
}
