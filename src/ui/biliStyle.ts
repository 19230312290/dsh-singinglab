export const biliStyle = `
.sl-bili-surface { position: absolute; inset: 0; pointer-events: none; }
.sl-bili-surface webview { display: flex; width: 100%; height: 100%; pointer-events: none; }
.sl-bili-surface:not([data-ready])::after { content: "正在载入 MV…"; position: absolute; left: 50%; top: 65%;
  transform: translateX(-50%); background: #142443dd; border-radius: 18px; padding: 6px 14px; color: white; font-size: 13px; }
.sl-bili-main { --sl-controls: 86px; }
.sl-root .sl-bili-main > .sl-mv-toggle { inset: var(--sl-controls) 0; height: auto; }
.sl-bili-actions, .sl-bili-foot, .sl-bili-copy { position: absolute; z-index: 2; color: white; font-size: 13px; }
.sl-bili-actions { top: 16px; right: 20px; display: flex; align-items: stretch; height: 64px; padding: 3px;
  border-radius: 20px; border: 1px solid #ffffff30; background: #0e172bdd; backdrop-filter: blur(12px); }
.sl-bili-actions button { width: 65px; border-radius: 16px; display: grid; justify-items: center;
  align-content: center; gap: 4px; font-size: 12px; white-space: nowrap; }
.sl-bili-foot { inset: auto 0 0; height: var(--sl-controls);
  background: linear-gradient(0deg, #070b15f2 0%, #070b1590 72%, transparent); }
.sl-bili-foot .sl-progress { position: absolute; inset: 0 16px auto; margin: 0; }
.sl-bili-foot .sl-bar { --rail: #ffffff45; }
.sl-bili-foot .sl-times { margin: 18px 0 0 48px; color: white; display: flex; gap: 5px; justify-content: flex-start;
  font-size: 13px; pointer-events: none; }
.sl-bili-foot .sl-times span + span::before { content: "/"; margin-right: 5px; opacity: .6; }
.sl-bili-foot button { display: inline-flex; justify-content: center; align-items: center; height: 38px; gap: 7px;
  border-radius: 20px; padding: 0 15px; white-space: nowrap; }
.sl-bili-foot .sl-bili-play { position: absolute; left: 16px; bottom: 20px; width: 40px; padding: 0; }
.sl-bili-dm { position: absolute; bottom: 18px; left: 50%; transform: translateX(-50%); display: flex; gap: 6px;
  align-items: center; background: #101a30e0; padding: 3px; border-radius: 24px; border: 1px solid #ffffff38; }
.sl-bili-foot .sl-bili-send { min-width: 134px; background: #325c98; }
.sl-bili-dm button[aria-pressed=true] { color: #a6dcff; }
.sl-bili-actions button:hover, .sl-bili-foot button:hover, .sl-bili-copy button:hover { background: #4872ac; }
.sl-bili-main button:focus-visible { outline: 2px solid #96d6ff; outline-offset: -2px; }
.sl-bili-copy { top: 88px; right: 16px; display: flex; align-items: center; gap: 12px; border-radius: 14px; background: #172545;
  padding: 12px; max-width: calc(100% - 32px); }
.sl-bili-copy input { display: block; width: min(55cqw, 400px); margin-top: 5px; }
.sl-bili-copy button { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 15px; }
.sl-bili-main:has(>iframe) { --sl-controls: 120px; }
/* 旧宿主的嵌入页不允许单独控制工具栏。边缘点击不应落入暂停区。 */
.sl-bili-main:has(>iframe)::before { content: ""; position: absolute; inset: 0 0 auto; height: 110px; background: #090e19; }
.sl-bili-main:has(>iframe) .sl-bili-foot { background: #090e19; }
.sl-bili-main:has(>iframe) .sl-bili-foot .sl-progress { top: 34px; }
.sl-custom.sl-bili-main .sl-custom-text { top: max(12%, 88px); }
.sl-now:has(.sl-bili-main) .sl-card { --sl-extra-bottom: 82px; --sl-extra-top: 20px;
  bottom: 92px; max-height: calc(100% - 176px); }
.sl-now:has(.sl-bili-main) .sl-expand { left: 164px; right: auto; }
.sl-now:has(.sl-bili-main) .sl-quickpause { display: none; }
.sl-root.sl-view-now:has(.sl-bili-main) .sl-overlay { left: 260px; right: 310px; }
.sl-bili-actions, .sl-bili-foot > * { transition: opacity .25s; }
.sl-now.is-idle .sl-bili-main:has(.sl-bili-surface) .sl-bili-actions:not(:hover,:focus-within),
.sl-now.is-idle .sl-bili-main:has(.sl-bili-surface) .sl-bili-foot:not(:hover,:focus-within) > :not(.sl-bili-play) { opacity: 0; }
.sl-now.is-idle .sl-bili-main:has(.sl-bili-surface) .sl-bili-foot:not(:hover,:focus-within) { background: none; }
.sl-now.is-idle .sl-bili-main .sl-bili-play { background: #101a30a8; }
@container (max-width: 980px) {
  /* 卡片高约 288px。把播放提示放在顶栏与卡片之间，避免小窗中点到卡片。 */
  .sl-now:has(.sl-card):not(.is-list) .sl-bili-main .sl-mv-indicator {
    position: absolute; top: clamp(26px, calc(50% - 147px), 50%); transform: translateY(-50%); width: 52px; height: 52px;
  }
  .sl-root.sl-view-now:has(.sl-bili-main) .sl-overlay { left: 18px; right: auto; top: 66px; }
  .sl-now:has(.sl-bili-main):has(.sl-expand) .sl-expand { left: 164px; }
}
@container (max-width: 580px) {
  .sl-bili-actions { height: 51px; top: 12px; right: 9px; border-radius: 16px; }
  .sl-bili-actions button { width: clamp(39px, 10cqw, 55px); gap: 2px; font-size: 11px; border-radius: 12px; }
  .sl-bili-actions button svg { width: 17px; height: 17px; }
  .sl-bili-main .sl-mv-tools { left: 54px; height: 36px; top: 18px; font-size: 12px; }
  .sl-bili-main .sl-mv-tools button { padding-inline: 6px; }
  .sl-now:has(.sl-bili-main) > .sl-back:not(.sl-expand) { left: 9px; }
  .sl-now:has(.sl-bili-main):has(.sl-expand) .sl-expand { left: auto; top: 67px; right: 10px; }
  .sl-bili-main .sl-bili-foot .sl-times { margin-left: 32px; font-size: 11px; gap: 2px; }
  .sl-bili-foot .sl-bili-play { left: 6px; }
  .sl-bili-dm { left: auto; right: 12px; transform: none; }
  .sl-bili-foot .sl-bili-send { min-width: 0; }
  .sl-bili-foot .sl-bili-dm button { font-size: 12px; padding-inline: 10px; }
  .sl-root.sl-view-now:has(.sl-bili-main) .sl-pill { max-width: calc(100cqw - 120px); }
}
`;
