import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {method:"concat",call:"Iterator.concat(input)"},
  {method:"zip",call:"Iterator.zip([input])"},
  {method:"zipKeyed",call:"Iterator.zipKeyed({a:input})"}
])("retains $method creation across one-step budget slices", async ({call}) => {
  const source=`let n=0;const input=Object.create({get [Symbol.iterator](){n++;return ()=>({next(){return {done:true}}})}});
    await 0;const h=${call};return [h[Symbol.toStringTag],n]`;
  const outcome={ok:true,returnValue:["Iterator Helper",1]};
  const initial=run(source);
  let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result,checked=false;
  expect(await initial).toMatchObject(outcome);
  for(let slice=0;slice<200;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    if(!checked && Object.values(snapshot.heap ?? {}).some(entry => {
      const frame=entry as {kind:string;operation:string;checkpoint?:true};
      return frame.kind === "iterator-helper-frame" && frame.checkpoint;
    })){
      checked=true;
      for(let fork=0;fork<2;fork++)expect(await run(source,{snapshot})).toMatchObject(outcome);
    }
  }
  expect(result).toMatchObject(outcome);
  expect(checked).toBe(true);
});

it.each([
  {name:"concat abrupt getter",setup:"let opened=0;const a={[Symbol.iterator](){opened++;return [1].values()}};const b={get [Symbol.iterator](){throw 7}}",operation:"try{Iterator.concat(a,b)}catch(e){return [e,opened]}",expected:[7,0]},
  {name:"zip acquisition cleanup",setup:"const events=[];const first={next(){return {value:1}},return(){events.push('inner');return {}}};let n=0;const inputs={[Symbol.iterator](){return {next(){return {value:n++===0?first:7}},return(){events.push('outer');return {}}}}}",operation:"try{Iterator.zip(inputs)}catch(e){return [e.name,events]}",expected:["TypeError",["inner","outer"]]},
  {name:"zip padding cleanup",setup:"const events=[];const padding={[Symbol.iterator](){return {next(){events.push('next');return {value:9}},return(){events.push('return');return {}}}}}",operation:"const h=Iterator.zip([[1]],{mode:'longest',padding});return [events,h.next().value]",expected:[["next","return"],[1]]},
  {name:"zipKeyed proxy enumeration",setup:"const events=[];const inputs=new Proxy({a:[1]},{ownKeys(){events.push('keys');return ['a']},getOwnPropertyDescriptor(t,k){events.push('descriptor');return Reflect.getOwnPropertyDescriptor(t,k)},get(t,k){events.push('get');return t[k]}})",operation:"const h=Iterator.zipKeyed(inputs);return [events,h.next().value.a]",expected:[["keys","descriptor","get"],1]},
  {name:"zipKeyed padding getter",setup:"let calls=0;const padding={get a(){calls++;return 9}}",operation:"const h=Iterator.zipKeyed({a:[]},{mode:'longest',padding});return [calls,h.next().done]",expected:[1,true]},
  {name:"zip strict mode",setup:"",operation:"const h=Iterator.zip([[1]],{mode:'strict'});return h.next().value",expected:[1]}
])("preserves $name through budget slices",async({setup,operation,expected})=>{
  const source=`${setup};await 0;${operation}`;
  const initial=run(source);
  let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject({ok:true,returnValue:expected});
  for(let slice=0;slice<150;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:3})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});
