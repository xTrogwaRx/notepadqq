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
 async function startCompare(){key('ctrl+alt+c');await sleep(350);const dialog=cp.execFileSync('xdotool',['search','--onlyvisible','--name',process.env.NQQ_QA_LOCALE==='ru'?'^Сравнить открытые документы$':'^Compare Open Documents$'],{encoding:'utf8'}).trim().split(String.fromCharCode(10))[0];cp.execFileSync('xdotool',['windowfocus',dialog]);await selectPair(dialog);if(process.env.NQQ_QA_LOCALE==='ru')cp.execFileSync('python3',['tests/compare/capture-x11.py',process.env.NQQ_QA_ROOT,'1400','900',base+'/russian-options.png']);await acceptDialog(dialog);await until(()=>left.eval("!!document.querySelector('.nqq-compare-gutter')"),'comparison not enabled');}
 async function clearComparison(){const g=cp.execFileSync('xdotool',['getwindowgeometry','--shell',win],{encoding:'utf8'});const height=Number(g.match(/^HEIGHT=(\d+)/m)[1]);cp.execFileSync('xdotool',['mousemove','--window',win,'270',String(height-48),'click','1']);await until(()=>right.eval("!document.querySelector('.nqq-compare-gutter')"),'clear comparison failed');}
 if(process.env.NQQ_QA_LOCALE==='ru') {
   await startCompare();await aligned('Russian comparison');
   assert.equal(await left.eval('qaLastApply.labels.changed'),'Изменённая строка');
   assert.equal(await left.eval("document.querySelector('.nqq-compare-overview').getAttribute('aria-label')"),'Обзор различий. Для перехода используйте стрелки или клавиши Home и End.');
   const marker=await left.eval("Array.from(document.querySelectorAll('.nqq-compare-sign')).find(n=>n.textContent==='≠').title");
   assert.equal(marker,'Изменённая строка');
   key('ctrl+alt+Home');await sleep(200);
   assert.equal(await left.eval("document.querySelector('.nqq-compare-overview').getAttribute('aria-valuetext')"),'Различие 1 из 4');
   cp.execFileSync('python3',['tests/compare/capture-x11.py',process.env.NQQ_QA_ROOT,'1400','900',base+'/russian-comparison.png']);
   const oldToken=await right.eval('qaLastApply.token');
   key('alt+shift+Right');
   await until(()=>right.eval('qaLastApply.token!=='+JSON.stringify(oldToken)+'&&!!document.querySelector(".nqq-compare-overview")'),'Russian transfer recompare');
   assert.equal(await right.eval('editor.getLine(5)'),await left.eval('editor.getLine(5)'));
   await right.eval('editor.setValue('+JSON.stringify(beforeLeft)+');true');
   await until(()=>right.eval("document.querySelector('.nqq-compare-overview')&&document.querySelector('.nqq-compare-overview').getAttribute('aria-valuetext')==='Документы совпадают'"),'localized matching status');
   console.log('PASS Russian Qt dialog, translated WebEngine tooltips/overview/status, ≠ marker, transfer shortcut');
   for(const p of pages)p.ws.close();
   return;
 }
 await right.eval("editor.replaceRange('UNSAVED ', {line:5,ch:0}); true");await sleep(150);
 await startCompare();await aligned('insert/delete visual gaps');await settle();
 assert(await left.eval("!!editor.getLineHandle(25).widgets && editor.getLineHandle(25).widgets.some(w=>w.node.classList.contains('nqq-compare-spacer'))"),'left insertion spacer missing');
 assert(await right.eval("!!editor.getLineHandle(12).widgets && editor.getLineHandle(12).widgets.some(w=>w.node.classList.contains('nqq-compare-spacer'))"),'right deletion spacer missing');
 assert.equal(await left.eval("editor.getValue()"),beforeLeft);
 assert.equal(await right.eval("editor.getValue()"),beforeRight.replace('prefix NEW','UNSAVED prefix NEW'));
 assert.equal(await left.eval('isCleanOrForced(changeGeneration)'),true);assert.equal(await right.eval('isCleanOrForced(changeGeneration)'),false);
 for(const p of [left,right]){
   const ranges=await p.eval("editor.getAllMarks().filter(m=>m.className==='nqq-compare-inline').map(m=>m.find()).filter(r=>r&&r.from.line===5)");
   assert(ranges.length>=4,'multiple inline changes were merged');
   const text=await p.eval('editor.getLine(5)'),middle=text.indexOf('middle')+2;
   assert(!ranges.some(r=>r.from.ch<=middle&&r.to.ch>middle),'unchanged inline word highlighted');
   for(const r of ranges)for(const offset of [r.from.ch,r.to.ch])assert(offset===text.length||text.charCodeAt(offset)<0xdc00||text.charCodeAt(offset)>0xdfff,'split emoji surrogate');
 }
 assert(await left.eval("Array.from(document.querySelectorAll('.nqq-compare-sign')).some(n=>n.textContent==='≠')"),'changed line uses ≠');
 console.log('PASS separate inline changes, unchanged words, emoji boundaries and text/history preservation');
 cp.execFileSync('python3',['tests/compare/capture-x11.py',process.env.NQQ_QA_ROOT,'1400','900',base+'/comparison.png']);
 cp.execFileSync('xdotool',['mousemove','--window',win,'150','150','click','1']);
 key('ctrl+alt+End');await until(()=>left.eval("editor.getCursor().line===80 && document.querySelector('.nqq-compare-overview').getAttribute('aria-valuenow')==='4'"),'last difference');
 key('ctrl+alt+Home');await until(()=>left.eval('editor.getCursor().line===5'),'first difference');
 key('alt+Down');await until(()=>left.eval('editor.getCursor().line===12'),'next difference');
 key('alt+Up');await until(()=>left.eval('editor.getCursor().line===5'),'previous difference');
 console.log('PASS first/last and previous/next keyboard navigation');
 const point=await left.eval("(function(){var o=document.querySelector('.nqq-compare-overview'),r=o.getBoundingClientRect(),i=editor.getScrollInfo();return {x:r.left+5,y:r.top+r.height*editor.heightAtLine(12,'local')/(i.height-4)+1};})()");
 await left.call('Input.dispatchMouseEvent',{type:'mousePressed',x:point.x,y:point.y,button:'left',clickCount:1});await left.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x,y:point.y,button:'left',clickCount:1});
 await until(()=>left.eval("editor.getCursor().line===12 && document.querySelector('.nqq-compare-overview').getAttribute('aria-valuenow')==='2'"),'overview click navigation');
 console.log('PASS clickable overview and selected block indicator');
 await sleep(200);await left.eval('editor.scrollTo(null,editor.heightAtLine(100,"local")); true');
 await until(async()=>Math.abs((await left.eval('editor.getScrollInfo().top*devicePixelRatio'))-(await right.eval('editor.getScrollInfo().top*devicePixelRatio')))<1.6,'aligned scroll synchronization');
 console.log('PASS synchronized scrolling through aligned rows');
 for(const p of [left,right])await p.eval("editor.setOption('lineWrapping',true);true");
 await aligned('wrapped changed and common lines');await settle();
 cp.execFileSync('xdotool',['windowsize',win,'950','700']);await sleep(200);await aligned('window resize');
 cp.execFileSync('xdotool',['mousemove','--window',win,'475','250','mousedown','1']);await sleep(100);cp.execFileSync('xdotool',['mousemove','--window',win,'310','250']);await sleep(100);cp.execFileSync('xdotool',['mouseup','1']);
 await until(async()=>await left.eval('editor.getWrapperElement().clientWidth')<await right.eval('editor.getWrapperElement().clientWidth')-80,'unequal splitter widths');
 await aligned('unequal panel widths and wrapping');await settle();
 // Exercise the real Qt zoom command on the left pane only.
 cp.execFileSync('xdotool',['mousemove','--window',win,'140','150','click','1']);key('ctrl+plus');
 await until(async()=>Math.abs((await left.eval('devicePixelRatio'))-(await right.eval('devicePixelRatio')))>0.1,'independent pane zoom');
 await aligned('different pane zoom factors');await settle();
 cp.execFileSync('python3',['tests/compare/capture-x11.py',process.env.NQQ_QA_ROOT,'1400','900',base+'/wrapped-zoom.png']);
 key('ctrl+0');await aligned('restore zoom');
 await right.eval('editor.undo(); true');await aligned('recompare after Undo');
 assert.equal(await right.eval('isCleanOrForced(changeGeneration)'),true,'alignment changed Undo history');assert.equal(await right.eval("editor.getValue()"),beforeRight);
 console.log('PASS Undo after wrapping, resizing and zoom');
 await right.eval("editor.replaceRange('RAPID ',{line:5,ch:0});editor.setOption('lineWrapping',false);true");cp.execFileSync('xdotool',['windowsize',win,'1100','780']);
 await aligned('edit while layout changes');assert((await right.eval('editor.getLine(5)')).startsWith('RAPID '));
 await right.eval('editor.undo(); true');await aligned('Undo after simultaneous edit/layout');
 await right.eval('editor.setValue('+JSON.stringify('BEGIN RIGHT\n'+beforeRight+'\nEND RIGHT')+');true');await aligned('leading and EOF gaps');
 assert(await left.eval("editor.getLineHandle(0).widgets.some(w=>w.above&&w.node.classList.contains('nqq-compare-spacer'))"),'leading gap missing');
 assert(await left.eval("editor.getLineHandle(editor.lastLine()).widgets.some(w=>!w.above&&w.node.classList.contains('nqq-compare-spacer'))"),'EOF gap missing');
 console.log('PASS padding at the beginning and end of documents');
 await right.eval('editor.setValue('+JSON.stringify(beforeLeft)+');true');await aligned('matching documents');
 await until(()=>right.eval("!document.querySelector('.nqq-compare-added,.nqq-compare-removed,.nqq-compare-changed')"),'match decorations not cleared');
 await until(()=>right.eval("document.querySelector('.nqq-compare-overview') && document.querySelector('.nqq-compare-overview').getAttribute('aria-valuetext')==='Documents match'"),'matching overview status');
 // Translated physical records, with a separate blank insertion/deletion.
 const ja=['2,こんにちは<NEWLINE>元気ですか','2,新しいクエストです','2,準備してください','2,出発しましょう','2,素材を集めます','0,報酬を受け取ります'];
 const en=['2,Hello<NEWLINE>How are you','2,A new quest awaits','2,Prepare your equipment','2,Let us depart','2,Collect materials','0,Receive your rewards'];
 function withBlank(lines){const a=lines.slice();a.splice(4,0,'');return a.join('\r\n')+'\r\n';}
 function plain(lines){return lines.join('\r\n')+'\r\n';}
 async function userCase(a,b,side,label){
   await left.eval('editor.setValue('+JSON.stringify(a)+');true');await right.eval('editor.setValue('+JSON.stringify(b)+');true');
   await until(()=>left.eval("document.querySelector('.nqq-compare-overview')&&document.querySelector('.nqq-compare-overview').getAttribute('aria-valuemax')==='7'"),label+' line count');
   const types=await Promise.all([left.eval("Array.from({length:editor.lineCount()},(_,i)=>({text:editor.getLine(i),cls:editor.lineInfo(i).bgClass||''}))"),right.eval("Array.from({length:editor.lineCount()},(_,i)=>({text:editor.getLine(i),cls:editor.lineInfo(i).bgClass||''}))")]);
   assert(types[side][4].text===''&&types[side][4].cls.includes(side?'nqq-compare-added':'nqq-compare-removed'),label+' empty row classification');
   for(let pane=0;pane<2;pane++){
     assert.equal(types[pane].filter(r=>r.cls.includes('nqq-compare-changed')).length,6,label+' modified record count');
     assert.equal(types[pane].filter(r=>r.cls.includes('nqq-compare-added')||r.cls.includes('nqq-compare-removed')).length,pane===side?1:0,label+' inserted/deleted rows');
     assert(types[pane][0].text.includes('<NEWLINE>'),label+' literal marker altered');
   }
   key('ctrl+alt+Home');await until(()=>left.eval('editor.getCursor().line===0'),'first physical line');
   for(let n=1;n<=4;n++){key('alt+Down');await until(()=>left.eval("document.querySelector('.nqq-compare-overview').getAttribute('aria-valuenow')==='"+(n+1)+"'"),'linewise navigation '+n);}
   assert.equal(await left.eval('editor.getCursor().line'),4);assert.equal(await right.eval('editor.getCursor().line'),4);
   assert(await (side?left:right).eval("!!document.querySelector('.nqq-compare-gap-focus')"),'opposite blank gap selection');
   key('alt+Down');await until(()=>left.eval("document.querySelector('.nqq-compare-overview').getAttribute('aria-valuenow')==='6'"),'next record');
   assert.equal(await left.eval('editor.getCursor().line'),side===0?5:4);assert.equal(await right.eval('editor.getCursor().line'),side===1?5:4);
   console.log('PASS '+label+': 6 changed records + 1 separate blank line, CRLF, literal <NEWLINE>, individual navigation');
 }
 await userCase(withBlank(ja),plain(en),0,'synthetic Japanese -> English blank deletion');
 await userCase(plain(ja),withBlank(en),1,'synthetic Japanese -> English blank insertion');
 await userCase(plain(en),withBlank(ja),1,'synthetic English -> Japanese blank insertion');
 await userCase(withBlank(en),plain(ja),0,'synthetic English -> Japanese blank deletion');
 // Nonblank surplus records inside a completely modified paragraph.
 const old='head\nitem_1 = old red\nitem_2 = old green\nitem_3 = old blue\ntail';
 const newer='head\nitem_1 = new red\nEXTRA INSERTED RECORD\nitem_2 = new green\nitem_3 = new blue\ntail';
 await left.eval('editor.setValue('+JSON.stringify(old)+');true');await right.eval('editor.setValue('+JSON.stringify(newer)+');true');
 await until(()=>right.eval("(editor.lineInfo(2).bgClass||'').includes('nqq-compare-added')"),'middle nonblank insertion');
 assert.equal(await right.eval("Array.from({length:editor.lineCount()},(_,i)=>editor.lineInfo(i).bgClass||'').filter(c=>c.includes('nqq-compare-changed')).length"),3);
 console.log('PASS new nonblank record inside modified paragraph is an insertion');
 // Multiple adjacent additions share one efficient spacer but navigate individually.
 await left.eval("editor.setValue('head\\ntail');true");await right.eval("editor.setValue('head\\nA\\nB\\nC\\ntail');true");
 await until(()=>right.eval("document.querySelector('.nqq-compare-overview')&&document.querySelector('.nqq-compare-overview').getAttribute('aria-valuemax')==='3'"),'three separate additions');
 key('ctrl+alt+Home');key('alt+Down');await until(()=>right.eval('editor.getCursor().line===2'),'second added row');
 assert(await left.eval("!!document.querySelector('.nqq-compare-gap-focus')"),'selected row of merged spacer');
 console.log('PASS consecutive additions remain separately navigable inside a merged visual spacer');
 // Exercise the public transfer shortcuts in both directions with real Undo/Redo.
 async function mergePair(a,b) {
   const previousToken=await left.eval('qaLastApply.token');
   for(const [p,t] of [[left,a],[right,b]]) await p.eval('editor.setValue('+JSON.stringify(t)+');editor.clearHistory();true');
   await until(async()=>await left.eval('!!document.querySelector(".nqq-compare-overview")&&qaLastApply.token!=='+JSON.stringify(previousToken)+'&&qaLastApply.text==='+JSON.stringify(a))&&await right.eval('!!window.qaLastApply&&qaLastApply.text==='+JSON.stringify(b)),'merge comparison snapshots');
   key('ctrl+alt+Home');
   await until(()=>left.eval("document.querySelector('.nqq-compare-overview').getAttribute('aria-valuenow')==='1'"),'merge selection');
 }
 const mergeCases=[
   ['changed Unicode','a\nold😀\nz','a\nnew😃\nz'],
   ['added record','a\nz','a\nextra\nz'],
   ['removed record','a\nextra\nz','a\nz'],
   ['added blank','a\nz','a\n\nz'],
   ['removed blank','a\n\nz','a\nz'],
   ['leading line','extra\na','a'],
   ['EOF line','a\nextra','a'],
   ['final newline','a\n','a'],
   ['empty document','','translated\n']
 ];
 for(const [label,a,b] of mergeCases)for(const toRight of [true,false]){
   await mergePair(a,b);
   const source=toRight?left:right,target=toRight?right:left,original=toRight?b:a,expected=toRight?a:b;
   key(toRight?'alt+shift+Right':'alt+shift+Left');
   await until(()=>target.eval('editor.getValue()==='+JSON.stringify(expected)),label+' copy result');
   assert.equal(await source.eval('editor.getValue()'),expected,'source modified by transfer');
   await until(()=>target.eval("document.querySelector('.nqq-compare-overview')&&qaLastApply.hunks.length===0"),'recompare after transfer');
   await target.eval('editor.undo();true');
   assert.equal(await target.eval('editor.getValue()'),original,'transfer not one Undo step');
   await target.eval('editor.redo();true');
   assert.equal(await target.eval('editor.getValue()'),expected,'transfer Redo');
   console.log('PASS merge '+label+(toRight?' left -> right':' right -> left')+', source intact, one Undo/Redo');
 }
 await mergePair('', 'translated');
 key('ctrl+alt+End');await sleep(200);
 key('alt+shift+Left');await sleep(400);
 assert.equal(await left.eval('editor.getValue()'),'','empty display-line deletion changed text');
 key('alt+shift+Right');
 await until(()=>right.eval("editor.getValue()==='translated\\n'"),'no-op transfer left actions locked');
 console.log('PASS no-op empty display-line transfer leaves commands available');
 await mergePair('a\nold\nz','a\nnew\nz');
 await right.eval("editor.replaceRange('typed',{line:1,ch:0},{line:1,ch:3},'+input');true");
 await until(()=>right.eval("qaLastApply.text==='a\\ntyped\\nz'"),'typed before merge');
 key('ctrl+alt+Home');await sleep(150);key('alt+shift+Right');
 await until(()=>right.eval("editor.getValue()==='a\\nold\\nz'"),'merge after typing');
 await right.eval("editor.replaceRange(' AFTER',{line:1,ch:3},null,'+input');editor.undo();true");
 assert.equal(await right.eval('editor.getValue()'),'a\nold\nz','typing after merge fused with merge');
 await right.eval('editor.undo();true');assert.equal(await right.eval('editor.getValue()'),'a\ntyped\nz','typing before merge fused with merge');
 await right.eval('editor.undo();true');assert.equal(await right.eval('editor.getValue()'),'a\nnew\nz','prior typing history lost');
 console.log('PASS merge history isolated from preceding/following typing');
 await mergePair('a\nold\nz','a\nnew\nz');
 await right.eval("editor.setOption('readOnly',true);true");key('alt+shift+Right');await sleep(500);
 assert.equal(await right.eval('editor.getValue()'),'a\nnew\nz','read-only destination overwritten');
 await right.eval("editor.setOption('readOnly',false);true");
 const staleToken=await right.eval('qaLastApply.token');
 await right.eval("NqqCompare.command('merge',{token:qaLastApply.token,expected:'stale text',text:'WRONG'});true");
 await until(()=>right.eval('qaLastApply.token!=='+JSON.stringify(staleToken)),'stale merge did not recompare');
 assert.equal(await right.eval('editor.getValue()'),'a\nnew\nz','stale destination overwritten');
 console.log('PASS read-only and stale-snapshot transfer rejection');
 await clearComparison();
 for(const p of [left,right])assert(await p.eval("(function(){var n=0;editor.eachLine(l=>(l.widgets||[]).forEach(w=>{if(w.node.classList.contains('nqq-compare-spacer'))++n}));return n===0&&!document.querySelector('.nqq-compare-overview')&&!editor.getAllMarks().some(m=>m.className==='nqq-compare-inline');})()"),'comparison decorations leaked after clear');
 console.log('PASS clearing removes all spacers, inline marks and overview');
 for(const [p,text]of [[left,beforeLeft],[right,beforeRight]])await p.eval('editor.setValue('+JSON.stringify(text)+');UiDriver.messageReceived("C_CMD_MARK_CLEAN",0);true');
 await sleep(200);cp.execFileSync('xdotool',['windowfocus',win]);await startCompare();await aligned('restart comparison');
 cp.execFileSync('xdotool',['mousemove','--window',win,'120','150','click','1']);key('ctrl+w');
 await until(()=>right.eval("!document.querySelector('.nqq-compare-overview')"),'closed tab retained comparison');
 assert.equal(fs.readFileSync(base+'/left.txt','utf8'),beforeLeft);assert.equal(fs.readFileSync(base+'/right.txt','utf8'),beforeRight);
 console.log('PASS tab closure and unchanged files on disk');
 for(const p of pages)p.ws.close();
 console.log('PASS all comparison integration checks');
})().catch(e=>{console.error(e.stack);try{cp.execFileSync('python3',['tests/compare/capture-x11.py',process.env.NQQ_QA_ROOT,'1400','900',base+'/failure.png']);}catch(_){}process.exit(1);});
