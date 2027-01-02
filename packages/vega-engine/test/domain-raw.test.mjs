import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './domain-raw-reference.json' with {type:'json'};

test('signal domainRaw arrays retain typed entries until numeric coercion',async()=>{
 const failures=[];
 for(const c of fixture.cases)for(const[i,input]of fixture.inputs.entries()){
  const view=createVegaView({signals:[{name:'d',update:"domain('s')"},{name:'m',update:"scale('s',4)"}],scales:[{name:'s',type:c.kind,domain:[1,9],domainRaw:{signal:`[${input.expression},8]`},domainMin:3,domainMax:6,domainMid:4,zero:true,nice:true,range:[0,100],...(c.kind==='pow'?{exponent:2}:{})}]});
  await view.render();const domain=view.signal('d'),actual=view.signal('m'),expected=c.expected[i],mapped=Number(expected.mapped);
  const mapMatches=Object.is(actual,mapped)||['log','pow','sqrt','symlog'].includes(c.kind)&&Number.isFinite(actual)&&Number.isFinite(mapped)&&actual!==0&&mapped!==0&&Math.abs(actual-mapped)<=1e-10*Math.max(1,Math.abs(mapped));
  if(domain.length!==expected.domain.length||!domain.every((x,j)=>(typeof x==='number'||['time','utc'].includes(c.kind)&&x instanceof Date)&&Object.is(+x,Number(expected.domain[j])))||!mapMatches)failures.push(`${c.kind}/${input.id}`);
 }
 assert.deepEqual(failures,[]);
});

test('domainRaw retains holes cycles shared entries and forced input identity through recovery',async()=>{
 const view=createVegaView({signals:[{name:'input',value:[2,8]},{name:'d',update:"domain('s')"}],scales:[{name:'s',type:'linear',domain:[1,9],domainRaw:{signal:'input'},range:[0,100],zero:false}]});
 const object={};object.self=object;const array=[];array[0]=array;const hole=[];hole.length=2;hole[1]=8;const shared=[2];
 for(const [input,expected]of [[[undefined,8],[NaN,8]],[[null,8],[0,8]],[[-0,8],[-0,8]],[hole,[NaN,8]],[[shared,shared],[2,2]],[[object,8],[NaN,8]],[[array,8],[0,8]],[['3',8],[3,8]]]){
  view.signal('input',input);await view.render();assert.deepEqual(view.signal('d'),expected);
  const retained=view.signal('input');view.signal('input',retained,{force:true});await view.render();assert.deepEqual(view.signal('d'),expected);assert.equal(view.signal('input'),retained);
  if(input===hole)assert.equal(0 in retained,false);if(input[0]===shared)assert.equal(retained[0],retained[1]);if(input[0]===object)assert.equal(retained[0].self,retained[0]);if(input[0]===array)assert.equal(retained[0][0],retained[0]);
 }
 view.signal('input',false);await assert.rejects(view.render(),/domainRaw must resolve to an array or null/);
 view.signal('input',['2',8]);await view.render();assert.deepEqual(view.signal('d'),[2,8]);
});

test('domainRaw keeps non-admitted kinds and nullish outer fallbacks',async()=>{
 for(const type of ['ordinal','band','point','threshold','quantile','bin-ordinal','quantize','identity','sequential','diverging']){
  const view=createVegaView({signals:[{name:'d',update:"domain('s')"}],scales:[{name:'s',type,domainRaw:{signal:"['2',8]"},range:[0,100],zero:false}]});await view.render();assert.deepEqual(view.signal('d'),[type==='bin-ordinal'?2:'2',8],type);
 }
 for(const input of [null,undefined]){
  const view=createVegaView({signals:[{name:'input',value:null},{name:'d',update:"domain('s')"}],scales:[{name:'s',domain:[1,8],domainRaw:{signal:'input'},range:[0,100],zero:false}]});view.signal('input',input);await view.render();assert.deepEqual(view.signal('d'),[1,8]);
 }
});
