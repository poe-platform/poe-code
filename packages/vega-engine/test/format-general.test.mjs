import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './format-general-reference.json' with {type:'json'};

test('general formatting preserves exact inputs across notation boundaries',async()=>{
  const cases=fixture.cases.filter(c=>!c.locale&&(
    c.format==='.17g'&&['3efa36e2eb1c432d','befa36e2eb1c432d','408f3fffffffffff','8000000000000000'].includes(c.bits)
    ||c.format==='.3g'&&['3eb0c689ad36862e','408f3f3333333333'].includes(c.bits)));
  assert.equal(cases.length,6);
  const bits=new DataView(new ArrayBuffer(8));
  const signals=cases.map((c,i)=>{
    bits.setBigUint64(0,BigInt('0x'+c.bits));
    const value=bits.getFloat64(0);
    return {name:'v'+i,update:`format(${Object.is(value,-0)?'-0':String(value)},${JSON.stringify(c.format)})`};
  });
  const view=createVegaView({signals});
  await view.render();
  assert.deepEqual(signals.map(s=>view.signal(s.name)),cases.map(c=>c.expected));
});

test('general formatting recovers on the same view after an operation limit',async()=>{
  const limits={maxOperations:1_000_000};
  const view=createVegaView({signals:[
    {name:'x',value:0.000025},
    {name:'formatted',update:"format(x,'.17g')"},
  ]},{limits});
  await view.render();
  assert.equal(view.signal('formatted'),'0.000025000000000000001');
  // Allow host graph transport before the native operation budget refuses the update.
  limits.maxOperations=256;
  view.signal('x',-0.000025);
  await assert.rejects(view.render(),{message:'Vega operation limit exceeded'});
  limits.maxOperations=1_000_000;
  await view.render();
  assert.equal(view.signal('x'),-0.000025);
  assert.equal(view.signal('formatted'),'−0.000025000000000000001');
});
