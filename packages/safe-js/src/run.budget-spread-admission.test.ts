import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each(["[...iter].join('')", "((...items)=>items.join(''))(...iter)"])("retains spread item admission without repeating iterator reads: %s", async expression => {
  const source = `let next=0,done=0,value=0;
    const iter={ [Symbol.iterator](){return this},next(){next++;return {
      get done(){done++;return next>2},get value(){value++;return next}
    }}};await 0;const result=${expression};return result+':'+next+':'+done+':'+value`;
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial));
  expect(await initial).toMatchObject({ok:true,returnValue:'12:3:3:2'});
  for (let failure=0;failure<2;failure++) {
    const task=run(source,{snapshot,budget:new Budget({arrayLength:1})});
    await expect(task).rejects.toMatchObject({budget:'arrayLength'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  for (let restore=0;restore<2;restore++)
    expect(await run(source,{snapshot:structuredClone(snapshot)})).toMatchObject({ok:true,returnValue:'12:3:3:2'});
});

it('resumes builtin spread iteration after admitting a saved item',async()=>{
  const source='await 0;return [..."ab"].join("")';
  const initial=run(source);
  const before:RunSnapshot=JSON.parse(await dump(initial));await initial;
  const task=run(source,{snapshot:before,budget:new Budget({arrayLength:1})});
  await expect(task).rejects.toMatchObject({budget:'arrayLength'});
  const snapshot:RunSnapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:'ab'});
});

it.each([
  'function f(){return [...iter]}const result=f();',
  'function* f(){yield [...iter]}const result=f().next().value;',
  'async function f(){return [...iter]}const result=await f();',
])('retains pending object identity across a nested spread frame: %s',async expression=>{
  const source=`const item={};let n=0;const iter={ [Symbol.iterator](){return this},next(){return {done:++n>2,value:item}}};
    await 0;${expression}return result.length===2&&result[0]===item&&result[1]===item&&n===3`;
  const initial=run(source);
  let snapshot:RunSnapshot=JSON.parse(await dump(initial));await initial;
  const limited=run(source,{snapshot,budget:new Budget({arrayLength:1})});
  await expect(limited).rejects.toMatchObject({budget:'arrayLength'});
  snapshot=JSON.parse(await dump(limited,{onFailure:'checkpoint'}));
  expect(snapshot.execution).toBeDefined();
  let result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try {result=await task;break;}
    catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:true});
});

it('retains an undefined spread value and validates the saved admission phase',async()=>{
  const source='let n=0;const iter={ [Symbol.iterator](){return this},next(){return {done:++n>2,value:undefined}}};await 0;return [...iter].length';
  const initial=run(source);
  const before:RunSnapshot=JSON.parse(await dump(initial));await initial;
  const task=run(source,{snapshot:before,budget:new Budget({arrayLength:1})});
  await expect(task).rejects.toMatchObject({budget:'arrayLength'});
  const snapshot:RunSnapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  expect(await run(source,{snapshot:structuredClone(snapshot)})).toMatchObject({ok:true,returnValue:2});
  const {restore}=await import('./restore.js');
  for(const change of ['phase','current','read','iteration','yield']){
    const changed=structuredClone(snapshot),heap=changed.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>Object.values(node.expressionStates??{}).some((state:any)=>state.kind==='spread'&&state.phase==='admit'))!;
    const state=Object.values(frame.expressionStates).find((state:any)=>state.kind==='spread') as any;
    if(change==='phase')delete state.phase;
    else if(change==='current')delete state.current;
    else if(change==='read')state.read='value';
    else if(change==='iteration')state.iteration=state.value;
    else frame.yieldNodeId++;
    expect(()=>restore(changed,{source}),change).toThrow();
  }
});
