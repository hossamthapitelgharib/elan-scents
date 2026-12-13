
// Requested sidebar height and context-menu cleanup only.
const tallerPerfumeSidebar=document.createElement('style');tallerPerfumeSidebar.textContent='.sectionPanelClean .manualResults{min-height:300px!important;max-height:420px!important}@media(max-width:650px){.sectionPanelClean .manualResults{min-height:220px!important;max-height:330px!important}}';document.head.append(tallerPerfumeSidebar);
const menuBeforeTwoRemovals=showMenu;showMenu=function(e){menuBeforeTwoRemovals(e);Array.from(menu.children).forEach(button=>{if(['تعريف العنصر ومصدر بياناته','إعدادات السيكشن'].includes(button.textContent.trim()))button.remove();});const rect=menu.getBoundingClientRect();menu.style.top=Math.max(4,Math.min(e.clientY,innerHeight-rect.height-8))+'px';};
