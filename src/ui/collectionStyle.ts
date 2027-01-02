export const collectionStyle = `
.sl-root .sl-lib-head { gap: 10px; mask-image: none; }
.sl-folders, .sl-folder-new, .sl-folder-manage, .sl-arrange, .sl-version-tools, .sl-folder-options label {
  display: flex; align-items: center; gap: 8px;
}
.sl-folders { min-width: 0; max-width: 100%; flex: 1; }
.sl-root .sl-folder-select, .sl-root .sl-sort-select {
  display: inline-flex; align-items: center; gap: 6px; justify-content: space-between;
  min-width: 0; max-width: 100%; height: 38px; text-overflow: ellipsis; border: none; color: var(--ink); cursor: pointer;
  font: inherit; font-size: 13px; border-radius: 20px; padding: 0 10px; background-color: var(--glass);
  box-shadow: inset 0 0 0 1px rgba(125,155,210,.24);
}
.sl-root .sl-folder-select { font-size: 18px; font-weight: 750; background-color: transparent; padding-left: 0; box-shadow: none; max-width: min(38cqw,260px); }
.sl-root :is(.sl-sort-select, .sl-folder-select, .sl-picker button) span {
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0;
}
.sl-root :is(.sl-sort-select, .sl-folder-select) svg { flex: none; }
.sl-root .sl-picker {
  position: fixed; inset: auto; margin: 0; padding: 5px; max-width: none;
  color: #f3f7ff; background: rgba(18,32,61,.98); color-scheme: dark; overflow: auto; overscroll-behavior: contain;
  border: 1px solid #adcaff47; border-radius: 14px; box-shadow: 0 12px 32px #02091c55;
}
.sl-root .sl-picker::backdrop { background: transparent; }
.sl-root .sl-picker button {
  display: flex; width: 100%; gap: 12px; align-items: center; justify-content: space-between;
  padding: 0 12px; height: 38px; color: inherit; font-size: 14px; border-radius: 9px;
}
.sl-root .sl-picker button:hover { background: #ffffff16; }
.sl-root .sl-picker button[aria-selected=true] { background: #7fb5ff38; color: #cfe6ff; }
.sl-root .sl-picker button:focus-visible { outline: 2px solid #9acbff; outline-offset: -2px; }
.sl-root .sl-picker-separator { margin-top: 11px; position: relative; }
.sl-root .sl-picker-separator::before { content: ''; position: absolute; inset: -6px 8px auto; height: 1px; background: #ffffff2e; }
.sl-folder-new, .sl-folder-manage, .sl-arrange button, .sl-version-rename { flex: none; padding: 6px 10px; font-size: 13px; border-radius: 16px; }
.sl-folder-new, .sl-folder-manage { gap: 3px; background: var(--glass); }
.sl-folder-new span:first-child { font-size: 18px; line-height: 20px; }
.sl-folder-manage { height: 32px; }
.sl-root .sl-arrange { margin: 2px 0 10px; flex-wrap: wrap; font-size: 13px; color: var(--ink-2); }
.sl-arrange span:first-child { font-weight: 600; padding-right: 4px; }
.sl-arrange button { color: var(--ink); }
.sl-folder-new:hover, .sl-folder-manage:hover, .sl-arrange button:hover, .sl-arrange button[aria-pressed=true], .sl-version-rename:hover,
.sl-song-menu button:hover, .sl-menu-trigger:hover { background-color: rgba(94,157,246,.19); }
.sl-root :is(.sl-lib-head,.sl-collection-item,.sl-arrange,.sl-collection-dialog,.sl-hero-actions) :disabled { opacity: .55; cursor: default; }
.sl-root .sl-month { margin: 18px 0 10px; font-size: 17px; }
.sl-month span { font-size: 12px; color: var(--ink-2); font-weight: normal; margin-left: 5px; }
.sl-collection-item { min-width: 0; position: relative; }
.sl-collection-item .sl-album { width: 100%; }
.sl-collection-item :is(.sl-card-title,.sl-card-sub) { margin-right: 34px; }
.sl-collection-item.is-picked .sl-card-cover { box-shadow: 0 0 0 3px var(--sky); }
.sl-song-check, .sl-like, .sl-grab, .sl-menu-trigger { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 50%; }
.sl-root :is(.sl-like,.sl-grab,.sl-song-check) { position: absolute; top: 8px; right: 8px; margin: 0; color: white;
  background: rgba(11,25,54,.66); backdrop-filter: blur(10px); }
.sl-root .sl-like:hover, .sl-root .sl-like[aria-pressed=true] { background: #cb365e; }
.sl-root .sl-song-check { width: 22px; height: 22px; accent-color: var(--sky); cursor: pointer; }
.sl-root .sl-grab { top: auto; right: auto; left: 8px; bottom: 60px; border-radius: 10px; cursor: grab; }
.sl-grab svg { pointer-events: none; }
.sl-song-actions { position: absolute; bottom: 6px; right: 0; }
.sl-song-menu { position: absolute; right: 0; bottom: 100%; width: 148px; padding: 5px; z-index: 1;
  border: 1px solid rgba(140,171,223,.3); border-radius: 15px; box-shadow: 0 8px 30px rgba(7,21,52,.28);
  background: rgba(247,251,255,.98); max-height: min(225px,38vh); overflow-y: auto; scrollbar-width: thin; }
.sl-theme-night .sl-song-menu { background: rgba(22,34,65,.98); }
.sl-song-menu button { display: block; text-align: left; border-radius: 10px; width: 100%; padding: 8px 12px; font-size: 13px; }
.sl-version-tools { min-width: 0; }
.sl-root .sl-ensemble-start { white-space: nowrap; flex: none; height: 34px; padding: 0 12px; font-size: 13px; }
.sl-root dialog.sl-ensemble {
  color: var(--ink); margin: auto; width: min(500px, calc(100% - 32px)); padding: 24px;
  max-height: min(80vh, 680px); border: 1px solid #9abafa50; overflow-wrap: anywhere;
}
.sl-ensemble::backdrop { background: #05173288; backdrop-filter: blur(6px); }
.sl-ensemble h2 { font-size: 21px; margin: 5px 0 14px; }
.sl-ensemble h3 { font-size: 14px; margin: 20px 0 4px; }
.sl-ensemble-intro, .sl-ensemble p { font-size: 14px; line-height: 1.65; }
.sl-ensemble-result { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding: 10px 0; border-top: 1px solid #91a8d43b; font-size: 14px; }
.sl-ensemble-result > div { margin-right: auto; }
.sl-ensemble-result audio { width: 100%; height: 38px; }
@container (max-width: 650px) {
  .sl-version-tools:has(.sl-ensemble-start) { flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
  .sl-root .sl-version-tools:has(.sl-ensemble-start) .sl-version-row { flex-basis: 100%; }
}
.sl-version-menu { position: relative; flex:none; }
.sl-root .sl-version-menu .sl-song-menu { z-index: 5; top: auto; bottom: 100%; }
.sl-root .sl-danger-link { color: #b4253c; }
.sl-root.sl-theme-night .sl-danger-link { color: #ffadb8; }
.sl-root .sl-trash-dialog { overflow-wrap: anywhere; line-height: 1.55; }
.sl-root .sl-trash-dialog ul { padding-left: 20px; max-height: 22vh; overflow-y:auto; }
.sl-root .sl-trash-dialog small { color: var(--ink-2); }
.sl-root .sl-trash-confirm { background: #b22e47; color: white; }
.sl-root .sl-trash-confirm:hover { background: #9b2038; }
.sl-trash-undo { display:flex; align-items:center; flex-wrap:wrap; gap:8px; font-size:13px; padding:8px 5%; }
.sl-root .sl-trash-undo button { font-weight:650; text-decoration:underline; padding:6px 8px; }
.sl-version-rename, .sl-folder-retry { font-size: 13px; color: var(--ink); }
.sl-folder-retry { margin-left: 8px; text-decoration: underline; }
.sl-root .sl-collection-dialog { border: 1px solid rgba(128,170,240,.3); color: var(--ink); padding: 22px; font-size: 14px; overflow-wrap: anywhere;
  max-height: calc(100dvh - 30px); backdrop-filter: blur(26px); }
.sl-collection-dialog::backdrop { background: rgba(8,17,42,.38); backdrop-filter: blur(4px); }
.sl-collection-dialog .sl-modal-title { margin: 0 0 14px; }
.sl-collection-dialog p { color: var(--ink-2); line-height: 1.6; }
.sl-collection-dialog input[type=text] { width: 100%; color: var(--ink); background: var(--glass);
  min-height: 42px; font: inherit; border: 1px solid rgba(128,170,240,.4); padding: 8px 12px; border-radius: 12px; }
.sl-collection-dialog input::placeholder { color: var(--ink-2); }
.sl-folder-options { max-height: 37dvh; overflow-y: auto; margin-bottom: 12px; }
.sl-folder-options label { padding: 10px 4px; cursor: pointer; }
.sl-folder-options small { flex: none; margin-left: auto; color: var(--ink-2); }
.sl-folder-options input { flex: none; width: 17px; height: 17px; accent-color: var(--sky); }
.sl-collection-dialog .sl-modal-actions > button:first-child:not(.sl-btn) { margin-right: auto; }
.sl-collection-dialog .sl-remove-folder, .sl-collection-dialog [role=alert] { color: #c33342; }
.sl-theme-night .sl-collection-dialog :is(.sl-remove-folder, [role=alert]) { color: #ff969e; }
@container (max-width: 990px) {
  .sl-folder-new span + span { display: none; }
  .sl-lib-head .sl-search { width: clamp(165px,23cqw,230px); }
}
@container (max-width: 815px) {
  .sl-root .sl-lib-head { display: grid; grid-template-columns: minmax(0,1fr) auto; }
  .sl-lib-head .sl-lib-tools { display: contents; }
  .sl-lib-head .sl-search { width: 100%; grid-row: 2; grid-column: 1; }
  .sl-lib-head .sl-studio-btn { grid-row: 1; grid-column: 2; justify-content: center; }
  .sl-root .sl-folder-select { max-width: 100%; font-size: 16px; }
  .sl-root .sl-sort-select { grid-row: 2; grid-column: 2; }
}
@container (max-width: 510px) {
  .sl-root .sl-hero-actions { gap: 5px; }
  .sl-root .sl-hero-actions .sl-btn { gap: 4px; padding-inline: 9px; height: 36px; font-size: 13px; }
  .sl-root .sl-hero-actions .sl-btn + .sl-btn { display: inline-flex; }
  .sl-root .sl-hero-actions .sl-btn + .sl-btn span { display: none; }
  .sl-collection-item :is(.sl-card-title,.sl-card-sub) { margin-right: 30px; }
  .sl-root .sl-grab { bottom: 55px; width: 25px; height: 25px; }
  .sl-root .sl-song-menu { width: min(140px,43cqw); max-height: 124px; }
  .sl-root .sl-song-menu button { padding-inline: 7px; }
  .sl-root .sl-version-rename { font-size: 12px; padding-inline: 4px; }
  .sl-lib-head .sl-studio-btn { font-size: 13px; padding-inline: 9px; }
  .sl-root .sl-folders { gap: 4px; }
  .sl-root :is(.sl-folder-new,.sl-folder-manage) { padding-inline: 6px; }
  .sl-root .sl-manual-help { width: 100%; }
}
`;
