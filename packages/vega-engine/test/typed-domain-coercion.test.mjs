import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './typed-domain-coercion-reference.json' with {type:'json'};

const same = (a,b) => Object.is(a,b) || Number.isFinite(a) && Number.isFinite(b)
  && a !== 0 && b !== 0 && Math.abs(a-b) <= 1e-10*Math.max(1,Math.abs(b));

test('authored continuous domains coerce typed entries at the numeric setter', async () => {
  const failures = [];
  for (const entry of fixture.cases) {
    for (const [index,input] of fixture.inputs.entries()) {
      const domain = entry.mode === 'signal'
        ? {signal:`[${input.expression},8]`} : [{signal:input.expression},8];
      const view = createVegaView({signals:[{name:'d',update:"domain('s')"},{name:'m',update:"scale('s',4)"}],
        scales:[{name:'s',type:entry.kind,domain,range:[0,100],zero:false,nice:false,...(entry.kind==='pow'?{exponent:2}:{})}]});
      await view.render();
      const d = view.signal('d'), expected = entry.expected[index];
      // Time/utc Date return types and fractional rounding remain separate.
      const mapped = view.signal('m'), expectedMap = Number(expected.mapped);
      const mapMatches = Object.is(mapped,expectedMap) || ['log','pow','sqrt','symlog'].includes(entry.kind) && same(mapped,expectedMap);
      if (d.length !== expected.domain.length || !d.every((v,i) => (typeof v === 'number' || ['time','utc'].includes(entry.kind) && v instanceof Date)
        && Object.is(+v,Number(expected.domain[i]))) || !mapMatches) {
        failures.push(`${entry.kind}/${entry.mode}/${input.id}`);
      }
    }
  }
  assert.deepEqual(failures,[]);
});

test('authored domains retain input cycles and recover across typed updates', async () => {
  const view = createVegaView({signals:[{name:'input',value:2},{name:'d',update:"domain('s')"}],
    scales:[{name:'s',type:'linear',domain:[{signal:'input'},8],range:[0,100],zero:false}]});
  const cycle = {}; cycle.self = cycle;
  const array = []; array[0] = array;
  for (const [input,expected] of [[-0,-0],[undefined,NaN],[null,0],['2',2],[[2],2],[cycle,NaN],[array,0],[2,2]]) {
    view.signal('input',input); await view.render();
    assert.deepEqual(view.signal('d'),[expected,8]);
    const retained = view.signal('input');
    view.signal('input',retained,{force:true}); await view.render();
    assert.deepEqual(view.signal('d'),[expected,8]);
    assert.equal(view.signal('input'),retained);
    if (input === cycle) assert.equal(retained.self,retained);
    if (input === array) assert.equal(retained[0],retained);
  }
});
