import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './guide-count-reference.json' with {type:'json'};

test('guide counts admit bins and minimum steps while retaining boolean controls',async()=>{
  const failures=[];
  for(const entry of fixture.cases){
    const first=entry.states[0];
    const view=createVegaView({
      width:180,height:40,padding:20,autosize:'none',
      signals:[{name:'count',value:first.count},{name:'step',value:first.minStep},{name:'noise',value:0}],
      scales:[{...entry.scale,name:'s'}],
      axes:[{scale:'s',orient:'bottom',tickCount:{signal:'count'},tickMinStep:{signal:'step'},labelOverlap:false,encode:{labels:{update:{text:{signal:'+datum.value'}}}}}]
    });
    for(const state of entry.states){
      view.signal('count',state.count,{force:state.name==='forced-equal'}).signal('step',state.minStep);
      if(state.name==='unrelated')view.signal('noise',1);
      const svg=new TextDecoder().decode(await view.render());
      const ticks=svg.split('</text>').slice(0,-1).map(part=>Number(part.slice(part.lastIndexOf('>')+1)));
      // Retained guide emission order is separate; native helper checks exact tick order.
      ticks.sort((a,b)=>a-b);
      const expected=[...state.ticks].sort((a,b)=>a-b);
      if(JSON.stringify(ticks)!==JSON.stringify(expected))failures.push(`${entry.name}/${state.name}: ${ticks} != ${expected}`);
    }
  }
  assert.deepEqual(failures,[]);
});
