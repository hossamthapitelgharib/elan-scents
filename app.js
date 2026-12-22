(function(){
/* The version of the shared scripts is the one on this script's own address (/app.js?v=...): the page was stamped with it when it was served, so
   nothing is written into this file and it never changes just because the version did. */
var ASSET_V=((document.currentScript&&document.currentScript.src||'').match(/[?&]v=([0-9A-Za-z-]+)/)||[])[1]||'';
function loadScript(src, cb){
  var s=document.createElement('script');
  s.src=src;
  s.onload=cb;
  s.onerror=function(){console.error('failed to load',src)};
  document.head.appendChild(s);
}
function lockBodyScroll(lock){
  var body=document.body;
  if(!body)return;
  if(lock){
    if(body.classList.contains('sheet-open'))return;
    body.dataset.scrollY=String(window.scrollY||window.pageYOffset||0);
    body.classList.add('sheet-open');
    body.style.top='-'+body.dataset.scrollY+'px';
  }else{
    if(!body.classList.contains('sheet-open'))return;
    var y=parseInt(body.dataset.scrollY||'0',10)||0;
    body.classList.remove('sheet-open');
    body.style.top='';
    // the page scrolls smoothly (scroll-behavior in the stylesheet): put back at once, or the visitor watches it climb down from the top after the menu closes
    var root=document.documentElement,keep=root&&root.style?root.style.scrollBehavior:'';
    if(root&&root.style)root.style.scrollBehavior='auto';
    window.scrollTo(0,y);
    if(root&&root.style)root.style.scrollBehavior=keep;
  }
}
function syncBodyScroll(){
  var body=document.body;
  if(!body)return;
  var sheet=document.getElementById('sheet');
  var menu=document.getElementById('menu');
  var shouldLock=!!((sheet&&!sheet.hasAttribute('hidden'))||(menu&&menu.classList.contains('open')));
  lockBodyScroll(shouldLock);
}
function watchSheet(){
  var sheet=document.getElementById('sheet');
  var menu=document.getElementById('menu');
  if(!sheet&&!menu)return;
  var sync=syncBodyScroll;
  sync();
  try{
    var mo=new MutationObserver(sync);
    [menu,sheet].forEach(function(node){if(node)mo.observe(node,{attributes:true,attributeFilter:['hidden','style','class']});});
  }catch(e){}
  // also catch programmatic toggles via clicks on cart/fav/notif buttons
  document.addEventListener('click',function(){
    setTimeout(sync,0);
    setTimeout(sync,50);
    setTimeout(sync,200);
  },true);
}
function watchMenu(){
  var menu=document.getElementById('menu');
  if(!menu)return;
  syncBodyScroll();
  try{var mo=new MutationObserver(syncBodyScroll);mo.observe(menu,{attributes:true,attributeFilter:['class']});}catch(e){}
  var toggle=document.getElementById('mb');
  if(toggle)toggle.addEventListener('click',function(){setTimeout(syncBodyScroll,0);setTimeout(syncBodyScroll,50);});
}
function applyArtAndHero(){
  window.playHeroVideo=function(){
    var v=document.getElementById('heroVideo');
    if(!v)return;
    if(v.__elanHeroVisible===false||document.hidden){v.pause();return;}
    v.muted=true;
    var p=v.play();
    if(p&&p.catch)p.catch(function(){});
  };
  try{playHeroVideo();}catch(e){}
  document.addEventListener('click',function(e){
    var b=e.target.closest('[data-bc]');
    if(b&&!+b.dataset.bc){setTimeout(playHeroVideo,50);}
  },true);
  if(typeof render==='function'){try{render();}catch(e){}}
  watchSheet();
  watchMenu();
}
/* The store script (app-core.js) freezes and gives back the page through these two, so that every sheet and the menu keep the place the visitor was at (this file is a closure: its functions are not global). */
window.ElanPageLock={hold:function(){lockBodyScroll(true)},release:function(){syncBodyScroll()}};
var CORE='/app-core.js?v='+ASSET_V;
loadScript(CORE, applyArtAndHero);
})();
