import {expect,it,vi} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['hook-get','hook-call','fallback','error-string'])('retains template %s conversion across restore',async phase=>{
  const expression=phase==='hook-get'?'{get [Symbol.toPrimitive](){delete this[Symbol.toPrimitive];mark();return ()=>"value"}}':phase==='hook-call'?'{[Symbol.toPrimitive](hint){mark();if(hint!=="string")throw hint;return "value"}}':phase==='fallback'?'{toString(){calls++;return {}},valueOf(){mark();return "value"}}':'{name:"Custom",get message(){mark();return "message"},toString:Error.prototype.toString}';
  const source=`let calls=0;function make(){calls++;return ${expression}}return [\`before:\${make()}:after\`,calls];`;
  const expected=[phase==='error-string'?'before:Custom: message:after':'before:value:after',phase==='fallback'?2:1];
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it('retains successive template substitutions without repeating expression evaluation',async()=>{
  const source='let evaluated=0;function make(n){evaluated++;return {toString(){mark(n);return String(n)}}}return [`a${make(1)}b${make(2)}c`,evaluated];';
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=2;step++){
    const entered=Promise.withResolvers<void>();const mark=vi.fn((n:number)=>{if(n<step)throw new Error('Repeated substitution');if(n===step)entered.resolve();});
    const original=run(source,{snapshot,bindings:{mark}});
    try{await entered.promise;await original.pause();snapshot=JSON.parse(await dump(original));}
    finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:['a1b2c',2]});}
    expect(mark.mock.calls.flat()).toEqual(step===1?[1,2]:[2]);
  }
  const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:['a1b2c',2]});expect(mark).not.toHaveBeenCalled();
});

it.each(['throw sentinel','return Symbol()'])('preserves template conversion abrupt completion: %s',async completion=>{
  const source=`const sentinel={};let later=false;let caught;try{const value={toString(){mark();${completion}}};\`prefix:\${value}:\${later=true}\`;}catch(e){caught=${completion==='return Symbol()'?'e instanceof TypeError':'e===sentinel'};}finally{caught=[caught,later];}return caught;`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[true,false]});expect(mark).not.toHaveBeenCalled();}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[true,false]});}
});

it.each(['nested','eval','generator'])('retains %s template conversion frames',async kind=>{
  const inner='const value={toString(){mark();return "value"}};return `a${value}b`;';
  const source=kind==='nested'?'const value={toString(){return `inner:${{toString(){mark();return "value"}}}`}};return `outer:${value}`;':kind==='eval'?`return eval(${JSON.stringify(inner.replace('return `a','`a'))});`:`function* gen(){${inner.replace('return `a','return `a${yield 1}')}}const g=gen();g.next();return g.next("yield").value;`;
  const expected=kind==='nested'?'outer:inner:value':kind==='eval'?'avalueb':'ayieldvalueb';
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it('advances template coercions through fresh execution budgets',async()=>{
  const source='const value={toString(){mark();return "value"}};return `prefix:${value}:${value}`;';
  const mark=vi.fn();let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<60;slice++){
    const task=run(source,{snapshot,bindings:{mark},budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:'prefix:value:value'});expect(mark).toHaveBeenCalledTimes(2);
});

it.each(['primitive','append'])('retains completed template conversion at %s string admission',async kind=>{
  const source=kind==='primitive'?'const value={toString(){mark();return 10n**100n}};return `${value}`;':'const value={toString(){mark();return "0123456789".repeat(3)}};return `prefix:${value}:${value}`;';
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:'stringLength'});
  expect(mark).toHaveBeenCalledTimes(kind==='primitive'?1:2);
  const snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:kind==='primitive'?'1'+'0'.repeat(100):'prefix:'+'0123456789'.repeat(3)+':'+'0123456789'.repeat(3)});
  expect(mark).toHaveBeenCalledTimes(kind==='primitive'?1:2);
});

it.each(['template','unary','binary','compound'])('retains eval used as a %s coercion hook',async kind=>{
  const name=kind==='template'?'string':'number';
  const expression=kind==='template'?'`a${value}b`':kind==='unary'?'+value':kind==='binary'?'8-value':'total-=value';
  const source=`let gets=0;let total=1;Object.defineProperty(globalThis,${JSON.stringify(name)},{get(){gets++;mark();return 7}});const value={[Symbol.toPrimitive]:eval};return [${expression},gets];`;
  const expected=[kind==='template'?'a7b':kind==='unary'?7:kind==='binary'?1:-6,1];
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});
    expect(mark).not.toHaveBeenCalled();
  } finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});
