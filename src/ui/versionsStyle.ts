export const versionsStyle = `
.sl-toast { pointer-events:none; }
.sl-toast .sl-toast-btn { pointer-events:auto; }
body:has(.sl-view-library .sl-versions) .sl-toast { top:auto; bottom:102px; }
.sl-album-count { position:absolute; top:9px; left:9px; display:inline-flex; gap:4px; align-items:center;
  border-radius:16px; padding:4px 9px; color:white; background:rgba(11,25,54,.68); backdrop-filter:blur(9px); font-size:12px; }
.sl-versions { max-width:920px; margin-inline:auto; padding:22px 0 8px; }
.sl-trail, .sl-versions-head, .sl-record, .sl-source-row, .sl-version-row { display:flex; align-items:center; gap:16px; }
.sl-trail { font-size:13px; color:var(--ink-2); }
.sl-trail .sl-btn svg { transform:rotate(90deg); }
.sl-record { margin:26px 0 28px; gap:24px; }
.sl-record .sl-card-cover { flex:none; width:clamp(104px,22cqw,205px); aspect-ratio:1.5; border-radius:20px; }
.sl-record-info { min-width:0; overflow-wrap:anywhere; }
.sl-record-info h2, .sl-versions-head h3 { margin:0; line-height:1.35; color:var(--ink); font-weight:750; }
.sl-record-info h2 { font-size:clamp(22px,3.5cqw,32px); margin-bottom:8px; }
.sl-record-info strong { display:block; margin-bottom:4px; }
.sl-record-info div, .sl-version-info span, .sl-version-info small, .sl-version-count { color:var(--ink-2); font-size:13px; }
.sl-versions-head { justify-content:space-between; margin-bottom:14px; }
.sl-versions-head h3 { font-size:18px; }
.sl-version-list { display:grid; gap:10px; }
.sl-source-row, .sl-version-row { min-width:0; text-align:left; width:100%; padding:14px 18px; border-radius:18px;
  background:rgba(255,255,255,.65); box-shadow:inset 0 0 0 1px rgba(126,161,213,.19); transition:background .18s; }
.sl-source-row:hover, .sl-version-row:hover, .sl-version-row.is-current { background:rgba(211,232,255,.93); }
.sl-theme-night .sl-source-row, .sl-theme-night .sl-version-row { background:rgba(28,41,79,.68); }
.sl-theme-night .sl-source-row:hover, .sl-theme-night .sl-version-row:hover, .sl-theme-night .sl-version-row.is-current { background:rgba(62,96,158,.58); }
.sl-source-row .sl-card-cover { width:clamp(92px,15cqw,135px); flex:none; box-shadow:none; border-radius:11px; }
.sl-source-row > svg { transform:rotate(-90deg); color:var(--ink-2); flex:none; }
.sl-version-info { flex:1; min-width:0; display:grid; gap:5px; }
.sl-version-info > * { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.sl-version-info strong { font-size:16px; font-weight:650; }
.sl-version-info small { font-size:12px; }
.sl-version-count { font-variant-numeric:tabular-nums; flex:none; }
.sl-version-play { display:grid; place-items:center; flex:none; width:40px; height:40px; border-radius:50%; color:white; background:linear-gradient(145deg,#4a9bff,#2f63c9); }
.sl-version-note { padding:10px 12px; margin-top:12px; font-size:13px; border-radius:12px; background:rgba(74,155,255,.13); }
.sl-learn-confirm .sl-save-error label { display:flex; align-items:flex-start; gap:7px; padding-top:8px; }
.sl-learn-confirm .sl-save-error input { flex:none; margin:2px 0 0; }
.sl-modal-card.sl-learn-confirm { max-height:calc(100% - 24px); overflow-y:auto; }
.sl-hit-again .sl-hit-btn { min-width:0; padding-inline:10px; }
@container (max-width:520px) {
  .sl-root.sl-view-library:has(.sl-versions) .sl-pill.is-busy { max-width:calc(100cqw - 175px); }
  .sl-root.sl-view-library:has(.sl-versions) .sl-pill-bar { display:none; }
  .sl-root.sl-view-library:has(.sl-versions) .sl-learnlist { width:min(340px, calc(100cqw - 36px)); }
  .sl-trail:has(button + button) { flex-wrap:wrap; }
  .sl-library:has(.sl-versions) ~ .sl-overlay:has(.sl-pill.is-busy) { top:10px; }
  .sl-view-library:has(.sl-pill.is-busy) .sl-trail button + button { display:none; }
  .sl-record { margin:20px 0 24px; gap:14px; }
  .sl-record .sl-card-cover { width:82px; aspect-ratio:1; border-radius:15px; }
  .sl-record-info div { font-size:12px; }
  .sl-source-row, .sl-version-row { padding:12px; gap:10px; border-radius:14px; }
  .sl-source-row .sl-card-cover { width:64px; aspect-ratio:1; }
  .sl-source-row > svg { display:none; }
  .sl-version-info strong { font-size:14px; white-space:normal; overflow-wrap:anywhere; }
  .sl-version-info small { font-size:11px; white-space:normal; overflow-wrap:anywhere; }
  .sl-version-play { width:34px; height:34px; }
  .sl-learn-confirm .sl-take-head img { width:56px; height:56px; }
  .sl-learn-confirm .sl-source-options button { padding-inline:4px; font-size:12px; }
}
.sl-root .sl-version-tools { flex-wrap: wrap; }
.sl-root .sl-version-tools .sl-version-row { flex: 1 1 0%; width: auto; }
.sl-root .sl-locate, .sl-root .sl-file-notice button {
  display: inline-flex; flex: none; align-items: center; gap: 5px; padding: 7px 9px;
  border-radius: 14px; font-size: 13px; color: var(--ink);
}
.sl-root :is(.sl-locate,.sl-file-notice button):hover:not(:disabled) { background: var(--glass); }
.sl-root .sl-locate:disabled { opacity: .5; cursor: default; }
.sl-file-notice { flex: 1 0 100%; display: flex; align-items: center; gap: 4px; flex-wrap: wrap;
  background: var(--glass); color: var(--ink-2); font-size: 13px; padding: 6px 10px; border-radius: 14px; }
.sl-file-notice span { margin-right: auto; }
.sl-file-notice input { flex: 1 0 100%; width: 100%; padding: 6px; color: var(--ink); background: transparent; }
@container (max-width: 625px) {
  .sl-root .sl-locate span { display: none; }
  .sl-root .sl-version-tools { gap: 4px; }
  .sl-root .sl-version-tools .sl-locate { min-height: 36px; }
}
@container (max-width: 410px) {
  .sl-root .sl-version-tools .sl-version-count { display: none; }
}
`;
