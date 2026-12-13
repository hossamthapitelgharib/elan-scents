
// Remove only the requested label text; retain the selection-mode control.
const panelBeforeModeLabelRemoval=editSection;
editSection=function(item){panelBeforeModeLabelRemoval(item);sectionPanel.querySelectorAll('label').forEach(label=>{if(!label.querySelector('select'))return;Array.from(label.childNodes).forEach(node=>{if(node.nodeType===Node.TEXT_NODE&&node.textContent.trim()==='طريقة الاختيار')node.remove();});});};
