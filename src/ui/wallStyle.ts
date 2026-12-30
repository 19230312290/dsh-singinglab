export const wallStyle = `
.sl-wall-anchor { position:absolute; inset:0; pointer-events:none; }
.sl-wall-surface { position:absolute; inset:0; pointer-events:none; overflow:hidden; isolation:isolate; }
.sl-wall-surface:not([data-render="default"]) { background:linear-gradient(145deg,#263752,#111f37); }
.sl-wall-preview { position:absolute; inset:0; width:100%; height:100%; pointer-events:none; }
.sl-hero { isolation:isolate; }
.sl-hero-slot { display:flow-root; }
.sl-hero-slot.is-away { height:0; overflow:clip; visibility:hidden; }
.sl-root:has(.sl-hero-slot.is-away) .sl-wall-surface[data-area="hero"] { visibility:hidden; }
.sl-hero::before { z-index:-1; }
/* The shared layer is below the transparent page. Never crossfade both
   panes over the host background while that layer is changing bounds. */
.sl-root:has(.sl-wall-anchor[data-selected]) .sl-pane { transition:none; transform:none; }
.sl-root :is(.sl-hero,.sl-scene):has(> .sl-wall-anchor[data-custom]) { background:transparent; }
.sl-root:not(:has(.sl-wall-surface)) :is(.sl-hero,.sl-scene):has(> .sl-wall-anchor[data-custom]) {
  background:linear-gradient(145deg,#263752,#111f37);
}
.sl-scene:has(> .sl-wall-anchor[data-custom]) .sl-glass {
  color:white; --ink:white; --ink-2:#e8f2ff; --ink-3:#e0eeff; text-shadow:0 2px 8px #071329,0 1px 2px #071329;
  background:radial-gradient(ellipse at center,#06102a52,transparent 74%);
}
.sl-root .sl-overlay { gap:8px; align-items:flex-start; max-width:calc(100% - 36px); }
.sl-overlay .sl-pill-wrap { min-width:0; }
.sl-overlay .sl-pill.is-busy { max-width:100%; }
.sl-root .sl-wall-open { display:inline-flex; flex:none; align-items:center; justify-content:center; gap:6px;
  padding:0 13px; height:38px; border-radius:22px; font-size:13px; font-weight:600; color:var(--ink);
  background:var(--glass); backdrop-filter:blur(18px); box-shadow:0 3px 15px #14255418,inset 0 0 0 1px #8baeea40; }
.sl-root .sl-wall-open:hover { color:var(--sky); }
.sl-root .sl-wall-open b { color:#e8823c; }
.sl-display-dialog .sl-wall-open { height:32px; }
.sl-display-dialog .sl-wall-open span { color:inherit; }
.sl-root .sl-wall-panel {
  color-scheme:dark; color:#f6f8ff; position:absolute; z-index:12; left:16px; top:16px;
  display:flex; flex-direction:column; min-height:0; width:min(402px,calc(100% - 32px)); max-height:calc(100% - 32px);
  background:linear-gradient(155deg,#22334deb,#111a31ed); border:1px solid #b3caff36; border-radius:22px;
  backdrop-filter:blur(24px) saturate(135%); box-shadow:0 22px 65px #050c2840,inset 0 1px #ffffff0b;
  font-size:13px; line-height:1.5; outline:none; overflow:hidden;
}
.sl-view-now .sl-wall-panel { top:68px; max-height:calc(100% - 84px); }
.sl-root .sl-wall-panel.is-fold { width:max-content; max-width:calc(100% - 32px); }
.sl-wall-panel > fieldset { display:flex; flex-direction:column; min-width:0; min-height:0; padding:0; border:0; margin:0; }
.sl-wall-panel header,.sl-wall-panel footer,.sl-wall-row,.sl-wall-panel nav,.sl-wall-info,.sl-wall-line {
  display:flex; align-items:center; gap:8px; flex-wrap:wrap;
}
.sl-wall-panel header { padding:14px 16px 10px; color:#b7d5ff; }
.sl-wall-panel.is-fold header { padding:9px 12px; }
.sl-wall-panel header strong { margin-right:auto; font-size:16px; color:white; }
.sl-wall-panel button,.sl-wall-panel :is(input[type=search],input[type=text],select) {
  display:inline-flex; gap:4px; align-items:center; justify-content:center; border:0; min-width:0; border-radius:10px;
  background:#aec9ff16; min-height:32px; padding:5px 10px; font:inherit; color:#e4efff;
}
.sl-wall-panel :is(input[type=search],input[type=text]) { flex:1; background:#070f2455; border:1px solid #afcaff35; }
.sl-wall-panel input::placeholder { color:#a7b8d4; }
.sl-wall-panel option { background:#1b2a46; }
.sl-wall-panel input { accent-color:#8bbcff; margin:0; }
.sl-wall-panel input[type=checkbox] { width:16px; height:16px; }
.sl-wall-panel label { display:flex; gap:7px; align-items:center; cursor:pointer; }
.sl-wall-panel :is(button,summary):hover { background-color:#99bfff2d; }
.sl-wall-panel :focus-visible { outline:2px solid #afd2ff; outline-offset:1px; }
.sl-wall-panel :is(button:disabled,label:has(input:disabled),label:has(select:disabled)) { opacity:.52; cursor:default; }
.sl-wall-panel button[aria-pressed=true] { color:white; background:#5382d5; }
.sl-wall-top { padding:0 16px; }
.sl-wall-info { margin:12px 0; font-size:12px; color:#c0d8ff; }
.sl-wall-info strong { color:white; flex:1; min-width:65px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.sl-wall-row > label { margin-left:auto; }
.sl-wall-panel nav { flex-wrap:nowrap; gap:3px; padding-bottom:10px; border-bottom:1px solid #b6ceff21; }
.sl-wall-panel nav button { flex:1; padding:5px 2px; font-size:12px; background:none; }
.sl-wall-panel .sl-wall-body { overflow:auto; overscroll-behavior:contain; padding:12px 16px; scrollbar-width:thin; }
.sl-wall-panel :is(p,summary) { color:#b7c9e8; font-size:12px; margin:8px 0; overflow-wrap:anywhere; }
.sl-wall-panel details summary { cursor:pointer; }
.sl-wall-panel [role=alert] { color:#ffd8a2; max-height:68px; overflow:auto; }
.sl-wall-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(140px,100%),1fr)); gap:10px; padding:3px; }
.sl-wall-grid button { flex-direction:column; align-items:stretch; padding:0; overflow:hidden; text-align:left; }
.sl-wall-grid button[aria-pressed=true] { outline:2px solid #a4ceff; outline-offset:2px; }
.sl-wall-grid button div { position:relative; background:linear-gradient(125deg,#2e4469,#425983); aspect-ratio:16/9; display:grid; place-items:center; }
.sl-wall-grid img { position:absolute; width:100%; height:100%; object-fit:cover; }
.sl-wall-grid span { position:absolute; left:6px; bottom:6px; padding:2px 7px; border-radius:6px; background:#071127c9; color:white; font-size:11px; }
.sl-wall-grid strong { font-size:12px; font-weight:500; padding:2px 8px 8px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.sl-wall-panel .sl-wall-range { display:grid; grid-template-columns:65px 1fr 48px; min-height:40px; }
.sl-wall-range input { width:100%; }
.sl-wall-line { min-height:42px; justify-content:space-between; border-bottom:1px solid #a0b8ea19; }
.sl-wall-line :is(span,select) { max-width:58%; overflow-wrap:anywhere; }
.sl-wall-line input[type=range] { width:32%; }
.sl-wall-panel output { font-variant-numeric:tabular-nums; text-align:right; color:#bcdaff; }
.sl-wall-panel footer { border-top:1px solid #bfceff21; padding:12px; gap:5px; }
.sl-wall-panel footer button { padding:7px 9px; font-size:12px; }
.sl-wall-panel footer button:nth-last-child(2) { margin-left:auto; }
.sl-wall-panel button.sl-wall-apply { color:#0c234b; font-weight:700; background:#aed1ff; padding-inline:16px; }
@container (max-width: 680px) {
  .sl-overlay .sl-wall-open { width:38px; padding:0; }
  .sl-overlay .sl-wall-open span,.sl-visual-head:has(.sl-wall-open) > span { display:none; }
  .sl-root .sl-wall-panel:not(.is-fold) { left:6px; top:8px; width:min(402px,calc(100% - 12px)); max-height:calc(100% - 16px); border-radius:16px; }
  .sl-wall-panel .sl-wall-top,.sl-wall-panel .sl-wall-body { padding-inline:10px; }
}
@media (max-height:520px) { .sl-root .sl-wall-panel { overflow:auto; } .sl-wall-panel .sl-wall-body { overflow:visible; } }
`;
