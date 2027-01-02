import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './temporal-domain-reference.json' with {type:'json'};

const decode=x=>Array.isArray(x)?x.map(decode):x?.type==='number'?Number(x.value):x?.type==='date'?new Date(decode(x.value)):x;
const numeric=x=>Array.isArray(x)?x.map(numeric):x instanceof Date?+x:x;
const spec=c=>({...c.spec,signals:[{name:'input',value:2},{name:'d',update:"domain('s')"},{name:'m',update:"scale('s',4)"}]});

test('temporal domains round after original option ordering without setter TimeClip',async()=>{
 const failures=[];
 for(const c of fixture.cases) {
  const view=createVegaView(spec(c));
  try {
   const held=decode(c.input);view.signal('input',held);await view.render();
   assert.deepEqual(numeric(view.signal('d')),numeric(decode(c.getterDomain)),c.id+' getter domain');
   assert.deepEqual(view.signal('m'),decode(c.mapped),c.id+' map');
   assert.equal(view.signal('input'),held,c.id+' retained input');
  } catch(error) { failures.push(c.id+': '+error.message); }
 }
 assert.deepEqual(failures,[]);
});

test('temporal domain fractional retained inputs and force use the same setter',async()=>{
 for(const kind of ['time','utc'])for(const route of ['domain','domainRaw','domainMid']) {
  const rows=fixture.cases.filter(c=>c.kind===kind&&c.route===route&&['half','negative-half','below-half','string-half','array-half','Date-half','beyond-TimeClip'].some(id=>c.id===`${kind}/${route}/${id}`));
  const view=createVegaView(spec(rows[0]));
  for(const c of rows) {
   const held=decode(c.input);view.signal('input',held);await view.render();
   assert.deepEqual(numeric(view.signal('d')),numeric(decode(c.getterDomain)),c.id);
   assert.deepEqual(view.signal('m'),decode(c.mapped),c.id);
   view.signal('input',held,{force:true});await view.render();
   assert.equal(view.signal('input'),held,c.id+' forced input identity');
   assert.deepEqual(numeric(view.signal('d')),numeric(decode(c.getterDomain)),c.id+' forced domain');
   assert.deepEqual(view.signal('m'),decode(c.mapped),c.id+' forced map');
  }
 }
});
