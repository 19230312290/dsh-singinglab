export const proStyle = `
.sl-editor:not(.is-simple){background:#0b1120;--ed-line:#9bb8ec22;--ed-muted:#99abc9;color-scheme:dark}
.sl-editor:not(.is-simple) .sl-ed-top{padding:8px 12px;gap:10px}
.sl-editor:not(.is-simple) .sl-ed-cast{flex:none;flex-wrap:nowrap;gap:12px;padding:7px 12px;white-space:nowrap;overflow-x:auto;background:#121e34;border-bottom:1px solid var(--ed-line)}
.sl-editor:not(.is-simple) .sl-ed-cast select{max-width:min(225px,23cqw);font-size:12px}
.sl-editor:not(.is-simple) .sl-ed-cast small{min-width:0;overflow:hidden;text-overflow:ellipsis}
.sl-editor .sl-ed-cast .sl-focus-voice,.sl-editor .sl-ab button{background:#172640;color:#bcd2ed;font-size:12px}
.sl-editor .sl-ab{display:flex;gap:4px}
.sl-editor .sl-ed-cast button[aria-pressed=true]{background:#345b93;color:#fff}
.sl-editor .sl-toolbar{padding:7px 12px;flex:none;flex-wrap:nowrap;gap:7px;overflow-x:auto;white-space:nowrap;scrollbar-width:thin}
.sl-editor .sl-toolbar .sl-ed-seg{flex:none;background:#161f32;align-items:center;border-radius:8px;padding:2px}
.sl-editor .sl-toolbar button,.sl-editor .sl-toolbar select{display:inline-flex;align-items:center;gap:4px;padding:0 9px;height:27px;font-size:12px;border-radius:6px}
.sl-toolbar select{font:inherit;color:#c4d4ef;background:#161f32;border:0;cursor:pointer;max-width:118px}
.sl-toolbar .sl-tools-right{margin-left:auto}
.sl-editor .sl-toolbar .sl-play{background:#427acc;color:white}
.sl-pro-desk{position:relative;display:flex;align-items:stretch;flex:1;min-height:0;gap:8px;margin:0 12px}
.sl-pro-desk .sl-ed-main{margin:0;min-width:0}
.sl-pro-desk .sl-ed-roll{border-radius:8px;border:1px solid var(--ed-line)}
.sl-inspector{flex:0 0 clamp(240px,25cqw,286px);max-width:100%;background:#131d31;border:1px solid var(--ed-line);border-radius:9px;display:flex;flex-direction:column;min-height:0;min-width:0;overflow:hidden;font-size:12px;color:#d7e4f9}
.sl-inspector nav,.sl-inspector .sl-row,.sl-inspector header,.sl-presets{display:flex;align-items:center;gap:5px;justify-content:space-between}
.sl-inspector nav{border-bottom:1px solid var(--ed-line);padding:5px 6px;gap:2px}
.sl-inspector nav button:not(:last-child){flex:1}
.sl-inspector button,.sl-inspector select,.sl-inspector input:not([type=checkbox],[type=range]),.sl-inspector textarea{font:inherit;border:1px solid transparent;background:#202d45;color:#dce9ff;border-radius:6px;padding:6px 9px;min-width:0;max-width:100%}
.sl-inspector nav button,.sl-inspector .sl-text,.sl-inspector .sl-current button,.sl-inspector .sl-phrase button{background:transparent;color:#a4bad9}
.sl-inspector .sl-row button{white-space:nowrap}
.sl-inspector nav button[aria-pressed=true]{background:#294872;color:#f2f7ff}
.sl-inspector .sl-text{padding:3px;font-size:11px;color:#87baff}
.sl-inspector .primary{background:#396fc1;color:white}
.sl-inspector :disabled,.sl-editor .sl-toolbar :disabled{opacity:.5;cursor:default}
.sl-inspector button:not(:disabled):hover,.sl-editor .sl-toolbar button:not(:disabled):hover,.sl-editor .sl-ed-actions button:not(:disabled):hover{background:#33537e;color:white}
.sl-inspector .sl-current{background:#17253c;padding:4px 12px 10px;border-bottom:1px solid var(--ed-line)}
.sl-inspector .sl-current button{padding:3px;display:flex;align-items:center;justify-content:center}
.sl-inspector .sl-current .sl-current-words{display:block;width:100%;text-align:left;padding:4px 0;color:#eaf3ff;font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sl-inspector small{font-size:11px;color:var(--ed-muted);font-variant-numeric:tabular-nums}
.sl-inspector p{color:var(--ed-muted);font-size:12px;line-height:1.65;margin:7px 0}
.sl-inspector .sl-ins-body{padding:10px 12px;overflow:auto;flex:1;min-height:0;scrollbar-width:thin;scrollbar-color:#364d71 transparent}
.sl-inspector fieldset{margin:0;padding:0;min-width:0;border:none}
.sl-inspector .sl-row{margin:4px 0}
.sl-inspector .sl-wide{width:100%;background:#0e192b;border-color:#3b4f71;padding:7px 6px}
.sl-presets{margin:10px 0 6px}
.sl-inspector .sl-presets button{flex:1;padding:6px 2px;color:#b9dafd;background:#1d3352}
.sl-inspector .sl-param{display:grid;grid-template-columns:50px 1fr 51px;align-items:center;gap:4px;min-height:32px}
.sl-param input{min-width:0;width:100%;margin:0;accent-color:#83b8ff;cursor:ew-resize;height:16px}
.sl-param output{font-size:11px;color:#bad7ff;text-align:right;font-variant-numeric:tabular-nums}
.sl-inspector .sl-rule{border-top:1px solid var(--ed-line);padding-top:10px;margin:8px 0}
.sl-inspector .sl-bottom{margin-top:14px;flex-wrap:wrap}
.sl-inspector .sl-bottom button{flex:1;padding-inline:4px}
.sl-inspector .sl-emptycue{margin-top:9px;width:100%;background:transparent;color:#8ab4e7;padding-inline:2px}
.sl-inspector .sl-pref{display:flex;align-items:center;gap:8px;margin:15px 0}
.sl-inspector input[type=checkbox]{accent-color:#6098ec}
.sl-inspector .sl-lines-body{display:flex;flex-direction:column;padding:6px 9px;overflow:hidden}
.sl-lines-body input{flex:1;width:0}
.sl-phrase-list{overflow-y:auto;min-height:0;scrollbar-width:thin;scrollbar-color:#364d71 transparent;margin-top:6px}
.sl-inspector .sl-phrase{display:flex;align-items:stretch;gap:3px;border-radius:5px;margin:2px 0;border-left:2px solid transparent}
.sl-inspector .sl-phrase[aria-current=true]{background:#263f65;border-left-color:#83bafa}
.sl-inspector .sl-phrase button:first-child{flex:1;min-width:0;text-align:left;color:#dbe7fb;padding:8px}
.sl-phrase span,.sl-phrase small{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.sl-phrase small{margin-top:4px}.sl-phrase i{font-style:normal}
.sl-pro-shade{position:absolute;inset:0;z-index:8;background:#070d19ba;display:grid;place-items:center}
.sl-inspector .sl-pro-dialog{width:min(440px,96%);background:#16223a;border:1px solid #425978;box-shadow:0 15px 55px #0008;border-radius:12px;padding:18px;max-height:97%;overflow:auto}
.sl-pro-dialog strong{font-size:16px}
.sl-pro-dialog textarea{width:100%;min-height:110px;resize:vertical;user-select:text}
.sl-pro-dialog input[type=number]{width:82px}
.sl-pro-dialog p[role=alert]{color:#ffafaa}
.sl-editor:not(.is-simple) .sl-ed-foot{padding:7px 12px 4px;gap:10px;overflow-x:auto;flex:none;flex-wrap:nowrap;white-space:nowrap;scrollbar-width:thin}
.sl-editor:not(.is-simple) .sl-ed-actions{gap:4px;flex-wrap:nowrap}
.sl-editor:not(.is-simple) .sl-ed-actions button{font-size:12px;height:27px;padding:0 9px;border-radius:6px}
.sl-editor:not(.is-simple) .sl-ed-sel{min-width:auto}
.sl-pro-status{color:var(--ed-muted);font-size:11px;padding:2px 13px 7px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:none}
.sl-editor:not(.is-simple) .sl-ed-legend{font-size:10px;gap:10px;bottom:5px}
@container (max-width:840px){
.sl-inspector{flex-basis:224px}.sl-inspector .sl-ins-body{padding-inline:8px}
.sl-editor .sl-toolbar button,.sl-editor .sl-toolbar select{padding-inline:6px}
.sl-editor:not(.is-simple) .sl-ed-cast small,.sl-editor:not(.is-simple) .sl-ed-legend{display:none}
.sl-editor .sl-pro-desk{margin-inline:7px;gap:5px}
}
@container (max-width:650px){
.sl-pro-desk .sl-inspector{position:absolute;inset:0 0 0 auto;width:min(280px,93%);box-shadow:-8px 0 28px #0006;z-index:3}
.sl-editor:not(.is-simple) .sl-ed-top{padding:6px;gap:5px;overflow:auto;flex:none}
.sl-editor:not(.is-simple) .sl-ed-title{display:none}
.sl-editor:not(.is-simple) .sl-ed-key span{min-width:58px;font-size:12px}
.sl-editor:not(.is-simple) .sl-ed-key em{font-size:9px}
.sl-editor:not(.is-simple) .sl-ed-switch button{font-size:12px;padding:6px}
.sl-editor:not(.is-simple) .sl-ed-save{font-size:12px;flex:none;padding-inline:8px}
.sl-editor:not(.is-simple) .sl-ed-cast select{max-width:154px}
.sl-inspector .sl-pro-shade{position:fixed;z-index:12}
}
`;
