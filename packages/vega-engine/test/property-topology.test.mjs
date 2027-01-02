import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
import {createVegaView,renderVega} from '../dist/index.js';
const bytes=value=>new TextEncoder().encode(typeof value==='string'?value:JSON.stringify(value));

test('recorded property traversal and TopoJSON semantics distinguish loaded warnings from inline errors',async()=>{
  const cases=JSON.parse(await readFile(new URL('property-topology-reference.json',import.meta.url),'utf8'));
  for(const c of cases){
    const logs=[];let calls=0;const view=createVegaView({signals:[{name:'rows',update:"data('t')"}],data:[{name:'t',url:'rows.json',format:c.format}]},{readFile:async()=>{calls++;return bytes(c.source)},onDiagnostic:message=>logs.push(message)});
    await view.render();await view.render();assert.deepEqual(view.signal('rows'),c.rows,c.name);assert.equal(calls,1,c.name);assert.equal(logs.length,Number(c.warning),c.name);if(c.warning)assert.match(logs[0],/^WARN Data ingestion failed/);
    const inline={data:[{name:'t',values:c.source,format:c.format}]};if(c.inlineError)await assert.rejects(renderVega(inline),undefined,c.name);else await renderVega(inline);
  }
});

test('invalid loaded property generations clear rows and recover with fresh tuple identity',async()=>{
  const logs=[];let calls=0;const view=createVegaView({signals:[{name:'prop',value:'a'},{name:'rows',update:"data('t')"}],data:[{name:'t',url:'rows.json',format:{property:{signal:'prop'}}}]},{readFile:async()=>{calls++;return bytes({a:[{x:1}]})},onDiagnostic:message=>logs.push(message)});
  await view.render();const original=view.signal('rows')[0];view.signal('prop','missing.x');await view.render();assert.deepEqual(view.signal('rows'),[]);await view.render();assert.equal(calls,2);assert.equal(logs.length,1);
  view.signal('prop','a');await view.render();assert.equal(view.signal('rows')[0].x,1);assert.notEqual(view.signal('rows')[0],original);assert.equal(calls,3);
});

test('inline property failure can recover without replacing retained source tuples',async()=>{
  const view=createVegaView({signals:[{name:'prop',value:'a'},{name:'rows',update:"data('t')"}],data:[{name:'t',values:{a:[{x:1}]},format:{property:{signal:'prop'}}}]});
  await view.render();const original=view.signal('rows')[0];view.signal('prop','missing');await assert.rejects(view.render(),/null|undefined/);view.signal('prop','a');await view.render();assert.equal(view.signal('rows')[0],original);
});

test('unsupported TopoJSON coordinate shapes remain hard without ingestion warnings',async()=>{
  const logs=[];await assert.rejects(renderVega({data:[{name:'t',url:'rows.json',format:{type:'topojson',feature:'x'}}]},{readFile:async()=>bytes({objects:{x:{type:'Point',coordinates:[2]}},arcs:[]}),onDiagnostic:message=>logs.push(message)}),/TopoJSON point/);assert.deepEqual(logs,[]);
});
