import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './format-infinity-reference.json' with {type:'json'};

test('nonfinite format signs retain locale, alignment and rounded-zero behavior',async()=>{
  const failures=[];
  for(const entry of fixture.cases){
    const signals=fixture.inputs.map((input,i)=>{
      const source=input==='Infinity'?'1/0':input==='-Infinity'?'-1/0':input==='NaN'?'0/0':String(input);
      return {name:'v'+i,update:`format(${source},${JSON.stringify(entry.format)})`};
    });
    const view=createVegaView({signals},entry.locale?{locale:{number:entry.locale}}:{});
    await view.render();
    const actual=signals.map(s=>view.signal(s.name));
    if(JSON.stringify(actual)!==JSON.stringify(entry.expected))failures.push({format:entry.format,locale:entry.locale,actual,expected:entry.expected});
  }
  assert.deepEqual(failures,[]);
});
