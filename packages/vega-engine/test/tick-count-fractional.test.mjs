import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './tick-count-fractional-reference.json' with {type:'json'};

test('numeric fractional and nonpositive tick counts preserve recorded guide values',async()=>{
  const failures=[];
  for(const entry of fixture.cases){
    const count=entry.count==='NaN'?NaN:entry.count;
    const view=createVegaView({width:180,height:40,padding:20,autosize:'none',
      signals:[{name:'count',value:10}],scales:[{...entry.scale,name:'s'}],
      axes:[{scale:'s',orient:'bottom',tickCount:{signal:'count'},tickMinStep:entry.minStep,labelOverlap:false,
        encode:{labels:{update:{text:{signal:'datum.value'}}}}}]
    });
    try {
      // Initial, changed, unchanged, and forced-equal count uses share one view.
      for(const [value,force] of [[10,false],[count,false],[count,false],[count,true]]){
        view.signal('count',value,{force});
        const svg=new TextDecoder().decode(await view.render());
        if(value===10 && count!==10)continue;
        const values=svg.split('</text>').slice(0,-1).map(part=>part.slice(part.lastIndexOf('>')+1));
        if(entry.ticks.every(v=>typeof v==='number')){
          const actual=values.map(Number).sort((a,b)=>a-b),expected=[...entry.ticks].sort((a,b)=>a-b);
          assert.equal(actual.length,expected.length);
          actual.forEach((v,i)=>assert.ok(Math.abs(v-expected[i])<=1e-12*Math.max(1,Math.abs(expected[i]))));
        } else assert.deepEqual(values.sort(),[...entry.ticks].sort());
      }
    } catch(error){failures.push(`${entry.name}: ${error.message}`)}
  }
  assert.deepEqual(failures,[]);
});
