import { selectionEdge, selectionStops } from "../../constants/selection";

export const shareStyles = `
:root{color-scheme:dark;--bg:#09090b;--surface:#18181b;--border:#3f3f46;--text:#fafafa;--muted:#a1a1aa;--primary:#ef4444}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
h1,h2,h3,p{margin-top:0}h1,h2{font-family:ui-monospace,Menlo,Consolas,monospace}h1{font-size:27px}h3{font-size:16px}
button,input,textarea,select{font:inherit;color:inherit}button,select,input,textarea{accent-color:var(--primary);caret-color:#ff6969;border:1px solid var(--border);background:var(--surface);border-radius:14px;padding:10px 12px}
button{cursor:pointer;min-height:46px;font-weight:600;touch-action:manipulation}button:hover{border-color:#a1a1aa}button:disabled{opacity:.4;cursor:default}button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible{outline:2px solid #ef4444;outline-offset:3px}
button.primary{background:var(--primary);border-color:var(--primary);color:white}.game-open{display:inline-flex;align-items:center;justify-content:center;min-height:46px;border:1px solid var(--border);border-radius:9px;background:var(--surface);color:var(--text);padding:10px 12px;text-decoration:none;font-weight:600}small,.sources{color:var(--muted)}input[type=checkbox]{accent-color:#ef4444;width:18px;height:18px;flex-shrink:0}
.composer{display:grid;grid-template-columns:300px minmax(0,1fr);gap:24px;padding:22px}.configuration{min-width:0}
.categories{display:flex;align-items:stretch;margin-bottom:16px;border-radius:20px;padding:4px;background:var(--surface)}
.categories button{flex:1;min-height:44px;border-radius:16px;border-color:transparent;padding:8px 3px;font-size:14px;color:#b7b7bf}
.categories button[aria-pressed=true]{background:linear-gradient(to right,${selectionStops.join(",")});color:white;border-color:${selectionEdge}}
.categories button[aria-pressed=false]:hover{background:#ffffff09;color:white}
.checks label{min-height:44px;cursor:pointer}
.single #preview{min-height:0;border-radius:18px}
.single #text-output{min-height:100px;line-height:1.5}
.single .privacy{margin:0}
label.field{display:block;font-size:12px;font-weight:600;margin-bottom:16px}label.field input,label.field select,label.field textarea{display:block;width:100%;margin-top:6px;font-size:14px;font-weight:400}.field textarea{resize:vertical;min-height:82px}
#format-field label{display:block;font-size:16px;font-weight:600;margin-bottom:5px}#format{width:100%;min-height:46px;margin-bottom:12px}.description{color:var(--muted);font-size:13px}.scope{margin-left:auto;color:#e4e4e7;font-weight:600;font-size:12px;padding:3px 10px;background:#ffffff12;border-radius:12px;white-space:nowrap;font-variant-numeric:tabular-nums}
details{margin-top:0}summary{cursor:pointer;min-height:48px;font-weight:600;display:flex;align-items:center;gap:8px}summary:before{content:'+';color:#ef4444;font-size:21px}details[open] summary:before{content:'−'}details .fields{padding-top:14px}
.checks{display:flex;gap:16px;margin-bottom:18px}.checks label{display:flex;gap:6px;align-items:center}.selection-tools{display:flex;gap:8px;margin:10px 0}.selection-tools button{font-size:12px}.selection-row{display:flex;gap:10px;align-items:center;border-bottom:1px solid #27272a;padding:10px 0;font-size:13px}.selection-row span{flex:1}.selection-row small{display:block}.selection-list{max-height:340px;overflow:auto}
.stage{min-width:0}.stage-header{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px}.stage-header h3{margin:0}.pagination{display:flex;align-items:center;gap:12px;font-size:12px}.pagination button{padding:6px 10px}#preview{min-height:220px;border:1px solid #27272a;background:#18181b;border-radius:12px;padding:16px;display:flex;justify-content:center;align-items:flex-start}#preview canvas{display:block;max-width:100%;height:auto;max-height:540px;width:auto;object-fit:contain}#text-output{display:block;width:100%;min-height:430px;resize:vertical;border:0;background:#18181b;padding:8px;line-height:1.65;font-size:14px}
.empty,.loading{padding:44px 14px;color:var(--muted);text-align:center}#actions{display:flex;gap:8px;flex-wrap:wrap;padding:14px 0 4px}#notice{font-size:12px;color:#d4d4d8;min-height:22px;padding:6px 0}.privacy{color:var(--muted);font-size:12px;margin:10px 0}[hidden]{display:none!important}
.game-creator{width:100%;max-width:560px;padding:10px 6px}.game-head{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:24px}.game-creator small{color:#ef4444;font-family:ui-monospace,monospace;font-weight:800;font-size:11px;letter-spacing:2px}.game-ready{display:inline-flex;align-items:center;gap:6px;border:1px solid #3f3f46;border-radius:999px;padding:2px 10px;font-size:12px;font-weight:600;color:#fafafa}.game-ready:before{content:'';width:7px;height:7px;border-radius:50%;background:#22c55e}
.game-creator h2{margin:10px 0 4px;font-size:22px;line-height:1.3;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}.game-creator .game-count{color:#a1a1aa;font-size:13px;margin:0 0 16px}
.game-posters{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:6px;max-width:440px}.game-cover{position:relative;display:flex;align-items:center;justify-content:center;width:100%;aspect-ratio:2/3;overflow:hidden;border-radius:6px;border:1px solid #27272a;background:#27272a;color:#a1a1aa;font-size:12px;font-weight:700}.game-cover img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.game-note{margin:16px 0 0;padding-top:14px;border-top:1px solid #27272a;color:#d4d4d8;font-size:14px;line-height:1.55}.game-note span{display:block;color:var(--muted);font-size:12px;margin-top:4px}.game-warning{color:#d4d4d8;font-size:13px;margin:12px 0 0}
#game-link .field{margin:14px 0 0}#game-link .privacy{margin:8px 0 0}#share-url{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px;color:#fafafa}button.quiet{background:transparent;color:var(--muted)}
@media(min-width:701px){
.single #preview canvas{max-height:max(200px,calc(100vh - 190px))}
.single #text-output{min-height:min(180px,48vh)}
}
@media(max-width:700px){
*{scrollbar-width:none}
*::-webkit-scrollbar{display:none}
input,textarea,select,label.field input,label.field select,label.field textarea,#text-output{font-size:16px}
input[type=checkbox]{min-height:20px;min-width:20px;accent-color:#ef4444}
.selection-row{font-size:15px;min-height:48px}
#actions button,#actions .game-open{border-radius:16px;padding-inline:6px}
.description,#notice,.privacy{font-size:14px}.scope{font-size:13px}
.composer{display:flex;flex-direction:column;gap:16px;padding:16px}.configuration details{margin-bottom:0}#text-output{min-height:320px}#preview{padding:8px}#preview canvas{max-height:none;width:100%}#actions{position:sticky;bottom:0;z-index:2;background:#09090b;padding:12px 0}#actions button{flex:1;font-size:14px;white-space:normal;min-inline-size:0}#actions .primary{flex-basis:100%}#actions .game-open{flex:1;font-size:14px;white-space:normal}.game-creator{padding:4px 2px}.game-creator h2{font-size:19px}.stage-header{gap:10px}.pagination{gap:8px}}
`;
