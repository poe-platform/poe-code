import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {hook: "replacer", source: `return JSON.stringify({a:1,b:2}, (key,value)=>{if(key)mark(key);return value;});`, expected: '{"a":1,"b":2}', remaining: [["b"]]},
  {hook: "toJSON", source: `return JSON.stringify({a:{toJSON(){mark('a');return 1;}},b:2});`, expected: '{"a":1,"b":2}', remaining: []},
  {hook: "getter", source: `return JSON.stringify({get a(){mark('a');return 1;},b:2});`, expected: '{"a":1,"b":2}', remaining: []},
  {hook: "indent", source: `const indent = new Number(2);indent.valueOf=()=>{mark('indent');return 2;};return JSON.stringify({a:1},null,indent);`, expected: '{\n  "a": 1\n}', remaining: []},
  {hook: "property-list", source: `const keys=['a','b'];Object.defineProperty(keys,0,{get(){mark('keys');return 'a';}});return JSON.stringify({a:1,b:2},keys);`, expected: '{"a":1,"b":2}', remaining: []}
])("captures JSON.stringify's $hook without repeating completed work", async ({source, expected, remaining}) => {
  const entered = Promise.withResolvers<void>();
  const original = run(source,{bindings:{mark:()=>entered.resolve()}});
  try {
    await entered.promise;await original.pause();
    const snapshot = JSON.parse(await dump(original));
    for(let cycle=0;cycle<2;cycle++) {
      const mark=vi.fn();
      expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});
      expect(mark.mock.calls).toEqual(remaining);
    }
  } finally {original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it("continues JSON.stringify replacers across fresh budgets",async()=>{
  const source=`let count=0;const text=JSON.stringify({a:1,b:2},(key,value)=>{effect(key);for(let i=0;i<6;i++)count++;return value;});return [text,count];`;
  const effect=vi.fn();let snapshot:RunSnapshot|undefined;let result;
  for(let slice=0;slice<40;slice++){
    const execution=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:35})});
    try{result=await execution;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:['{"a":1,"b":2}',18]});
  expect(effect.mock.calls).toEqual([[""],["a"],["b"]]);
});

it.each(["keys", "descriptor", "get", "tojson-get", "tojson-call", "unbox"])(
  "preserves proxy and conversion order when paused at %s", async stage => {
    const source = `const events=[];function hit(label){events.push(label);mark(label);}
      const box=new Number(7);box.valueOf=()=>{hit('unbox');return 7;};
      const child={get toJSON(){hit('tojson-get');return ()=>{hit('tojson-call');return box;};}};
      const proxy=new Proxy({a:child,b:2},{ownKeys(target){hit('keys');return Reflect.ownKeys(target);},
        getOwnPropertyDescriptor(target,key){hit('descriptor');return Reflect.getOwnPropertyDescriptor(target,key);},
        get(target,key){if(key==='a')hit('get');return Reflect.get(target,key);}});
      const text=JSON.stringify(proxy);return [text,events];`;
    const events=["keys","descriptor","descriptor","get","tojson-get","tojson-call","unbox"];
    const entered=Promise.withResolvers<void>();
    const mark=vi.fn((label:string)=>{if(label===stage)entered.resolve();});
    const original=run(source,{bindings:{mark}});
    try {
      await entered.promise;await original.pause();
      const snapshot=JSON.parse(await dump(original));
      for(let cycle=0;cycle<2;cycle++) {
        const restored=vi.fn();
        expect(await run(source,{snapshot,bindings:{mark:restored}})).toMatchObject({ok:true,returnValue:['{"a":7,"b":2}',events]});
        expect(restored.mock.calls.flat()).toEqual(events.slice(mark.mock.calls.length));
      }
    } finally {original.resume();expect(await original).toMatchObject({ok:true,returnValue:['{"a":7,"b":2}',events]});}
  }
);

it.each(["list-length", "list-number", "list-key", "array-length", "array-number"])(
  "restores array and property-list conversion at %s",async stage=>{
    const source=`const events=[];function hit(label){events.push(label);mark(label);}
      const key=new String('a');key.toString=()=>{hit('list-key');return 'a';};
      const keys=new Proxy([key,'a',1],{get(target,name){if(name==='length'){hit('list-length');return {valueOf(){hit('list-number');return 3;}};}return Reflect.get(target,name);}});
      const array=new Proxy([3,,5],{get(target,name){if(name==='length'){hit('array-length');return {valueOf(){hit('array-number');return 3;}};}return Reflect.get(target,name);}});
      const text=JSON.stringify({a:array,1:true,omitted:4},keys);return [text,events];`;
    const events=["list-length","list-number","list-key","array-length","array-number"];
    const entered=Promise.withResolvers<void>();const mark=vi.fn((label:string)=>{if(label===stage)entered.resolve();});
    const original=run(source,{bindings:{mark}});
    try {
      await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
      for(let cycle=0;cycle<2;cycle++){
        const restored=vi.fn();
        expect(await run(source,{snapshot,bindings:{mark:restored}})).toMatchObject({ok:true,returnValue:['{"a":[3,null,5],"1":true}',events]});
        expect(restored.mock.calls.flat()).toEqual(events.slice(mark.mock.calls.length));
      }
    } finally {original.resume();expect(await original).toMatchObject({ok:true,returnValue:['{"a":[3,null,5],"1":true}',events]});}
  }
);

it.each([
  {source:`return JSON.stringify({['x\\ud800']:[1,,true,'😀\\ud800\\udc00\\udc00\\n']},null,2);`,expected:'{\n  "x\\ud800": [\n    1,\n    null,\n    true,\n    "😀𐀀\\udc00\\n"\n  ]\n}'},
  {source:`return JSON.stringify({a:1,b:2},['b','a','b']);`,expected:'{"b":2,"a":1}'},
  {source:`const object={};object.self=object;try{JSON.stringify(object);}catch(error){return error instanceof TypeError;}`,expected:true}
])("continues quoting and traversal with one-step budgets: $source",async({source,expected})=>{
  let snapshot:RunSnapshot|undefined;let result;
  for(let slice=0;slice<160;slice++) {
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await execution;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it("restores nested stringification and abrupt callback identity",async()=>{
  const source=`const failure={};let calls=0;try{JSON.stringify({a:1},function(key,value){
    if(key==='a')JSON.stringify({b:2},function(innerKey,innerValue){if(innerKey==='b'){calls++;mark();throw failure;}return innerValue;});
    return value;});}catch(error){return [error===failure,calls];}`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try {
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[true,1]});expect(mark).not.toHaveBeenCalled();
  } finally {original.resume();expect(await original).toMatchObject({ok:true,returnValue:[true,1]});}
});

it("captures successive replacer calls through two restores",async()=>{
  const source=`const counts=[];return JSON.stringify({a:1,b:2,c:JSON.rawJSON('12345678901234567890')},function(key,value){if(key){counts.push(key);mark(key);if(counts.length!==new Set(counts).size)throw new Error('repeated');}return value;});`;
  const first=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>first.resolve()}});
  let restored:ReturnType<typeof run>|undefined;
  const expected='{"a":1,"b":2,"c":12345678901234567890}';
  try {
    await first.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    const second=Promise.withResolvers<void>();const mark=vi.fn(()=>second.resolve());
    restored=run(source,{snapshot,bindings:{mark}});
    await second.promise;await restored.pause();const next=JSON.parse(await dump(restored));
    const remaining=vi.fn();expect(await run(source,{snapshot:next,bindings:{mark:remaining}})).toMatchObject({ok:true,returnValue:expected});
    expect(mark.mock.calls).toEqual([['b']]);expect(remaining.mock.calls).toEqual([['c']]);
  } finally {
    if(restored!==undefined){restored.resume();expect(await restored).toMatchObject({ok:true,returnValue:expected});}
    original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});
  }
});

it.each(["toJSON", "replacer"])("preserves an async %s result without awaiting it",async hook=>{
  const source=hook==='toJSON'
    ? `return JSON.stringify({a:{async toJSON(){mark();return 1;}}});`
    : `return JSON.stringify({a:1},async function(key,value){if(key==='')mark();return value;});`;
  const expected=hook==='toJSON' ? '{"a":{}}' : '{}';
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try {
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();
  } finally {original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it("charges omitted object properties and resumes their traversal",async()=>{
  const input=Object.fromEntries(Array.from({length:40},(_,index)=>[`k${index}`,undefined]));
  const source='return JSON.stringify(input);';
  const execution=run(source,{bindings:{input},budget:new Budget({maxSteps:20})});
  await expect(execution).rejects.toMatchObject({code:'budgetExceeded',budget:'steps'});
  const snapshot=JSON.parse(await dump(execution,{onFailure:'checkpoint'}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:'{}'});
});
