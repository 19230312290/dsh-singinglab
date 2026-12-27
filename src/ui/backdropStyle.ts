/** 画面设置专用，避免影响播放器和宿主控件。 */
export const backdropStyle = `
.sl-root .sl-display-dialog {
  width: min(502px, calc(100vw - 24px)); max-height: calc(100dvh - 24px);
  padding: 16px clamp(14px, 4vw, 22px) 20px; overscroll-behavior: contain; scrollbar-width: thin;
  --visual-link: #235cb6; --visual-line: #81a1ce45;
}
.sl-root.sl-theme-night .sl-display-dialog { --visual-link: #9dceff; }
.sl-display-dialog fieldset { margin: 0; padding: 0; border: 0; min-width: 0; }
.sl-display-dialog :focus-visible { outline: 2px solid var(--sky); outline-offset: 2px; }
.sl-visual-head, .sl-visual-line, .sl-visual-row, .sl-visual-timing { display: flex; align-items: center; gap: 10px; }
.sl-visual-head .sl-modal-title { margin: 0; }
.sl-visual-head span { color: var(--visual-link); font-size: 12px; }
.sl-visual-head .sl-ctl { margin-left: auto; width: 32px; height: 32px; }
.sl-visual-title, .sl-visual-line span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--ink-2); font-size: 13px; }
.sl-display-dialog .sl-seg { margin: 12px 0; }
.sl-display-dialog .sl-seg button { white-space: nowrap; }
.sl-visual-frame { position: relative; border-radius: 16px; overflow: hidden; isolation: isolate;
  height: clamp(145px, min(46vw, 30vh), 235px); display: grid; place-items: center; background: #070a12; color: #fff; }
.sl-visual-frame > :is(img, video, iframe), .sl-visual-over, .sl-visual-drop, .sl-visual-poster {
  position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; border: none;
}
.sl-visual-frame .sl-visual-lyrics { left: 6%; top: 10%; width: 72%; height: 55%; pointer-events: none; }
.sl-visual-frame .sl-visual-lyrics .sl-line { font-size: 13px; }
.sl-visual-frame .sl-visual-lyrics .sl-lyrics-track { padding-inline: 10px; }
.sl-visual-drop, .sl-visual-poster, .sl-visual-over {
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 7px;
  text-align: center; padding: 12px 20px; font-size: 13px;
}
.sl-visual-frame:has(.sl-visual-drop) { background: #83a8e511; }
.sl-visual-frame .sl-visual-drop {
  color: var(--visual-link); border: 1px dashed var(--sky); border-radius: inherit; outline-offset: -4px;
}
.sl-visual-drop:hover { background: #79aeff1f; }
.sl-visual-drop strong, .sl-visual-poster strong { font-size: 16px; }
.sl-visual-poster { isolation: isolate; background: radial-gradient(ellipse at top right, #726aaa, transparent 76%), linear-gradient(135deg, #17264b, #305b92); }
.sl-visual-poster::before { content: ''; position: absolute; z-index: -1; width: 73%; aspect-ratio: 1; top: -35%; right: -27%;
  background: repeating-radial-gradient(circle, transparent 0 3px, #cedfff26 4px 5px); border-radius: 50%; }
.sl-visual-poster strong { line-height: 1.5; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.sl-visual-poster span { color: #deebff; }
.sl-visual-poster button, .sl-visual-frame .sl-visual-play {
  display: inline-flex; align-items: center; gap: 6px; font-weight: 600; border-radius: 999px;
  background: #f6f9ff; color: #192f62; padding: 7px 14px; font-size: 13px; margin-top: 4px;
}
.sl-visual-poster button:hover, .sl-visual-frame .sl-visual-play:hover { background: #d4e6ff; }
.sl-visual-frame .sl-visual-play { position: absolute; right: 10px; bottom: 10px; }
.sl-visual-over { background: #123361e8; pointer-events: none; font-weight: 600; font-size: 16px; }
.sl-visual-line { margin: 10px 0 6px; justify-content: space-between; }
.sl-visual-line button { flex: none; color: var(--visual-link); font-size: 13px; padding: 4px 0; }
.sl-visual-line button:hover { text-decoration: underline; }
.sl-visual-line input { min-width: 0; font-size: 13px; user-select: text; }
.sl-visual-line input::placeholder { color: var(--ink-2); }
.sl-visual-row { justify-content: space-between; gap: 6px; border-top: 1px solid var(--visual-line);
  margin-top: 10px; padding-top: 10px; flex-wrap: wrap; }
.sl-visual-row > div > span, .sl-visual-row small { display: block; color: var(--ink-2); font-size: 12px; }
.sl-visual-row .sl-seg { margin: 0; }
.sl-visual-row .sl-seg button { padding-inline: 12px; height: 32px; }
.sl-visual-timing { gap: 6px; font-variant-numeric: tabular-nums; margin-left: auto; }
.sl-visual-timing input[type=number] { width: 68px; text-align: center; padding: 5px 3px; }
.sl-visual-timing button { background: #83a8e520; color: var(--visual-link); border-radius: 10px; font-size: 13px; padding: 6px 9px; }
.sl-visual-timing button:enabled:hover { background: #83a8e53d; }
.sl-visual-toggle { cursor: pointer; min-height: 40px; flex-wrap: nowrap; }
.sl-visual-toggle input[type=checkbox] { appearance: none; flex: none; position: relative; width: 40px; height: 23px;
  border-radius: 40px; padding: 0; margin: 0; background: #768bac; border: 0; cursor: pointer; }
.sl-visual-toggle input:checked { background: #367be7; }
.sl-visual-toggle input::before { content: ''; position: absolute; left: 3px; top: 3px; width: 17px; height: 17px; border-radius: 50%; background: white; }
.sl-visual-toggle input:checked::before { left: 20px; }
.sl-display-dialog [role=alert] { margin-top: 8px; font-size: 13px; color: #a62235; }
.sl-theme-night .sl-display-dialog [role=alert] { color: #ffa5ac; }
.sl-display-dialog .sl-btn { height: 38px; padding-inline: 15px; }
@media (max-width: 390px) {
  .sl-visual-line { flex-wrap: wrap; gap: 4px; }
  .sl-visual-row .sl-seg button, .sl-visual-timing button { padding-inline: 6px; }
  .sl-display-dialog .sl-seg button { font-size: 12px; }
}
`;
