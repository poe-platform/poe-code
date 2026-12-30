import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it.each([false,true].flatMap(asynchronous=>[1,2].map(steps=>({asynchronous,steps}))))("retains missing-throw cleanup (async=$asynchronous, steps=$steps)",async({asynchronous,steps})=>{
  const source=`const log=[];const it={[Symbol.${asynchronous?'asyncIterator':'iterator'}](){return this},next(){return {value:1}},
    return(){log.push("a");log.push("b");return {done:true}}};
    ${asynchronous?'async ':''}function* f(){yield* it}const g=f();await g.next();try{await g.throw(7)}catch(e){return [e.name,log]}`;
  const expected={ok:true,returnValue:["TypeError",["a","b"]]};
  const original=run(source);
  let snapshot=JSON.parse(await dump(original)),result;
  expect(await original).toMatchObject(expected);
  for(let slice=0;slice<60;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:steps})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it('restores independent legacy cleanup getters after deleting their method',async()=>{
  const source=`const log=[];const it={[Symbol.asyncIterator](){return this},next(){return {value:1}},
    get return(){log.push("get");delete this.return;mark();return ()=>{log.push("close");return {done:true}}}};
    async function* f(){yield* it}const g=f();await g.next();try{await g.throw(7)}catch(e){return [e.name,log]}`;
  const expected={ok:true,returnValue:['TypeError',['get','close']]};
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error('Finished before checkpoint')})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject(expected);}
  let stripped=false;
  for(const node of Object.values(snapshot.heap??{})){
    const states=(node as {expressionStates?:Record<string,{kind:string;property?:unknown;call?:{property?:unknown}}>}).expressionStates;
    for(const state of Object.values(states??{}))if(state.kind==='yield-delegate'&&state.property!==undefined){
      delete state.property;delete state.call!.property;stripped=true;
    }
  }
  expect(stripped).toBe(true);
  const before=JSON.stringify(snapshot);
  for(let fork=0;fork<2;fork++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated getter')},'re-issue')}})).toMatchObject(expected);
  expect(JSON.stringify(snapshot)).toBe(before);
});

it.each([
  {name:'self-deleting return getter',member:'get return(){log.push("get");delete this.return;return ()=>{log.push("close");return {done:true}}}',expected:['TypeError',['get','close']]},
  {name:'throwing return getter',member:'get return(){log.push("get");throw 9}',expected:[9,['get']]},
  {name:'throwing close',member:'return(){log.push("close");throw 9}',expected:[9,['close']]},
  {name:'primitive close result',member:'return(){log.push("close");return 9}',expected:['TypeError',['close']]},
  {name:'absent return',member:'',expected:['TypeError',[]]},
  {name:'Proxy return lookup',member:'return(){log.push("close");return {done:true}}',proxy:true,expected:['TypeError',['throw','return','close']]},
  {name:'delegated return',member:'return(v){log.push(v);return {done:true,value:9}}',returning:true,expected:[9,[7]]}
])('retains custom async delegated $name',async({member,proxy,returning,expected})=>{
  const source=`const log=[];const target={[Symbol.asyncIterator](){return this},next(){return {value:1}},${member}};
    const it=${proxy?'new Proxy(target,{get(t,k,r){if(k==="throw"||k==="return")log.push(k);return Reflect.get(t,k,r)}})':'target'};
    async function* f(){yield* it}const g=f();await g.next();
    try{const r=await g.${returning?'return':'throw'}(7);return [r.value,log]}catch(e){return [e.name??e,log]}`;
  const original=run(source);
  let snapshot=JSON.parse(await dump(original)),result;
  expect(await original).toMatchObject({ok:true,returnValue:expected});
  for(let slice=0;slice<70;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});
