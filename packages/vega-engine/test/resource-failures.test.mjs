import test from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView,renderVega} from '../dist/index.js';
const bytes=text=>new TextEncoder().encode(text);

test('recorded failed data loads warn once and cache empty rows by generation',async()=>{
  for(const dynamic of [false,true]){
    const runtime={},logs=[],paths=[];
    const spec={signals:[{name:'url',value:'a.json'},{name:'rows',update:"data('t')"}],data:[{name:'t',url:dynamic?{signal:'url'}:'a.json'}]};
    const view=createVegaView(spec,{runtime,onDiagnostic:message=>logs.push(message),readFile:async path=>{paths.push(path);if(paths.length===1)throw Error('unavailable');return bytes('[{"x":2}]');}});
    await view.render();assert.deepEqual(view.signal('rows'),[]);await view.render();
    view.signal('url','a.json');await view.render();assert.deepEqual(paths,['/a.json']);assert.equal(logs.length,1);assert.match(logs[0],/^WARN Loading failed.*a.json.*unavailable/);
    if(dynamic){view.signal('url','a.json',{force:true});await view.render();assert.equal(view.signal('rows')[0].x,2);assert.equal(paths.length,2);}
    assert.equal(Object.keys(runtime.files).length,1);
  }
});

test('failed reload removes loaded rows independently for datasets sharing a URL',async()=>{
  const runtime={},logs=[];let calls=0;
  const spec={signals:[{name:'prop',value:'a'},{name:'rows',update:"data('one')"},{name:'other',update:"data('two')"}],data:[{name:'one',url:'same.json',format:{property:{signal:'prop'}}},{name:'two',url:'same.json',format:{property:'a'}}]};
  const view=createVegaView(spec,{runtime,onDiagnostic:message=>logs.push(message),readFile:async()=>{if(++calls===3)throw Error('reload unavailable');return bytes('{"a":[{"x":1}],"b":[{"x":2}]}');}});
  await view.render();const old=view.signal('rows')[0],other=view.signal('other')[0];
  view.signal('prop','b');await view.render();assert.deepEqual(view.signal('rows'),[]);assert.equal(view.signal('other')[0],other);await view.render();assert.equal(calls,3);assert.equal(logs.length,1);
  view.signal('prop','a');await view.render();assert.equal(view.signal('rows')[0].x,1);assert.notEqual(view.signal('rows')[0],old);assert.equal(calls,4);assert.equal(Object.keys(runtime.files).length,2);
});

test('failed data receipts survive offline snapshots without invoking a capability',async()=>{
  const runtime={};const spec={signals:[{name:'rows',update:"data('t')"}],data:[{name:'t',url:'missing.json'}]};
  const view=createVegaView(spec,{runtime,readFile:async()=>{throw Error('offline missing')}});await view.render();
  const offline=createVegaView(spec,{runtime:{embeddedFiles:structuredClone(runtime.files)},readFile:()=>{assert.fail('cached failure must not reload')}});await offline.render();assert.deepEqual(offline.signal('rows'),[]);
});

test('official cancellation and budgets take precedence over callback rejection',async()=>{
  for(const kind of ['abort','budget']){
    const controller=new AbortController(),reason=Error('official stop'),callback=Error('callback rejection');let stopped=false;const runtime={};
    const view=createVegaView({data:[{name:'t',url:'rows.json'}]},{runtime,signal:controller.signal,checkBudget:()=>{if(stopped)throw reason},readFile:async()=>{if(kind==='abort')controller.abort(reason);else stopped=true;throw callback;}});
    await assert.rejects(view.render(),error=>error===reason);assert.equal(Object.keys(runtime.files).length,0);
  }
});

test('missing capabilities, invalid schemes, inline parser failures and image rejections stay hard',async()=>{
  await assert.rejects(renderVega({data:[{name:'t',url:'rows.json'}]}),/capability/);
  await assert.rejects(renderVega({data:[{name:'t',url:'ftp://example.test/rows.json'}]},{readFile:()=>assert.fail('unsupported scheme')}),/network|external/i);
  await assert.rejects(renderVega({data:[{name:'t',values:'{bad'}]}),/JSON/);
  const reason=Error('image unavailable');await assert.rejects(renderVega({marks:[{type:'image',encode:{update:{url:{value:'image.png'},width:{value:10},height:{value:10}}}}]},{readFile:async()=>{throw reason}}),error=>error===reason);
});

test('failed load receipt diagnostics acknowledge events before callbacks and do not replay',async()=>{
  const runtime={},reason=Error('diagnostic callback');let fail=false,diagnostics=0,reads=0;
  const view=createVegaView({signals:[{name:'url',value:'a',on:[{events:'click',update:"'b'"}]},{name:'clicks',value:0,on:[{events:'click',update:'clicks+1'}]},{name:'rows',update:"data('t')"},{name:'obj',value:{x:1}}],data:[{name:'t',url:{signal:'url'}}]},{runtime,readFile:async()=>{reads++;if(fail)throw Error('missing');return bytes('[]')},onDiagnostic:()=>{diagnostics++;throw reason}});
  await view.render();const obj=view.signal('obj');fail=true;await assert.rejects(view.dispatch({type:'click'}),error=>error===reason);assert.equal(runtime.inputAccepted,true);obj.x=9;obj.self=obj;
  await view.render();assert.equal(view.signal('clicks'),1);assert.equal(view.signal('obj'),obj);assert.equal(obj.self,obj);assert.equal(obj.x,9);assert.deepEqual(view.signal('rows'),[]);assert.equal(diagnostics,1);assert.equal(reads,2);
});

test('failed load receipt messages and diagnostics remain bounded and recoverable',async()=>{
  const limits={maxInputBytes:2000,maxOutputBytes:10000},runtime={};let reads=0;
  const view=createVegaView({data:[{name:'t',url:'missing.json'}]},{runtime,limits,readFile:async()=>{reads++;throw Error('x'.repeat(3000))}});
  await assert.rejects(view.render(),/input byte limit/);assert.equal(Object.keys(runtime.files).length,0);
  limits.maxInputBytes=10000;await view.render();await view.render();assert.equal(reads,2);assert.equal(Object.keys(runtime.files).length,1);
  let diagnostics=0;const warningView=createVegaView({data:[{name:'t',url:'missing.json'}]},{limits:{maxOutputBytes:100},readFile:async()=>{throw Error('x'.repeat(200))},onDiagnostic:()=>{diagnostics++}});
  await assert.rejects(warningView.render(),/output byte limit/);assert.equal(diagnostics,0);
});

test('callback return types and invalid UTF8 are not converted to failed data receipts',async()=>{
  for(const value of [undefined,null,'[]',new Uint8Array([255])]){
    const runtime={};await assert.rejects(createVegaView({data:[{name:'t',url:'rows.json'}]},{runtime,readFile:async()=>value}).render(),/Uint8Array|encoded data|encoding/);assert.equal(Object.keys(runtime.files).length,0);
  }
});

test('resource byte validation accepts native Uint8Array values from another realm',async()=>{
  const {runInNewContext}=await import('node:vm');
  const loaded=runInNewContext('new Uint8Array([91,93])');
  await renderVega({data:[{name:'t',url:'rows.json'}]},{readFile:async()=>loaded});
});
