import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {createVegaView} from '../dist/index.js';
const bytes=source=>new TextEncoder().encode(source);

test('recorded quoted CSV EOF cases agree for inline and loaded data',async()=>{
  const fixtures=JSON.parse(await readFile(new URL('csv-eof-reference.json',import.meta.url),'utf8'));
  for(const fixture of fixtures)for(const loaded of [false,true]){
    const warnings=[];const view=createVegaView({signals:[{name:'rows',update:"data('t')"}],data:[{name:'t',format:fixture.format,...(loaded?{url:'rows.csv'}:{values:fixture.source})}]},{readFile:async()=>bytes(fixture.source),onDiagnostic:message=>warnings.push(message)});
    await view.render();assert.deepEqual(view.signal('rows'),fixture.rows,JSON.stringify({fixture,loaded}));assert.deepEqual(warnings,[]);
  }
});

test('literal empty values bypass ingestion metadata while nonempty malformed JSON remains hard',async()=>{
  const fixtures=JSON.parse(await readFile(new URL('empty-values-reference.json',import.meta.url),'utf8'));
  for(const fixture of fixtures){
    const calls=[],logs=[];const view=createVegaView({signals:[...(fixture.signals??[]),{name:'rows',update:"data('t')"}],data:[{name:'t',...fixture.data}]},{readFile:async path=>{calls.push(path.slice(1));return bytes('[{"from":"loader"}]')},onDiagnostic:message=>logs.push(message)});
    if(fixture.error)await assert.rejects(view.render(),/JSON/,fixture.name);else{await view.render();await view.render();assert.deepEqual(view.signal('rows'),fixture.rows,fixture.name);}
    assert.deepEqual(calls,fixture.calls,fixture.name);assert.deepEqual(logs,[],fixture.name);
  }
});

test('ignored format changes preserve generated tuple identity and loaded empty JSON still warns',async()=>{
  const view=createVegaView({signals:[{name:'fmt',value:{type:'json'}},{name:'rows',update:"data('t')"}],data:[{name:'t',values:'',format:{signal:'fmt'},transform:[{type:'sequence',start:0,stop:2}]}]});
  await view.render();const rows=view.signal('rows').slice();view.signal('fmt',17);await view.render();assert.equal(view.signal('rows')[0],rows[0]);assert.equal(view.signal('rows')[1],rows[1]);
  const warnings=[];const loaded=createVegaView({signals:[{name:'rows',update:"data('t')"}],data:[{name:'t',url:'empty.json'}]},{readFile:async()=>bytes(''),onDiagnostic:message=>warnings.push(message)});await loaded.render();await loaded.render();assert.deepEqual(loaded.signal('rows'),[]);assert.equal(warnings.length,1);assert.match(warnings[0],/^WARN Data ingestion failed/);
});
