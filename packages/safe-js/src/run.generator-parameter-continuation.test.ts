import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it.each([false,true])("accounts for parameters retained by unstarted generators (async=%s)",async async=>{
  const result=run(`${async?'async ':''}function* work(value='x'.repeat(5000)){yield value}
    const held=[];for(let i=0;i<4;i++)held.push(work());return held.length;`,
    {budget:new Budget({dataSize:12000})});
  await expect(result).rejects.toMatchObject({code:"budgetExceeded",budget:"dataSize"});
});

it.each([false,true].flatMap(async=>[
  {async,name:"eager parameters, lazy body and final prototype",source:`
    const events=[];
    function child(){mark();events.push('child');return 7}
    ${async?'async ':''}function* work(a=(events.push('a'),1),b=child(),c=(work.prototype=prototype,events.push('c'),2)){
      events.push('body');yield [a,b,c];
    }
    const prototype=Object.create(work.prototype);
    const iterator=work();
    const before=events.slice();
    const exact=Object.getPrototypeOf(iterator)===prototype;
    const first=${async?'await ':''}iterator.next();
    return [before,exact,first.value,events];`,expected:[["a","child","c"],true,[1,7,2],["a","child","c","body"]]},
  {async,name:"compiled parameter survives activation",source:`
    function child(){mark();return 7}
    ${async?'async ':''}function* work(pattern=new RegExp('a+'),value=child()){yield [pattern.test('aaa'),value]}
    return (${async?'await ':''}work().next()).value;`,expected:[true,7]},
  {async,name:"tagged rest parameter",source:`
    function child(){mark();return 7}
    ${async?'async ':''}function* work(strings,...{0:value=child()}){yield [strings.raw[0],value]}
    return (${async?'await ':''}work\`tag\${undefined}\`.next()).value;`,expected:["tag",7]},
  {async,name:"synchronous parameter error",source:`
    const events=[];
    function child(){mark();events.push('child');return 7}
    function fail(){throw new TypeError('parameter')}
    ${async?'async ':''}function* work(a=child(),b=fail()){events.push('body');yield a}
    try{work();return 'returned'}catch(e){return [e.name,e.message,events]}`,expected:["TypeError","parameter",["child"]]},
]))("resumes generator invocation: $name (async=$async)",async({source,expected})=>{
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered(),"re-issue")}});
  await Promise.race([ready,original.then(()=>{throw new Error("Completed before parameter checkpoint");})]);
  await original.pause();
  let snapshot;
  try{snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  expect(Object.values(snapshot.heap).some((node:any)=>node.syncFrame?.parameters)).toBe(true);
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,budget:new Budget({maxSteps:300}),bindings:{
      mark:declareHostOperation(()=>{throw new Error("Completed initializer repeated");},"re-issue")
    }})).toMatchObject({ok:true,returnValue:expected});
});


it.each([false,true])("retains the generator's defining realm across parameter recovery (async=%s)",async async=>{
  const owner=await run("return eval");
  const functionSource=`(${async?'async ':''}function* work(mark,value=(function(){mark();return 7})()){yield value})`;
  expect(owner.ok).toBe(true);
  const source=`const factory=foreign(${JSON.stringify(functionSource)});const iterator=factory(mark);return [Object.getPrototypeOf(iterator)===factory.prototype,(${async?'await ':''}iterator.next()).value]`;
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve;});
  const original=run(source,{bindings:{foreign:owner.returnValue,mark:declareHostOperation(()=>entered(),"re-issue")}});
  await Promise.race([ready,original.then(()=>{throw new Error("Completed before checkpoint");})]);
  await original.pause();
  let snapshot;
  try{snapshot=JSON.parse(await dump(original));}finally{original.resume();}
  expect(await original).toMatchObject({ok:true,returnValue:[true,7]});
  expect(await run(source,{snapshot,bindings:{foreign:owner.returnValue,mark:declareHostOperation(()=>{throw new Error("Initializer repeated");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[true,7]});
});

it.each([false,true])("recaptures generator parameters and the unstarted instance (async=%s)",async async=>{
  const source=`const events=[];function step(n){mark(n);events.push(n);return n}
    ${async?'async ':''}function* work(a=step(1),b=step(2)){events.push('body');yield [a,b]}
    const iterator=work();mark(3);return [Object.getPrototypeOf(iterator)===work.prototype,(${async?'await ':''}iterator.next()).value,events]`;
  const expected=[true,[1,2],[1,2,"body"]];
  let snapshot;
  for(let stage=1;stage<=3;stage++){
    let entered!:()=>void;
    const ready=new Promise<void>(resolve=>{entered=resolve;});
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      expect(n).toBeGreaterThanOrEqual(stage);if(n===stage)entered();
    },"re-issue")}});
    await Promise.race([ready,execution.then(()=>{throw new Error("Completed before checkpoint");})]);
    await execution.pause();
    try{snapshot=JSON.parse(await dump(execution));}finally{execution.resume();}
    expect(await execution).toMatchObject({ok:true,returnValue:expected});
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Completed call repeated");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});
