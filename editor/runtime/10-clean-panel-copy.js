
// Remove exactly the two requested explanatory messages.
const removedPanelTexts=new Set(['اختر الفلاتر، ثم حدّد عطورًا من القائمة الجانبية واضغط إضافة.','القوائم مجهزة للاختيار بالأسماء. اتصال سابابيس غير منفّذ في هذا الملف، لذلك لا نعرض أسماء أو عطورًا وهمية.']);
function cleanRequestedPanelCopy(){sectionPanel.querySelectorAll('.modeHelp,.notice').forEach(el=>{if(removedPanelTexts.has(el.textContent.trim())){el.textContent='';el.hidden=true;}else if(el.textContent.trim()){el.hidden=false;}});}
const panelBeforeCopyRemoval=editSection;editSection=function(item){panelBeforeCopyRemoval(item);cleanRequestedPanelCopy();const watch=new MutationObserver(cleanRequestedPanelCopy);watch.observe(sectionPanel,{childList:true,subtree:true,characterData:true});sectionPanel.addEventListener('close',()=>watch.disconnect(),{once:true});};
