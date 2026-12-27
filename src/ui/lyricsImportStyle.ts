export const lyricsImportStyle = `
.sl-root .sl-lyrics-add {
  display: block; margin-top: 16px; padding: 9px 16px; border: 1px solid #fff9; border-radius: 99px;
  background: rgba(12,42,92,.38); color: white; font-size: 14px; font-weight: 600; backdrop-filter: blur(12px);
}
.sl-root .sl-lyrics-add:hover { background: rgba(12,42,92,.58); }
.sl-root .sl-lyric-dialog {
  --lyric-link: #235cb6; --lyric-line: #81a1ce59; --lyric-field: #fff;
  margin: auto; border: none; width: min(520px, calc(100vw - 24px)); max-height: calc(100dvh - 24px);
  padding: 18px clamp(14px, 4vw, 22px) 20px; overscroll-behavior: contain; color: var(--ink); font: inherit;
  font-size: 14px; background: #f5f9ff; user-select: text; pointer-events: auto; scrollbar-width: thin;
}
.sl-root.sl-theme-night .sl-lyric-dialog {
  --lyric-link: #9dceff; --lyric-field: #111d34; background: #172440; color-scheme: dark;
}
.sl-lyric-dialog::backdrop { background: rgba(11,27,57,.42); backdrop-filter: blur(5px); }
.sl-lyric-dialog :focus-visible { outline: 2px solid var(--sky); outline-offset: -2px; }
.sl-lyric-dialog button:disabled { cursor: default; opacity: .55; }
.sl-lyric-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.sl-lyric-head { margin-bottom: 16px; flex-wrap: nowrap; }
.sl-lyric-title { min-width: 0; flex: 1; }
.sl-lyric-head .sl-ctl { width: 32px; height: 32px; }
.sl-lyric-dialog .sl-modal-title { margin: 0; }
.sl-lyric-song, .sl-lyric-found span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--ink-2); font-size: 13px; }
.sl-lyric-song { margin-top: 4px; }
.sl-lyric-body { overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
.sl-lyric-dialog.is-dragging textarea { outline: 2px dashed var(--sky); outline-offset: -2px; background: #79aeff1f; }
.sl-lyric-options { display: flex; gap: 8px; margin-bottom: 10px; }
.sl-lyric-options button, .sl-lyric-found {
  display: flex; align-items: center; gap: 7px; justify-content: center; flex: 1; min-height: 42px;
  color: var(--lyric-link); font-weight: 600; border-radius: 13px; background: #83a8e522;
}
.sl-lyric-options svg { width: 18px; height: 18px; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; fill: none; stroke: currentColor; }
.sl-lyric-found { width: 100%; padding: 0 12px; justify-content: space-between; margin-bottom: 8px; }
.sl-lyric-found strong { flex: none; font-size: 13px; }
.sl-lyric-dialog textarea, .sl-lyric-dialog input[type=number] {
  font: inherit; line-height: 1.7; border: 1px solid var(--lyric-line); border-radius: 10px; padding: 4px 6px;
  color: inherit; background: var(--lyric-field); user-select: text;
}
.sl-lyric-dialog textarea { display: block; width: 100%; padding: 12px; min-height: 86px; resize: vertical; border-radius: 14px; }
.sl-lyric-dialog textarea:placeholder-shown { border: 1px dashed var(--ink-3); }
.sl-lyric-dialog textarea::placeholder { color: var(--ink-2); }
.sl-lyric-tools { gap: 14px; margin-top: 4px; }
.sl-lyric-tools button { color: var(--lyric-link); font-size: 13px; padding: 5px 0; }
.sl-lyric-tools button:enabled:hover, .sl-lyric-remove:hover { text-decoration: underline; }
.sl-lyric-audition { margin-top: 10px; }
.sl-lyric-audition button, .sl-lyric-sync button {
  display: inline-flex; align-items: center; gap: 4px; background: #83a8e520; color: var(--lyric-link); border-radius: 10px; font-size: 13px; padding: 7px 10px;
}
.sl-lyric-audition button, .sl-lyric-sync strong { margin-left: auto; }
.sl-lyric-sync strong { margin: 0 auto 0 0; }
.sl-lyric-audition span, .sl-lyric-note { color: var(--ink-2); font-size: 12.5px; }
.sl-lyric-preview { margin: 6px 0; max-height: 132px; overflow-y: auto; scrollbar-width: thin; overscroll-behavior: contain; }
.sl-lyric-preview button { display: flex; width: 100%; gap: 12px; line-height: 1.5; padding: 6px 8px; border-radius: 8px; text-align: left; overflow-wrap: anywhere; }
.sl-lyric-preview button.is-active { color: var(--lyric-link); font-weight: 600; background: #83a8e520; }
.sl-lyric-preview time { color: var(--ink-2); font-variant-numeric: tabular-nums; flex: none; font-size: 13px; }
.sl-lyric-sync { margin-top: 10px; padding-top: 12px; border-top: 1px solid var(--lyric-line); font-variant-numeric: tabular-nums; }
.sl-lyric-sync input[type=number] { width: 76px; text-align: center; }
.sl-lyric-dialog :is(.sl-lyric-options button, .sl-lyric-found, .sl-lyric-sync button, .sl-lyric-audition button, .sl-lyric-preview button):enabled:hover { background: #83a8e53d; }
.sl-lyric-dialog .sl-modal-actions { align-items: center; }
.sl-lyric-dialog .sl-btn { height: 38px; padding: 0 15px; }
.sl-lyric-remove, .sl-lyric-note { margin-right: auto; color: var(--ink-2); }
.sl-lyric-dialog [role=alert] { margin-top: 8px; font-size: 13px; color: #a62235; overflow-wrap: anywhere; }
.sl-theme-night .sl-lyric-dialog [role=alert] { color: #ffa5ac; }
@media (min-height: 420px) {
  .sl-root .sl-lyric-dialog[open] { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 460px) {
  .sl-lyric-options button { gap: 4px; font-size: 13px; }
  .sl-lyric-sync { gap: 6px; }
  .sl-lyric-sync strong { width: 100%; }
  .sl-lyric-sync button { padding: 7px 6px; }
  .sl-lyric-note { width: 100%; }
}
@media (max-width: 360px) {
  .sl-lyric-options svg { display: none; }
  .sl-lyric-sync input[type=number] { width: 60px; }
  .sl-lyric-dialog .sl-btn { padding: 0 10px; }
}
`;
