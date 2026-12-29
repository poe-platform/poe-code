import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  {name:'union',expected:[1,2,3]}, {name:'intersection',expected:[2]}, {name:'difference',expected:[1]},
  {name:'symmetricDifference',expected:[1,3]}, {name:'isSubsetOf',expected:false},
  {name:'isSupersetOf',expected:false}, {name:'isDisjointFrom',expected:false}
])("restores Set.$name from set-like size lookup",async({name,expected})=>{
  const source=`let reads=0;const result=new Set([1,2]).${name}({get size(){reads++;mark();return 2;},has(value){return value===2;},keys(){return [2,3][Symbol.iterator]();}});return [typeof result==='boolean'?result:[...result],reads];`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try {
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    for(let cycle=0;cycle<2;cycle++){
      const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[expected,1]});expect(mark).not.toHaveBeenCalled();
    }
  } finally {original.resume();expect(await original).toMatchObject({ok:true,returnValue:[expected,1]});}
});

it.each(['union','intersection'])("continues Set.%s callbacks with fresh small budgets",async name=>{
  const source=`let count=0;const other={size:2,has(value){effect(value);for(let i=0;i<4;i++)count++;return value===2;},keys(){effect('keys');for(let i=0;i<4;i++)count++;return [2,3][Symbol.iterator]();}};return [[...new Set([1,2]).${name}(other)],count];`;
  const effect=vi.fn();let snapshot:RunSnapshot|undefined;let result;
  for(let slice=0;slice<40;slice++){
    const execution=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:30})});
    try{result=await execution;break;}
    catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(execution,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:name==='union'?[[1,2,3],4]:[[2],8]});
  expect(effect.mock.calls).toEqual(name==='union'?[['keys']]:[[1],[2]]);
});

it.each(['size-number','has-get','keys-get','keys-call','next-get','next-call','done','value'])(
  "preserves iterator setup and consumption at %s",async stage=>{
    const source=`const events=[];function hit(label){events.push(label);mark(label);}
      let index=0;const other={get size(){return {valueOf(){hit('size-number');return 1;}};},
        get has(){hit('has-get');return ()=>false;},get keys(){hit('keys-get');return function(){hit('keys-call');return {
          get next(){hit('next-get');return function(){hit('next-call');const done=index++>0;return {get done(){hit('done');return done;},get value(){hit('value');return 2;}};};}
        };};}};
      const result=new Set([1]).union(other);return [[...result],events];`;
    const events=['size-number','has-get','keys-get','keys-call','next-get','next-call','done','value','next-call','done'];
    const entered=Promise.withResolvers<void>();const mark=vi.fn((label:string)=>{if(label===stage)entered.resolve();});const original=run(source,{bindings:{mark}});
    try{
      await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
      for(let cycle=0;cycle<2;cycle++){
        const restored=vi.fn();expect(await run(source,{snapshot,bindings:{mark:restored}})).toMatchObject({ok:true,returnValue:[[1,2],events]});
        expect(restored.mock.calls.flat()).toEqual(events.slice(mark.mock.calls.length));
      }
    }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[[1,2],events]});}
  }
);

it.each(['return-get','return-call'])("retains Set short-circuit cleanup at %s",async stage=>{
  const source=`const events=[];function hit(label){events.push(label);mark(label);}
    const other={size:1,has(){return false;},keys(){return {next(){return {value:9,done:false};},get return(){hit('return-get');return ()=>{hit('return-call');return {};};}};}};
    const result=new Set([1,2]).isSupersetOf(other);return [result,events];`;
  const events=['return-get','return-call'];const entered=Promise.withResolvers<void>();const mark=vi.fn((label:string)=>{if(label===stage)entered.resolve();});const original=run(source,{bindings:{mark}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    for(let cycle=0;cycle<2;cycle++){
      const restored=vi.fn();expect(await run(source,{snapshot,bindings:{mark:restored}})).toMatchObject({ok:true,returnValue:[false,events]});expect(restored.mock.calls.flat()).toEqual(events.slice(mark.mock.calls.length));
    }
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[false,events]});}
});

it.each(['intersection','difference','isSubsetOf','isDisjointFrom'])("preserves receiver mutation during Set.%s membership callbacks",async name=>{
  const source=`const set=new Set([1,2]);const visited=[];const other={size:10,keys(){throw 'wrong';},has(value){visited.push(value);if(value===1){set.delete(2);set.add(3);mark();}return ${name==='isDisjointFrom'?'false':'true'};}};
    const result=set.${name}(other);return [typeof result==='boolean'?result:[...result],visited,[...set]];`;
  const expected=[name==='intersection'?[1,3]:name==='difference'?[]:true,name==='difference'?[1,2]:[1,3],[1,3]];
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    for(let cycle=0;cycle<2;cycle++){
      const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();
    }
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it.each([
  {name:'union',expected:[1,2,3]}, {name:'intersection',expected:[2]}, {name:'difference',expected:[1]},
  {name:'symmetricDifference',expected:[1,3]}, {name:'isSubsetOf',expected:false},
  {name:'isSupersetOf',expected:false}, {name:'isDisjointFrom',expected:false}
])("advances Set.$name under two-step budgets",async({name,expected})=>{
  const source=`const result=new Set([1,2]).${name}(new Set([2,3]));return typeof result==='boolean'?result:[...result];`;
  let snapshot:RunSnapshot|undefined;let result;
  for(let slice=0;slice<100;slice++){
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await execution;break;}
    catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(execution,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it.each(['throw','primitive'])("preserves abrupt iterator return (%s) across restore",async outcome=>{
  const source=`const failure={};let calls=0;const other={size:1,has(){return false;},keys(){return {next(){return {value:9,done:false};},return(){calls++;mark();${outcome==='throw'?'throw failure;':'return 42;'}}};}};
    try{new Set([1,2]).isSupersetOf(other);}catch(error){return [${outcome==='throw'?'error===failure':'error instanceof TypeError'},calls];}`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[true,1]});expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[true,1]});}
});

it("copies the receiver only after acquiring the keys iterator and its next method",async()=>{
  const source=`const set=new Set([1]);const other={size:3,has(){return false;},keys(){set.add(2);return {get next(){set.add(3);mark();return ()=>({done:true});}};}};return [...set.union(other)];`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[1,2,3]});expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[1,2,3]});}
});
