import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createVegaView,renderVega} from '../dist/index.js';
const bytes=text=>new TextEncoder().encode(text);

test('loaded JSON and metadata ingestion outcomes match recorded Vega while inline errors remain hard',async()=>{
  const cases=JSON.parse(await readFile(new URL('loaded-read-reference.json',import.meta.url),'utf8'));
  for(const fixture of cases){
    const logs=[];let calls=0;
    const view=createVegaView({signals:[{name:'rows',update:"data('t')"}],data:[{name:'t',url:'rows.json',format:fixture.format}]},{readFile:async()=>{calls++;return bytes(fixture.source)},onDiagnostic:message=>logs.push(message)});
    await view.render();await view.render();assert.deepEqual(view.signal('rows'),fixture.rows,fixture.name);assert.equal(calls,1,fixture.name);assert.equal(logs.length,Number(fixture.warning),fixture.name);if(logs.length)assert.match(logs[0],/^WARN Data ingestion failed rows.json /);
    const inline={data:[{name:'t',values:fixture.source,format:fixture.format}]};
    if(fixture.inlineError)await assert.rejects(renderVega(inline),undefined,fixture.name);else await renderVega(inline);
  }
});

test('loaded parse failure removes rows once and retries only on a new load generation',async()=>{
  const runtime={},logs=[];let calls=0;
  const spec={signals:[{name:'url',value:'a.json'},{name:'rows',update:"data('t')"},{name:'summary',update:"data('totals')"}],data:[{name:'t',url:{signal:'url'}},{name:'totals',source:'t',transform:[{type:'aggregate',ops:['count'],as:['count']}]}]};
  const view=createVegaView(spec,{runtime,onDiagnostic:message=>logs.push(message),readFile:async()=>bytes(++calls===2?'{bad':`[{"x":${calls}}]`)});
  await view.render();const original=view.signal('rows')[0];assert.equal(view.signal('summary')[0].count,1);
  view.signal('url','b.json');await view.render();assert.deepEqual(view.signal('rows'),[]);assert.equal(view.signal('summary')[0]?.count??0,0);assert.equal(logs.length,1);await view.render();assert.equal(calls,2);
  view.signal('url','b.json',{force:true});await view.render();assert.equal(calls,3);assert.equal(view.signal('rows')[0].x,3);assert.notEqual(view.signal('rows')[0],original);assert.equal(view.signal('summary')[0].count,1);assert.equal(Object.keys(runtime.files).length,1);
});

test('loaded parser depth and work limits remain hard and recover without publishing warnings',async()=>{
  const logs=[];
  const nested='['.repeat(129)+']'.repeat(129);
  await assert.rejects(renderVega({data:[{name:'t',url:'rows.json'}]},{readFile:async()=>bytes(nested),onDiagnostic:message=>logs.push(message)}),/DepthLimit|nesting/);assert.deepEqual(logs,[]);
  const runtime={},limits={maxOperations:100000,maxItems:10000};let calls=0;
  const view=createVegaView({data:[{name:'t',url:'rows.json'}]},{runtime,limits,readFile:async()=>{calls++;return bytes('[{},{}]')}});limits.maxOperations=0;await assert.rejects(view.render(),/limit/);assert.equal(Object.keys(runtime.files??{}).length,0);limits.maxOperations=100000;await view.render();assert.equal(calls,1);
});

test('malformed loaded bytes are preserved in fixed offline snapshots and warn once',async()=>{
  const runtime={},spec={signals:[{name:'rows',update:"data('t')"}],data:[{name:'t',url:'rows.json'}]};
  await createVegaView(spec,{runtime,readFile:async()=>bytes('{bad')}).render();const logs=[];
  const offline=createVegaView(spec,{runtime:{embeddedFiles:structuredClone(runtime.files)},readFile:()=>assert.fail('offline bytes must be retained'),onDiagnostic:message=>logs.push(message)});
  await offline.render();await offline.render();assert.deepEqual(offline.signal('rows'),[]);assert.equal(logs.length,1);assert.match(logs[0],/^WARN Data ingestion failed/);
});
