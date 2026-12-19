export const lyricsImportStyle = `
.sl-root .sl-lyrics-add {
  display: block; margin-top: 16px; padding: 9px 16px; border: 1px solid #fff9; border-radius: 99px;
  background: rgba(12,42,92,.38); color: white; font-size: 14px; font-weight: 600; backdrop-filter: blur(12px);
}
.sl-root .sl-lyrics-add:hover { background: rgba(12,42,92,.58); }
.sl-root .sl-lyric-dialog {
  margin: auto; border: none; width: min(500px, calc(100vw - 32px)); max-height: calc(100dvh - 32px);
  padding: 18px 22px; overflow-y: auto; overscroll-behavior: contain; color: var(--ink); font: inherit;
  font-size: 14px; background: #f7fbff; user-select: text; pointer-events: auto;
}
.sl-theme-night .sl-lyric-dialog.sl-modal-card { background: #132440; color-scheme: dark; }
.sl-lyric-dialog::backdrop { background: rgba(11,27,57,.42); backdrop-filter: blur(5px); }
.sl-lyric-dialog .sl-modal-title { margin: 0; flex: 1; }
.sl-lyric-song { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-bottom: 12px; }
.sl-lyric-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 6px; }
.sl-lyric-dialog textarea,.sl-lyric-dialog input[type=number] {
  font: inherit; line-height: 1.6; padding: 6px 9px; border: 1px solid var(--ink-3); border-radius: 10px;
  color: inherit; background: transparent; user-select: text; outline-color: var(--sky);
}
.sl-lyric-dialog textarea { display: block; width: 100%; margin: 12px 0; min-height: 80px; resize: vertical; }
.sl-lyric-dialog textarea::placeholder { color: var(--ink-2); }
.sl-lyric-dialog input[type=number] { width: 86px; }
.sl-lyric-dialog .sl-btn { height: 36px; padding: 0 14px; }
.sl-lyric-dialog .sl-lyric-remove { margin-right: auto; color: var(--ink-2); }
.sl-lyric-dialog [role=alert] { margin-top: 8px; font-size: 13px; color: #b22235; }
.sl-theme-night .sl-lyric-dialog [role=alert] { color: #ff9aa7; }
.sl-lyric-preview { max-height: 112px; padding: 4px 0; overflow-y: auto; line-height: 1.9; }
.sl-lyric-preview div { display: flex; gap: 12px; overflow-wrap: anywhere; }
.sl-lyric-preview time { color: var(--ink-2); font-variant-numeric: tabular-nums; flex: none; }
`;
