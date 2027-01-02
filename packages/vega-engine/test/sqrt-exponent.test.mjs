import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './sqrt-exponent-reference.json' with {type:'json'};
const value=x=>x&&typeof x==='object'?x.type==='undefined'?undefined:Number(x.value):x;
const exact=(a,b)=>Object.is(a,b);
const near=(a,b)=>exact(a,b)||typeof a==='number'&&typeof b==='number'&&Number.isFinite(a)&&Number.isFinite(b)&&a!==0&&b!==0&&Math.abs(a-b)<=1e-10*Math.max(1,Math.abs(b));
const expression=x=>x&&typeof x==='object'?x.type==='undefined'?'({}).missing':x.value==='NaN'?'0/0':x.value==='Infinity'?'1/0':x.value==='-Infinity'?'-1/0':x.value:JSON.stringify(x);

test('sqrt uses authored finite exponents for mapping and inversion',async()=>{
 const failures=[];
 for(const c of fixture.cases){const signals=[...fixture.mapInputs.map((x,i)=>({name:`m${i}`,update:`scale('s',${expression(x)})`})),...fixture.inverseInputs.map((x,i)=>({name:`i${i}`,update:`invert('s',${expression(x)})`}))],view=createVegaView({scales:[c.scale],signals});await view.render();
  for(const[op,prefix,expected]of[['map','m',c.expectedMap],['invert','i',c.expectedInvert]])for(const[i,want]of expected.entries()){const a=view.signal(prefix+i),b=value(want),matches=c.scale.exponent===undefined||[.5,1].includes(c.scale.exponent)?exact(a,b):near(a,b);if(op==='map'&&c.unresolvedMap?.includes(i)){assert(!matches,c.id+' unresolved exact-zero refusal changed');continue;}if(!matches)failures.push([c.id,op,i,a,b]);}
 }
 assert.deepEqual(failures,[]);
});
test('sqrt retains exponent changes and forced-equal updates',async()=>{
 const view=createVegaView(fixture.retainedSpec);
 for(const s of fixture.retained){view.signal('e',s.input,{force:s.force});await view.render();assert(near(view.signal('mapped'),value(s.upstream.mapped)),s.name+' map');assert(near(view.signal('inverted'),value(s.upstream.inverted)),s.name+' inverse');}
});
test('sqrt gradients use the authored exponent for colors and offsets',async()=>{
 for(const c of fixture.gradients){const view=createVegaView({scales:[c.scale],signals:[{name:'g',update:"gradient('s',[0,0],[1,0],4)"}]});await view.render();const actual=view.signal('g');assert.equal(actual.stops.length,c.expected.stops.length,c.id);for(const[i,stop]of actual.stops.entries()){assert(near(stop.offset,c.expected.stops[i].offset),c.id+' offset');assert.equal(stop.color,c.expected.stops[i].color,c.id+' color');}}
});
test('sqrt half-exponent inverse preserves the upstream positive-zero result',async()=>{
 for(const exponent of[undefined,.5]){const view=createVegaView({scales:[{name:'s',type:'sqrt',domain:{signal:'[-0,-0]'},range:[0,100],zero:false,...(exponent===undefined?{}:{exponent})}],signals:[{name:'r',update:"[invert('s',-0),invert('s',0),invert('s',50)]"}]});await view.render();for(const x of view.signal('r'))assert(Object.is(x,0));}
});
