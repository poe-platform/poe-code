import assert from 'node:assert/strict';
import test from 'node:test';
import {createVegaView} from '../dist/index.js';
import fixture from './scale-ordering-reference.json' with {type:'json'};

const value = x => x && typeof x === 'object' ? Number(x.number) : x;
const expression = x => x && typeof x === 'object' ? x.number : String(x);
const matches = (a,b) => typeof a === 'number' && (Object.is(a,b) || Number.isNaN(a) && Number.isNaN(b));

test('continuous maps select transformed segments in reference order', async () => {
  const failures = [];
  for (const c of fixture) {
    const view = createVegaView({scales:[c.scale],signals:c.samples.map(([x],i)=>({name:'m'+i,update:`scale('s',${expression(x)})`}))});
    await view.render();
    c.samples.forEach(([input,expected],i) => {
      const actual = view.signal('m'+i);
      if (!matches(actual,value(expected))) failures.push({id:c.id,input,expected,actual});
    });
  }
  assert.deepEqual(failures,[]);
});

test('retained scale ordering follows domain, range, exponent and clamp changes', async () => {
  const cases = ['sqrt/-1/positive','sqrt/-2/three-reversed','sqrt/-1/crossing-three/clamped','sqrt/-1/long-domain','sqrt/-1/long-range','sqrt/-1/duplicate-low'].map(id=>fixture.find(c=>c.id===id));
  const view = createVegaView({
    scales:[{name:'s',type:'sqrt',domain:{signal:'d'},range:{signal:'r'},exponent:{signal:'e'},clamp:{signal:'c'},zero:false}],
    signals:[{name:'d',value:[1,9]},{name:'r',value:[0,100]},{name:'e',value:1},{name:'c',value:false},
      ...cases[0].samples.map(([x],i)=>({name:'m'+i,update:`scale('s',${expression(x)})`}))],
  });
  for (const c of cases) {
    view.signal('d',c.scale.domain).signal('r',c.scale.range).signal('e',c.scale.exponent).signal('c',!!c.scale.clamp);
    const svg = await view.render();
    c.samples.forEach(([,expected],i)=>assert(matches(view.signal('m'+i),value(expected)),c.id+' '+i));
    const held = view.signal('d');
    view.signal('d',held,{force:true});
    assert.deepEqual(await view.render(),svg);
    assert.equal(view.signal('d'),held);
  }
});

test('bisect and clamp preserve NaN endpoint and signed-zero behavior', async () => {
  for (const domain of ['[0,1,NaN,3]','[3,NaN,1,0]']) {
    const view = createVegaView({scales:[{name:'s',domain:{signal:domain},range:domain.startsWith('[0')?[0,10,20,30]:[30,20,10,0],zero:false}],signals:[{name:'r',update:"scale('s',.5)"}]});
    await view.render();
    assert.equal(view.signal('r'),5);
  }
  const log = createVegaView({scales:[{name:'s',type:'log',domain:[1,2,2],range:[0,10,20]}],signals:[{name:'r',update:"scale('s',-1)"}]});
  await log.render();
  assert.equal(log.signal('r'),15);
  for (const clamp of [false,true]) {
    const view = createVegaView({scales:[{name:'s',domain:[0,1],range:{signal:'[-0,-1]'},clamp}],signals:[{name:'r',update:"scale('s',-0)"}]});
    await view.render();
    assert(Object.is(view.signal('r'),clamp?-0:0));
  }
});
