import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './temporal-scheme-reference.json' with {type:'json'};

test('temporal schemes use domain cardinality after options and ignore scheme count',async()=>{
 const failures=[];
 for(const c of fixture.cases){
  const view=createVegaView(c.spec);
  try{
   await view.render();
   assert.deepEqual(view.signal('d').map(Number),c.domain,c.id+' domain');
   assert.deepEqual(view.signal('r'),c.range,c.id+' range');
   for(let i=0;i<fixture.inputs.length;i++)assert.equal(view.signal('m'+i),c.mapped[i],c.id+' map');
  }catch(error){failures.push(c.id+': '+error.message);}
 }
 assert.deepEqual(failures,[]);
});

test('retained temporal schemes resample when domain cardinality changes',async()=>{
 for(const kind of ['time','utc'])for(const scheme of ['continuous','discrete','array']){
  const rows=['two','three','four','duplicates','two'].map(variant=>fixture.cases.find(c=>c.id===`${kind}/${variant}/${scheme}/full/false`));
  const first=rows[0];
  const view=createVegaView({...first.spec,signals:[{name:'input',value:[2,10]},...first.spec.signals],scales:[{...first.spec.scales[0],domain:{signal:'input'}}]});
  for(const c of rows){
   const held=c.spec.scales[0].domain.slice();
   view.signal('input',held);await view.render();
   assert.equal(view.signal('input'),held);
   assert.deepEqual(view.signal('r'),c.range,c.id);
   for(let i=0;i<fixture.inputs.length;i++)assert.equal(view.signal('m'+i),c.mapped[i],c.id);
   view.signal('input',held,{force:true});await view.render();
   assert.equal(view.signal('input'),held);
   assert.deepEqual(view.signal('r'),c.range,c.id+' forced');
  }
 }
});
