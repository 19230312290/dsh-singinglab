export const sourceStyle = `
.sl-root .sl-new-song { padding-inline: 14px; height: 36px; font-size: 13px; }
.sl-root .sl-source-dialog { margin: auto; color: var(--ink); border: 1px solid #8babdb55; }
.sl-source-dialog::backdrop { background: #06143366; backdrop-filter: blur(4px); }
.sl-source-dialog .sl-modal-sub { margin-top: 10px; }
.sl-root .sl-source-kinds { width: 100%; margin-top: 15px; }
.sl-source-kinds button { flex: 1; white-space: nowrap; }
.sl-source-dialog .sl-modal-actions, .sl-source-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.sl-source-actions { align-items: center; margin-block: 12px; font-size: 14px; }
.sl-root .sl-source-actions .sl-btn { text-decoration: none; height: auto; min-height: 34px; font-size: 13px;
  padding: 7px 12px; max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
.sl-root .sl-bili-dialog button:disabled { opacity: .5; cursor: default; }
.sl-root .sl-learn-confirm .sl-modal-sub { white-space: normal; overflow-wrap: anywhere; }
@container (max-width: 920px) {
  .sl-root .sl-lib-head { display: grid; grid-template-columns: minmax(0,1fr) auto auto; }
  .sl-lib-head .sl-lib-tools { display: contents; }
  .sl-root .sl-lib-head .sl-search { width: 100%; grid-row: 2; grid-column: 1 / 3; }
  .sl-root .sl-lib-head .sl-studio-btn { grid-row: 1; grid-column: 3; justify-self: end; }
  .sl-lib-head .sl-new-song { grid-row: 2; grid-column: 3; }
  .sl-root .sl-lib-head .sl-sort-select { grid-row: 1; grid-column: 2; }
}
@container (max-width: 540px) {
  .sl-root .sl-lib-head { gap: 6px; }
  .sl-root .sl-lib-head .sl-sort-select { grid-row: 2; grid-column: 3; max-width: 78px; padding-inline: 5px; }
  .sl-root .sl-lib-head .sl-studio-btn { grid-row: 1; grid-column: 2 / 4; }
  .sl-root .sl-lib-head .sl-new-song { grid-column: 2; padding-inline: 9px; }
  .sl-root .sl-lib-head .sl-search { grid-column: 1; padding-inline: 8px; gap: 4px; }
  .sl-root .sl-lib-head .sl-folders { grid-column: 1 / 3; margin-right: 30px; }
  .sl-root .sl-source-dialog { padding: 14px; }
  .sl-root .sl-source-kinds button { font-size: 12px; padding-inline: 4px; }
}
`;
