export const easyStyle = `
.sl-editor .sl-ed-switch { flex: none; display: flex; padding: 3px; background: #ffffff0e; border-radius: 11px; }
.sl-ed-switch button { padding: 7px 12px; color: #b0bfd7; font-size: 13px; border-radius: 8px; white-space: nowrap; }
.sl-ed-switch button[aria-pressed=true] { color: #f6fbff; background: #31496e; box-shadow: inset 0 0 0 1px #ffffff0e; }
.sl-editor.is-simple { --muted: #a5b8d5; background: #0b1221; color: #edf4ff; }
.sl-editor :focus-visible { outline: 2px solid #87c4ff; outline-offset: -2px; }
.sl-editor.is-simple :disabled { cursor: default; opacity: .44; }
.sl-editor.is-simple .sl-ed-cast { background: #101b2e; border-bottom: 1px solid #a4c7ff17; }
.sl-editor.is-simple .sl-ed-cast button { background: transparent; color: #b5c6de; }
.sl-editor.is-simple .sl-ed-cast button[aria-pressed=true] { background: #233d62; color: #c6e4ff; }
.sl-easy { display: grid; grid-template-columns: minmax(246px, 35%) minmax(0, 1fr); flex: 1; min-height: 0; width: 100%;
  max-width: 1360px; align-self: center; gap: clamp(18px, 3cqw, 48px); padding: clamp(16px, 3cqw, 40px); font-size: 14px; }
.sl-easy aside, .sl-easy-current { min-width: 0; min-height: 0; }
.sl-easy aside { display: flex; flex-direction: column; padding-right: 12px; border-right: 1px solid #a4c7ff20; }
.sl-easy-heading { display: flex; justify-content: space-between; align-items: center; gap: 8px; min-height: 32px; }
.sl-easy aside .sl-easy-heading { padding: 0 12px 10px; }
.sl-easy-heading b { font-weight: 640; font-size: 16px; }
.sl-easy-heading > span, .sl-easy-list time { font-size: 13px; font-variant-numeric: tabular-nums; color: var(--muted); }
.sl-easy-heading > div { display: flex; align-items: center; gap: 6px; }
.sl-easy-heading button { padding: 0 10px; height: 34px; border-radius: 9px; color: #d4e4fd; font-size: 13px;
  display: inline-grid; place-content: center; background: #a2c8ff13; }
.sl-easy-list, .sl-easy-current { overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: #526887 transparent; }
.sl-easy-list { position: relative; padding-right: 6px; }
.sl-easy-list button { width: 100%; text-align: left; display: flex; align-items: baseline; padding: 14px 12px; gap: 13px;
  line-height: 1.5; color: #c3cfe1; border-radius: 10px; margin-bottom: 3px; }
.sl-easy-list time { min-width: 48px; flex: none; }
.sl-easy-list span { overflow-wrap: anywhere; }
.sl-easy-list i { width: 7px; height: 7px; border-radius: 50%; background: #ffbd7b; align-self: center; margin-left: auto; flex: none; }
.sl-easy-list button[aria-pressed=true] { background: #203a5f; box-shadow: inset 3px 0 #76bdff; color: white; font-weight: 600; }
.sl-easy-list button[aria-pressed=true] time { color: #99d3ff; }
.sl-easy-current { width: 100%; align-self: center; max-height: 100%; padding: 0 6px 4px 0; }
.sl-easy-current h2 { font-size: clamp(21px, 2.5cqw, 33px); font-weight: 650; line-height: 1.45; overflow-wrap: anywhere; margin: 14px 0 20px; }
.sl-easy-melody { height: clamp(64px, 13vh, 164px); position: relative; overflow: hidden; border-radius: 12px;
  background: repeating-linear-gradient(0deg, #b6d7ff0d 0 1px, transparent 1px 25%), linear-gradient(105deg, #172b49, #14213b); }
.sl-easy-melody span { position: absolute; top: 0; height: 100%; width: 2px; box-shadow: 0 0 9px #82beff; background: #fff; }
.sl-easy-key { display: flex; gap: 15px; color: var(--muted); font-size: 12px; margin: 8px 0 18px; }
.sl-easy-key span::before { content: ''; display: inline-block; vertical-align: middle; width: 16px; margin-right: 6px; border-top: 2px solid #77c7ff; }
.sl-easy-key span+span::before { border-top: 2px dashed #a2afc4; }
.sl-easy-compare, .sl-easy-tweaks { display: grid; gap: 10px; grid-template-columns: 1fr 1fr; }
.sl-easy-compare button, .sl-easy-tweaks button { background: #1c2b44; border: 1px solid #9ab8e02b; border-radius: 12px; font-weight: 600; }
.sl-easy-compare button { display: flex; align-items: center; justify-content: center; gap: 6px; min-height: 44px; }
.sl-easy-compare .is-primary { color: #091d38; background: #8bcaff; }
.sl-easy-status { color: #bcd6f9; font-size: 13px; margin: 10px 0 18px; padding-bottom: 18px; border-bottom: 1px solid #a4c7ff20; overflow-wrap: anywhere; }
.sl-easy-tweaks { grid-template-columns: repeat(3, minmax(0, 1fr)); margin: 12px 0; }
.sl-easy-tweaks button { display: grid; gap: 5px; padding: 14px 2px; }
.sl-easy-tweaks small, .sl-easy-tip { font-size: 12px; color: var(--muted); font-weight: 400; line-height: 1.5; }
.sl-easy-tip strong { color: #ffcb94; }
.sl-easy button:hover:enabled, .sl-ed-switch button:hover:enabled { background-color: #2c456a; }
.sl-easy .is-primary:hover:enabled { background-color: #b4ddff; }
.sl-easy button:active:enabled { transform: translateY(1px); }
@container (max-width: 760px) {
  .sl-editor .sl-ed-top { flex-wrap: wrap; gap: 6px; padding: 8px 10px; }
  .sl-editor .sl-ed-title { min-width: 28px; }
  .sl-editor .sl-ed-title span { display: none; }
  .sl-editor .sl-ed-switch button { padding: 7px 8px; font-size: 12px; }
  .sl-editor .sl-ed-key { order: 1; }
  .sl-easy { display: block; overflow-y: auto; padding: 14px; scrollbar-width: thin; }
  .sl-easy aside { padding: 0; margin-bottom: 14px; border: none; }
  .sl-easy aside .sl-easy-heading { padding: 0 3px 6px; }
  .sl-easy-list { max-height: clamp(92px, 20vh, 180px); padding-right: 0; }
  .sl-easy-list button { padding: 9px 10px; }
  .sl-easy-current { max-height: none; overflow: visible; padding: 0; }
  .sl-easy-current h2 { font-size: 19px; margin: 6px 0 10px; }
  .sl-easy-melody { height: 54px; }
  .sl-easy-status { margin: 8px 0 10px; padding-bottom: 10px; }
  .sl-easy-key { margin: 5px 0 9px; }
  .sl-easy-compare, .sl-easy-tweaks { gap: 6px; }
  .sl-easy-tweaks button { padding: 10px 0; }
  .sl-editor.is-simple .sl-ed-cast { padding: 8px 12px; gap: 6px 10px; }
  .sl-editor.is-simple .sl-ed-cast label { max-width: 100%; white-space: nowrap; gap: 5px; }
  .sl-editor.is-simple .sl-ed-cast select, .sl-editor.is-simple .sl-ed-cast button { padding: 6px; }
}
@container (max-width: 390px) {
  .sl-editor .sl-ed-top { gap: 4px; padding-inline: 6px; }
  .sl-editor .sl-ed-title { display: none; }
  .sl-editor .sl-ed-save { margin-left: auto; font-size: 13px; }
  .sl-easy { padding: 10px; }
  .sl-easy-tweaks small { font-size: 11px; }
}
@media (max-height: 685px) {
  @container (max-width: 760px) {
    .sl-easy aside { margin-bottom: 4px; }
    .sl-easy aside .sl-easy-heading { min-height: 24px; padding-bottom: 3px; }
    .sl-easy-list { max-height: 83px; }
    .sl-easy-melody { height: 39px; }
    .sl-easy-current h2 { margin: 2px 0 6px; }
    .sl-easy-tweaks { margin: 6px 0; }
    .sl-easy-key { margin: 4px 0; }
    .sl-easy-status { padding-bottom: 4px; margin: 6px 0; }
  }
}
`;
