const fs = require('node:fs');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const base = process.env.NQQ_QA_DIR || process.cwd() + '/build/compare-integration';
const win = process.env.NQQ_QA_WINDOW;
function key(keys, window = win) {
 cp.execFileSync('xdotool', ['windowfocus','--sync',window]);
 Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,120);
 cp.execFileSync('xdotool', ['key','--clearmodifiers','--delay','60',keys]);
}
async function selectPair(dialog) {
 await sleep(200);
 // choose() focuses the left document selector, independently of dialog height.
 cp.execFileSync('xdotool',['key','--clearmodifiers','Home','Tab','End']);
}
async function acceptDialog(dialog) {
 const g=cp.execFileSync('xdotool',['getwindowgeometry','--shell',dialog],{encoding:'utf8'});
 const w=Number(g.match(/^WIDTH=(\d+)/m)[1]),h=Number(g.match(/^HEIGHT=(\d+)/m)[1]);
 cp.execFileSync('xdotool',['mousemove','--window',dialog,String(w-45),String(h-23),'click','1']);
 await sleep(200);cp.execFileSync('xdotool',['windowfocus',win]);
}
async function until(fn, message, timeout = 15000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch(e) { last = e; } await sleep(150); }
  throw new Error(message + (last ? ': ' + last.message : ''));
}
class Page {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map();
    ws.onmessage = e => { const r=JSON.parse(e.data); const p=this.pending.get(r.id); if(p) { this.pending.delete(r.id); r.error ? p.reject(new Error(JSON.stringify(r.error))) : p.resolve(r.result); }};
  }
  static async connect(url) { const ws = new WebSocket(url); await new Promise((res,rej)=>{ws.onopen=res;ws.onerror=rej;});return new Page(ws); }
  call(method,params) { return new Promise((resolve,reject)=>{const id=++this.id;this.pending.set(id,{resolve,reject});this.ws.send(JSON.stringify({id,method,params}));setTimeout(()=>{if(this.pending.delete(id))reject(new Error('CDP timeout'));},8000).unref();}); }
  async eval(expression) {const r=await this.call('Runtime.evaluate',{expression,returnByValue:true});if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value;}
}
(async()=>{
 const targets=await until(async()=>{const r=await fetch('http://127.0.0.1:9357/json');const a=await r.json();return a.length>=2?a:null;},'missing editor targets');
 let left,right;const pages=[];
 for(const target of targets){const p=await Page.connect(target.webSocketDebuggerUrl);pages.push(p);const text=await p.eval("typeof editor === 'undefined' || !editor ? '' : editor.getValue()");if(text.includes('prefix OLD'))left=p;if(text.includes('prefix NEW'))right=p;}
 assert(left && right,'both source editors loaded');
 const beforeLeft=await left.eval("editor.getValue()"),beforeRight=await right.eval("editor.getValue()");
 const samples=['COMPARE SAMPLE — 日本語 😀','unchanged row 013','unchanged row 025','unchanged row 061','unchanged row 081','unchanged row 100','unchanged row 179'];
 for(const p of [left,right])await p.eval(`window.qaMetricCount=0;window.qaOldSend=UiDriver.sendMessage;UiDriver.sendMessage=function(m,d){if(m==='J_EVT_COMPARE_METRICS'){++window.qaMetricCount;window.qaLastMetrics=d;}return window.qaOldSend.call(UiDriver,m,d);};window.qaOldCommand=NqqCompare.command;NqqCompare.command=function(n,d){if(n==='apply')window.qaLastApply=d;if(n==='align')window.qaLastAlign=d;return window.qaOldCommand(n,d);};true`);
 async function positions(p,texts) {return p.eval(`(${JSON.stringify(texts)}).map(function(text){var lines=editor.getValue().split(String.fromCharCode(10)),line=lines.indexOf(text);return line<0?null:editor.heightAtLine(line,'local')*window.devicePixelRatio;})`);}
 async function aligned(label,texts=samples) {
   let last=[];
   try {await until(async()=>{const a=await positions(left,texts),b=await positions(right,texts);last=a.map((v,i)=>[v,b[i]]);return a.every((v,i)=>v!==null&&b[i]!==null&&Math.abs(v-b[i])<1.6);},label+' alignment');}catch(e){console.error('Coordinates '+JSON.stringify(last));console.error('Metrics '+JSON.stringify(await left.eval('({scale:devicePixelRatio,count:qaMetricCount,height:editor.getScrollInfo().height})'))+' / '+JSON.stringify(await right.eval('({scale:devicePixelRatio,count:qaMetricCount,height:editor.getScrollInfo().height})')));for(const p of [left,right]) console.error('DETAIL '+JSON.stringify(await p.eval("(function(){var m=qaLastMetrics,a=qaLastAlign,l=qaLastApply;return [0,5,60,80,81,99,100,179].map(function(n){var row=l.lines.indexOf(n),h=editor.getLineHandle(n),pred=m.paddingTop+a.leading+a.heights.slice(0,row).reduce((x,y)=>x+y,0);return {n:n,row:row,metric:m.heights[row],plan:a.heights[row],pad:a.padding[row],raw:h.height,widgets:(h.widgets||[]).map(w=>({height:w.height,rect:w.node.getBoundingClientRect().height,offset:w.node.parentNode?w.node.parentNode.offsetHeight:0})),actual:editor.heightAtLine(n,'local'),pred:pred};});})()")));throw e;}
   const a=await positions(left,texts),b=await positions(right,texts);
   console.log('PASS '+label+' (max alignment error '+Math.max(...a.map((v,i)=>Math.abs(v-b[i]))).toFixed(2)+'px)');
 }
 async function settle() {await sleep(500);const a=await left.eval('window.qaMetricCount'),b=await right.eval('window.qaMetricCount');await sleep(700);assert((await left.eval('window.qaMetricCount'))-a<=2,'left layout feedback loop');assert((await right.eval('window.qaMetricCount'))-b<=2,'right layout feedback loop');}
 async function startCompare(){key('ctrl+alt+c');await sleep(350);const dialog=cp.execFileSync('xdotool',['search','--onlyvisible','--name',process.env.NQQ_QA_LOCALE==='ru'?'^Сравнить открытые документы$':'^Compare Open Documents$'],{encoding:'utf8'}).trim().split(String.fromCharCode(10))[0];cp.execFileSync('xdotool',['windowfocus',dialog]);await selectPair(dialog);await acceptDialog(dialog);await until(()=>left.eval("!!document.querySelector('.nqq-compare-gutter')"),'comparison not enabled');}
 async function clearComparison(){const g=cp.execFileSync('xdotool',['getwindowgeometry','--shell',win],{encoding:'utf8'});const height=Number(g.match(/^HEIGHT=(\d+)/m)[1]);cp.execFileSync('xdotool',['mousemove','--window',win,'270',String(height-48),'click','1']);await until(()=>right.eval("!document.querySelector('.nqq-compare-gutter')"),'clear comparison failed');}
 await startCompare();await aligned('baseline tab comparison');
 key('ctrl+alt+Home');await until(()=>left.eval('!!document.querySelector(".nqq-compare-current")'),'initial selection');
 cp.execFileSync('xdotool',['mousemove','--window',win,'120','150','click','1']);key('ctrl+n');
 await until(async()=>await left.eval('!document.querySelector(".nqq-compare-overview")')&&await right.eval('!document.querySelector(".nqq-compare-overview")'),'comparison did not pause on unrelated tab');
 let unrelated;
 await until(async()=>{
   const all=await(await fetch('http://127.0.0.1:9357/json')).json();
   for(const t of all){
     const p=await Page.connect(t.webSocketDebuggerUrl);
     const active=await p.eval('typeof editor!=="undefined"&&!!editor&&editor.getValue()===""&&document.hasFocus()');
     if(active){unrelated=p;pages.push(p);return true;}
     p.ws.close();
   }
   return false;
 },'new focused editor target missing');
 await unrelated.eval('editor.setValue("UNRELATED tab");UiDriver.messageReceived("C_CMD_MARK_CLEAN",0);true');
 key('alt+shift+Right');await sleep(300);
 assert.equal(await unrelated.eval('editor.getValue()'),'UNRELATED tab');
 assert.equal(await left.eval('editor.getValue()'),beforeLeft);assert.equal(await right.eval('editor.getValue()'),beforeRight);
 assert(await right.eval('!document.querySelector(".nqq-compare-overview")'),'hidden shortcut restored comparison');
 console.log('PASS unrelated tab pauses both presentations and disables transfer');
 cp.execFileSync('xdotool',['mousemove','--window',win,'45','65','click','1']);
 await until(async()=>await left.eval('!!document.querySelector(".nqq-compare-overview")')&&await right.eval('!!document.querySelector(".nqq-compare-overview")'),'comparison did not resume');
 await aligned('resume original tabs');
 assert(await left.eval('!!document.querySelector(".nqq-compare-current")'),'selection not restored');
 console.log('PASS original pair resumes with selected difference preserved');
 cp.execFileSync('xdotool',['mousemove','--window',win,'45','65','mousedown','1']);await sleep(150);
 cp.execFileSync('xdotool',['mousemove','--window',win,'160','65']);await sleep(150);
 cp.execFileSync('xdotool',['mousemove','--window',win,'210','65']);await sleep(150);
 cp.execFileSync('xdotool',['mouseup','1']);await sleep(300);
 assert(await left.eval('!!document.querySelector(".nqq-compare-overview")'),'reordering ended comparison');
 console.log('PASS reordering tabs preserves the original pair');
 async function moveOther(){
   // Use the View menu rather than a tab position that may have changed on drag.
   cp.execFileSync('xdotool',['mousemove','--window',win,'120','150','click','1']);
   key('alt+v');await sleep(150);
   cp.execFileSync('xdotool',['key','--clearmodifiers','m']);await sleep(150);
   cp.execFileSync('python3',['tests/compare/capture-x11.py',process.env.NQQ_QA_ROOT,'1400','900',base+'/tab-move-menu.png']);
   cp.execFileSync('xdotool',['key','--clearmodifiers','m']);
 }
 // Moving the compared document keeps the unrelated source pane.
 await moveOther();
 await until(async()=>await left.eval('!document.querySelector(".nqq-compare-overview")')&&await right.eval('!document.querySelector(".nqq-compare-overview")'),'Move to Other View retained comparison in one pane');
 for(const p of [left,right])assert(await p.eval('!document.querySelector(".nqq-compare-gutter")&&!editor.getAllMarks().some(m=>m.className==="nqq-compare-inline")'),'transfer leaked comparison decorations');
 console.log('PASS Move to Other View clears comparison when both documents share a pane');
 // Remove the unrelated document, so the next move also deletes the empty pane.
 cp.execFileSync('xdotool',['mousemove','--window',win,'100','150','click','1']);key('ctrl+w');await sleep(300);
 await startCompare();await aligned('restart after moving tabs');
 await moveOther();
 await until(async()=>await left.eval('!document.querySelector(".nqq-compare-overview")')&&await right.eval('!document.querySelector(".nqq-compare-overview")'),'empty-pane transfer retained comparison');
 console.log('PASS moving the last compared tab and deleting its empty pane clears comparison');
 await startCompare();await aligned('restart after pane removal');
 assert.equal(await left.eval('editor.getValue()'),beforeLeft);assert.equal(await right.eval('editor.getValue()'),beforeRight);
 assert.equal(fs.readFileSync(base+'/left.txt','utf8'),beforeLeft);assert.equal(fs.readFileSync(base+'/right.txt','utf8'),beforeRight);
 console.log('PASS tab operations preserve file text and allow a fresh comparison');
 for(const p of pages)p.ws.close();
 console.log('PASS all tab lifecycle integration checks');
})().catch(e=>{console.error(e.stack);try{cp.execFileSync('python3',['tests/compare/capture-x11.py',process.env.NQQ_QA_ROOT,'1400','900',base+'/failure.png']);}catch(_){}process.exit(1);});
