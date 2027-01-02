import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './scale-undefined-reference.json' with {type:'json'};

const tagged=value=>JSON.parse(JSON.stringify(value,(_key,value)=>
  value===undefined?{type:'undefined'}:
  typeof value==='number'&&!Number.isFinite(value)?{type:'number',value:String(value)}:value));

test('non-growing scale misses preserve Undefined separately from authored nulls across repeated and scoped uses',async()=>{
  for(const c of fixture.cases){
    const expression=`[tick,${c.inputs.map(input=>`scale('s',${input.expr})`).join(',')}]`;
    const view=createVegaView({signals:[{name:'tick',value:0},{name:'seen',update:expression}],scales:[c.scale],marks:[{
      type:'group',signals:[{name:'inside',update:expression}]
    }]});
    for(const tick of [0,0,1]){
      view.signal('tick',tick);await view.render();
      const expected=[tick,...c.expected.slice(1)];
      assert.deepEqual(tagged(view.signal('seen')),expected,`${c.name}: root tick${tick}`);
      assert.deepEqual(tagged(view.getState().signals['$/0:0'].inside),expected,`${c.name}: scope tick${tick}`);
    }
  }
});
