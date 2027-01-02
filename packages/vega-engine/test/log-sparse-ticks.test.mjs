import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './log-sparse-ticks-reference.json' with {type:'json'};

test('sparse log ticks survive retained base, nice, count and signed-domain controls',async()=>{
  const failures=[];
  for(const entry of fixture.cases){
    const first=entry.states[0];
    const parameter=first.scale.type==='log'?'base':'constant';
    const view=createVegaView({
      width:360,height:40,
      signals:[{name:parameter,value:first.scale[parameter]},{name:'nice',value:first.scale.nice},{name:'count',value:first.count},{name:'tick',value:0}],
      scales:[{...first.scale,name:'s',[parameter]:{signal:parameter},nice:{signal:'nice'}}],
      axes:[{scale:'s',orient:'bottom',tickCount:{signal:'count'},labelOverlap:false,encode:{labels:{update:{text:{signal:'datum.value'}}}}}]
    });
    for(const state of entry.states){
      for(const [name,value]of Object.entries(state.changes))view.signal(name,value,{force:state.force.includes(name)});
      const svg=new TextDecoder().decode(await view.render());
      const ticks=svg.split('</text>').slice(0,-1).map(part=>Number(part.slice(part.lastIndexOf('>')+1)));
      // Retained guide item order is independent of tick generation order.
      ticks.sort((a,b)=>a-b);
      const expected=[...state.ticks].sort((a,b)=>a-b);
      if(JSON.stringify(ticks)!==JSON.stringify(expected))failures.push(`${entry.name}/${state.name}: ${ticks} != ${expected}`);
    }
  }
  assert.deepEqual(failures,[]);
});
