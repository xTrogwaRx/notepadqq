const fs = require('node:fs');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const base = process.env.NQQ_QA_DIR || process.cwd() + '/build/compare-integration';
let win = process.env.NQQ_QA_WINDOW;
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
 const config=base+'/config/Notepadqq/Notepadqq.ini';
 let saved=[false,false,false],restarted;
 process.on('exit',()=>{if(restarted)restarted.kill();});
 async function openOptions(bits,accept=true,capture=false){
   const token=await left.eval('(window.qaLastApply||{}).token||""');
   key('ctrl+alt+c');await sleep(250);
   const dialog=cp.execFileSync('xdotool',['search','--onlyvisible','--name','^Compare Open Documents$'],{encoding:'utf8'}).trim().split(String.fromCharCode(10))[0];
   cp.execFileSync('xdotool',['windowfocus',dialog]);await selectPair(dialog);
   for(let i=0;i<3;i++){
     cp.execFileSync('xdotool',['key','--clearmodifiers','Tab']);
     if(bits[i]!==saved[i])cp.execFileSync('xdotool',['key','--clearmodifiers','space']);
   }
   if(capture)cp.execFileSync('python3',['tests/compare/capture-x11.py',process.env.NQQ_QA_ROOT,'1400','900',base+'/ignore-options.png']);
   if(!accept){cp.execFileSync('xdotool',['key','Escape']);await sleep(150);return;}
   await acceptDialog(dialog);saved=bits.slice();
   await until(()=>left.eval('!!document.querySelector(".nqq-compare-overview")&&qaLastApply.token!=='+JSON.stringify(token)),'new option result');
 }
 async function setText(a,b){
   for(const[p,t]of[[left,a],[right,b]])await p.eval('editor.setValue('+JSON.stringify(t)+');true');
   await until(async()=>await left.eval('!!document.querySelector(".nqq-compare-overview")&&qaLastApply.text==='+JSON.stringify(a))&&await right.eval('!!document.querySelector(".nqq-compare-overview")&&qaLastApply.text==='+JSON.stringify(b)),'updated comparison');
 }
 async function count(n){assert.equal(await left.eval('qaLastApply.hunks.length'),n);}
 await openOptions([false,false,false]);await aligned('default exact comparison');
 await setText('head\n A \t B \ntail','head\nAB\ntail');await count(1);
 await openOptions([true,false,false]);await count(0);
 await setText('head\nAB\ntail','head\nab\ntail');await count(1);
 await openOptions([true,true,false]);await count(0);
 console.log('PASS whitespace/case options independently control matching');
 await setText('head\n\n \t\n old \nTAIL\n','head\nold\nTAIL');
 await openOptions([false,false,true]);await count(1);
 assert.equal(await left.eval('qaLastApply.hunks[0].leftStart'),3);
 assert.equal(await right.eval('qaLastApply.hunks[0].rightStart'),1);
 await openOptions([true,false,true]);await count(0);
 console.log('PASS ignored empty/whitespace-only rows and final newline retain physical row anchors');
 const originalA='anchor\n\n  aA X bb\t\nEND\n',originalB='anchor\nAA Y BB\nEND';
 await setText(originalA,originalB);await openOptions([true,true,true],true,true);await count(1);
 await aligned('ignored blanks with substantive change',['anchor','END']);
 assert.equal(await left.eval('qaLastApply.hunks[0].leftStart'),2);
 assert.equal(await right.eval('qaLastApply.hunks[0].rightStart'),1);
 assert.deepEqual(await left.eval('editor.getAllMarks().filter(m=>m.className==="nqq-compare-inline").map(m=>m.find()).filter(Boolean).map(r=>[r.from.line,r.from.ch,r.to.ch])'),[[2,5,6]]);
 assert.deepEqual(await right.eval('editor.getAllMarks().filter(m=>m.className==="nqq-compare-inline").map(m=>m.find()).filter(Boolean).map(r=>[r.from.line,r.from.ch,r.to.ch])'),[[1,3,4]]);
 key('ctrl+alt+Home');await until(()=>left.eval('editor.getCursor().line===2'),'filtered navigation');
 key('alt+shift+Right');
 await until(()=>right.eval('editor.getValue()==='+JSON.stringify('anchor\n  aA X bb\t\nEND')),'filtered transfer used normalized text');
 await until(()=>right.eval('!!document.querySelector(".nqq-compare-overview")&&qaLastApply.hunks.length===0'),'filtered transfer recompare');
 assert.equal(await left.eval('editor.getValue()'),originalA);
 assert.equal(await right.eval('document.querySelector(".nqq-compare-overview").getAttribute("aria-valuetext")'),'No differences with ignore options');
 await right.eval('editor.undo();true');
 await until(()=>right.eval('!!document.querySelector(".nqq-compare-overview")&&qaLastApply.hunks.length===1'),'filtered Undo');
 assert.equal(await right.eval('editor.getValue()'),originalB);
 console.log('PASS precise inline offsets, aligned ignored gaps, navigation, raw-text transfer and Undo');
 await until(()=>fs.readFileSync(config,'utf8').includes('IgnoreEmptyLines=true'),'settings flush');
 const savedIni=fs.readFileSync(config,'utf8');
 for(const k of ['IgnoreWhitespace','IgnoreCase','IgnoreEmptyLines'])assert(savedIni.includes(k+'=true'));
 await openOptions([false,false,false],false);await count(1);
 for(const k of ['IgnoreWhitespace','IgnoreCase','IgnoreEmptyLines'])assert(fs.readFileSync(config,'utf8').includes(k+'=true'));
 console.log('PASS accepted options saved; cancelling leaves both options and active comparison unchanged');
 // Shut down and launch the actual application again with the same isolated profile.
 for(const[p,t]of[[left,beforeLeft],[right,beforeRight]])await p.eval('editor.setValue('+JSON.stringify(t)+');UiDriver.messageReceived("C_CMD_MARK_CLEAN",0);true');
 await sleep(500);key('alt+f');cp.execFileSync('xdotool',['key','--clearmodifiers','x']);
 await until(async()=>{try{await fetch('http://127.0.0.1:9357/json');return false;}catch(e){return true;}},'application did not exit');
 for(const p of pages)p.ws.close();pages.length=0;
 const restartLog=fs.openSync(base+'/restart.log','w');
 restarted=cp.spawn(process.env.NQQ_COMPARE_BINARY,['--allow-root'],{env:process.env,stdio:['ignore',restartLog,restartLog]});
 left=right=null;
 const attached=new Map();
 await until(async()=>{
   const all=await(await fetch('http://127.0.0.1:9357/json')).json();
   for(const t of all){
     let p=attached.get(t.id);
     if(!p){p=await Page.connect(t.webSocketDebuggerUrl);attached.set(t.id,p);pages.push(p);}
     const text=await p.eval('typeof editor!=="undefined"&&editor?editor.getValue():""');
     if(text.includes('prefix OLD'))left=p;
     if(text.includes('prefix NEW'))right=p;
   }
   return left&&right;
 },'restarted fixture editors',30000);
 win=await until(()=>{try{return cp.execFileSync('xdotool',['search','--onlyvisible','--name','(left|right).txt.*Notepadqq'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim().split(String.fromCharCode(10))[0];}catch(e){return false;}},'restarted window visible',30000);
 cp.execFileSync('xdotool',['windowsize',win,'1350','820']);
 for(const p of [left,right])await p.eval(`window.qaMetricCount=0;window.qaOldSend=UiDriver.sendMessage;UiDriver.sendMessage=function(m,d){if(m==='J_EVT_COMPARE_METRICS'){++window.qaMetricCount;window.qaLastMetrics=d;}return window.qaOldSend.call(UiDriver,m,d);};window.qaOldCommand=NqqCompare.command;NqqCompare.command=function(n,d){if(n==='apply')window.qaLastApply=d;if(n==='align')window.qaLastAlign=d;return window.qaOldCommand(n,d);};true`);
 for(const[p,t]of[[left,' A\n\nB \t\n'],[right,'a\nb']])await p.eval('editor.setValue('+JSON.stringify(t)+');true');
 // saved[] still describes all enabled flags. Accept without touching them.
 await openOptions(saved);await count(0);
 console.log('PASS options restored from disk after a full application restart');
 for(const p of pages)p.ws.close();restarted.kill();restarted=null;
 assert.equal(fs.readFileSync(base+'/left.txt','utf8'),beforeLeft);assert.equal(fs.readFileSync(base+'/right.txt','utf8'),beforeRight);
 console.log('PASS all ignore-options integration checks');
})().catch(e=>{console.error(e.stack);try{cp.execFileSync('python3',['tests/compare/capture-x11.py',process.env.NQQ_QA_ROOT,'1400','900',base+'/failure.png']);}catch(_){}process.exit(1);});
