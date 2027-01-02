import assert from 'node:assert/strict';
import test from 'node:test';
import {createVegaView} from '../dist/index.js';
import fixture from './inverse-ordering-reference.json' with {type:'json'};

const value = x => Array.isArray(x) ? x.map(value) : x && typeof x === 'object' ? Number(x.number) : x;
const expression = x => Array.isArray(x) ? '['+x.map(expression)+']' : typeof x === 'string' ? JSON.stringify(x) : x && typeof x === 'object'
  ? ({NaN:'(0/0)',Infinity:'(1/0)','-Infinity':'(-1/0)'}[x.number] ?? x.number)
  : String(x);
const matches = (a,b) => typeof a === 'number' && (Object.is(a,b) || Number.isNaN(a) && Number.isNaN(b));

test('continuous inverse preserves numeric range order and nonfinite boundaries', async () => {
  const failures = [];
  for (const c of fixture) {
    const scale = {...c.scale,domain:{signal:'['+c.scale.domain.map(expression)+']'},range:{signal:'['+c.scale.range.map(expression)+']'}};
    const view = createVegaView({scales:[scale],signals:c.samples.map(([x],i)=>({name:'r'+i,update:`invert('s',${expression(x)})`}))});
    await view.render();
    c.samples.forEach(([input,expected],i)=>{
      const actual = view.signal('r'+i);
      if (!matches(actual,value(expected))) failures.push({id:c.id,input,expected,actual});
    });
  }
  assert.deepEqual(failures,[]);
});

test('retained inverse recomputes reversed ranges and forced domain updates', async () => {
  const cases = ['descending','long-domain','long-range','duplicate-reversed','nan-middle','null-middle','negative-zero-domain'].map(name=>fixture.find(c=>c.id===`sqrt/1/${name}/true`));
  const view = createVegaView({
    scales:[{name:'s',type:'sqrt',exponent:1,domain:{signal:'d'},range:{signal:'r'},clamp:true,zero:false}],
    signals:[{name:'d',value:[1,9]},{name:'r',value:[0,100]},...cases[0].samples.map(([x],i)=>({name:'i'+i,update:`invert('s',${expression(x)})`}))],
  });
  for (const c of cases) {
    const domain=c.scale.domain.map(value), range=c.scale.range.map(value);
    view.signal('d',domain).signal('r',range);
    const svg=await view.render();
    c.samples.forEach(([,expected],i)=>assert(matches(view.signal('i'+i),value(expected)),c.id+' '+i));
    view.signal('d',domain,{force:true});
    assert.deepEqual(await view.render(),svg);
    assert.equal(view.signal('d'),domain);
    assert.equal(view.signal('r'),range);
  }
});
