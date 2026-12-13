
// Replace the overcompressed panel styling; behavior stays unchanged.
const balancedPanelStyle=document.createElement('style');balancedPanelStyle.textContent=`
.sectionPanelClean{width:min(790px,94vw)!important;max-height:92dvh!important;padding:20px!important;background:#fffdf9;color:#302b23;border:1px solid #c8ae79;border-radius:18px;box-shadow:0 24px 80px #0003;overflow:auto}
.sectionPanelClean::backdrop{background:rgba(21,19,15,.45)}
.sectionPanelClean h3{font-size:19px;font-weight:700;line-height:1.4;color:#86642e;margin:0 0 15px!important;padding-bottom:12px;border-bottom:1px solid #e9dec8}
.sectionPanelClean label{font-size:12px;line-height:1.5;font-weight:500;gap:5px;min-width:0}
.sectionPanelClean input,.sectionPanelClean select{width:100%;min-width:0;font:12px Tahoma,Arial;min-height:35px!important;height:35px;padding:7px 9px;border:1px solid #dccfb6;border-radius:7px;background:#fff;box-shadow:none;color:#302b23}
.sectionPanelClean input:focus,.sectionPanelClean select:focus{outline:2px solid #cfb57966;outline-offset:1px;border-color:#ae8d4e}
.sectionPanelClean input:disabled,.sectionPanelClean select:disabled{background:#f1eee7;color:#938977}
.sectionPanelClean button{font:12px Tahoma,Arial;padding:8px 12px;border-radius:8px;min-height:34px}
.sectionPanelClean fieldset{margin:12px 0;padding:12px;border:1px solid #e2d6bd;border-radius:12px;background:#faf7f0;min-width:0}
.sectionPanelClean legend{font-size:13px;font-weight:700;color:#86642e;padding:0 7px}
.sectionPanelClean .sectionGrid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.sectionPanelClean .filterGrid{grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:9px}
.sectionPanelClean .manualLayout{grid-template-columns:minmax(0,1fr) 225px;gap:12px;align-items:start}
.sectionPanelClean .manualResults{padding:10px;max-height:255px!important;min-height:110px;border:1px solid #ddcba7;background:#fffdf8;border-radius:10px;overflow:auto}
.sectionPanelClean .manualResults h4{font-size:13px;color:#76582a;margin:0 0 9px;padding-bottom:7px;border-bottom:1px solid #ece2cf}
.sectionPanelClean .manualResults label{font-size:12px;padding:7px 0;gap:6px}
.sectionPanelClean .manualResults p{font-size:12px;line-height:1.8;color:#827459;margin:6px 0}
.sectionPanelClean .manualResults input[type=checkbox],.sectionPanelClean .toggle input{width:16px;height:16px;min-height:16px!important;padding:0;flex-shrink:0}
.sectionPanelClean .selectionList{gap:6px;margin-top:9px;max-height:110px;overflow:auto}
.sectionPanelClean .chosenPerfume{font-size:12px;padding:7px 9px;background:#fff;border-color:#e2d7c3}
.sectionPanelClean .notice,.sectionPanelClean .modeHelp{font-size:11px;line-height:1.7;color:#827358;padding:5px 0;margin:5px 0}
.sectionPanelClean .toggle{font-size:12px;margin-bottom:9px;gap:8px}
.sectionPanelClean .actions{margin-top:14px;padding-top:12px;border-top:1px solid #e9dec8;gap:10px}
.sectionPanelClean .actions button{min-height:39px;font-size:13px}
.sectionPanelClean .primary{background:#30291f;color:#f1dfb7;border-color:#30291f}
.sectionPanelClean [hidden]{display:none!important}
@media(max-width:650px){.sectionPanelClean{width:94vw!important;padding:14px!important}.sectionPanelClean .manualLayout{grid-template-columns:1fr!important}.sectionPanelClean .filterGrid{grid-template-columns:repeat(2,minmax(0,1fr))!important}.sectionPanelClean .manualResults{max-height:190px!important}}
`;document.head.append(balancedPanelStyle);
// Keep the automatic-mode single column, and balanced manual-mode proportions.
const panelBeforeBalanced=editSection;editSection=function(item){panelBeforeBalanced(item);const content=Array.from(sectionPanel.querySelectorAll('fieldset')).find(f=>f.querySelector('legend')?.textContent==='اختيار العطور');const mode=content?.querySelector('select'),layout=content?.querySelector('.manualLayout');if(mode&&layout){const old=mode.onchange;mode.onchange=()=>{old();layout.style.gridTemplateColumns=mode.value==='manual'?'minmax(0,1fr) 225px':'1fr';};layout.style.gridTemplateColumns=mode.value==='manual'?'minmax(0,1fr) 225px':'1fr';}};
