import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it('retains Array.toLocaleString progress across one-step checkpoints',async()=>{
 const source=`const a=[{toLocaleString(){return 'A'}},null,{toLocaleString(){return 'B'}}];await 0;return a.toLocaleString()`,initial=run(source),expected={ok:true,returnValue:'A,,B'};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<140;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['object locale method',`let calls=0;const a={get toString(){calls++;return function(){calls++;return 'A'}}};await 0;return [Object.prototype.toLocaleString.call(a),calls]`,['A',2]],
 ['object locale replaced getter',`let calls=0;const a={get toString(){calls++;Object.defineProperty(a,'toString',{value(){throw 'repeated'}});return function(){calls++;return 'A'}}};await 0;return [Object.prototype.toLocaleString.call(a),calls]`,['A',2]],
 ['object locale inherited getter',`let calls=0;const a=Object.create(Object.create({get toString(){calls++;return function(){calls++;return 'A'}}}));await 0;return [Object.prototype.toLocaleString.call(a),calls]`,['A',2]],
 ['object locale thrown identity',`const marker={};const a={toString(){throw marker}};await 0;try{Object.prototype.toLocaleString.call(a)}catch(e){return e===marker}`,true],
 ['object locale Symbol result',`const marker=Symbol();const a={toString(){return marker}};await 0;return Object.prototype.toLocaleString.call(a)===marker`,true],
 ['object locale raw result',`const result={};const a={toString(){return result}};await 0;return Object.prototype.toLocaleString.call(a)===result`,true],
 ['object locale primitive receiver',`await 0;return Object.prototype.toLocaleString.call('ab')`,'ab'],
 ['object locale receiver and no arguments',`const a={toString(){return [this===a,arguments.length]}};await 0;return Object.prototype.toLocaleString.call(a,'x')`,[true,0]],
 ['holes and nullish elements',`const a=[,null,undefined];await 0;return a.toLocaleString()`,',,'],
 ['length conversion',`let calls=0;const a={length:{valueOf(){calls++;return 1}},0:{toLocaleString(){return 'A'}}};await 0;return [Array.prototype.toLocaleString.call(a),calls]`,['A',1]],
 ['replaced element getter',`let calls=0;const a={length:1,get 0(){calls++;Object.defineProperty(a,0,{value:null});return {toLocaleString(){return 'A'}}}};await 0;return [Array.prototype.toLocaleString.call(a),calls]`,['A',1]],
 ['method getter and receiver',`let calls=0;const item={get toLocaleString(){calls++;return function(a,b){calls++;return this===item&&a==='x'&&b==='y'?'A':'bad'}}};await 0;return [[item].toLocaleString('x','y'),calls]`,['A',2]],
 ['returned string conversion',`let calls=0;const item={toLocaleString(){calls++;return {toString(){calls++;return 'A'}}}};await 0;return [[item].toLocaleString(),calls]`,['A',2]],
 ['captured length',`const a=[{toLocaleString(){a.push(null);return 'A'}}];await 0;return [a.toLocaleString(),a.length]`,['A',2]],
 ['recursive receiver',`const a=[];a.push(a,null);await 0;return a.toLocaleString()`,','],
 ['thrown identity',`const marker={};const a=[{toLocaleString(){throw marker}}];await 0;try{a.toLocaleString()}catch(e){return e===marker}`,true],
 ['noncallable method',`await 0;try{[{toLocaleString:1}].toLocaleString()}catch(e){return e.name}`,'TypeError'],
 ['string receiver',`await 0;return Array.prototype.toLocaleString.call('ab')`,'a,b']
] as const)('retains locale conversion %s across slices',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<180;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
