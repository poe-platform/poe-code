import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './mark-sort-reference.json' with {type:'json'};

test('retained scene sorting resolves signal parameters and restores creation-order ties',async()=>{
 for(const name of ['rect','rect-ties']){
  const control=fixture.find(c=>c.kind===name),view=createVegaView(structuredClone(control.spec));
  await view.render();await view.dispatch({type:'click',item:{id:'$/0:0'}});
  const initial=view.signal('selected');
  for(const step of control.states){
   for(const [name,value] of Object.entries(step.action.signals??{}))view.signal(name,structuredClone(value));
   await view.render();
   const items=view.signal('selected').mark.items;
   assert.deepEqual(items.map(item=>item.datum.k),step.expected.scene,`${name}: ${step.action.name}`);
   assert.strictEqual(items.find(item=>item.datum.k==='a'),initial);
   assert(items.every(item=>item.self===item));
  }
 }
});
