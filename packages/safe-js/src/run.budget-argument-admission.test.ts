import {expect,it} from 'vitest';
import {Budget,declareHostOperation,dump,run,type RunSnapshot} from './index.js';

it.each([
  {setup:'function collect(a,b){return a+":"+b}',expression:'collect(mark(),2)',expected:'1:2'},
  {setup:'function collect(a,b){return a+":"+b}',expression:'collect(mark(),...[2])',expected:'1:2'},
  {setup:'class Collect{constructor(a,b){this.value=a+":"+b}}',expression:'new Collect(mark(),2).value',expected:'1:2'},
  {setup:'const items=[]',expression:'items.push(mark(),2)',expected:2},
  {setup:'function tag(strings,a,b){return a+":"+b}',expression:'tag`x${mark()}y${2}`',expected:'1:2'},
  {setup:'class Base{constructor(a,b){this.value=a+":"+b}}class Sub extends Base{constructor(){super(mark(),2)}}',expression:'new Sub().value',expected:'1:2'},
  {setup:'let reads=0;const target={name:"ok",get collect(){reads++;return function(a,b){return this.name+":"+reads+":"+a+":"+b}}}',expression:'target?.collect?.(mark(),2)',expected:'ok:1:1:2'},
])('retains completed arguments across admission failure: $expression',async({setup,expression,expected})=>{
  const source=`${setup};await 0;return ${expression}`;
  let calls=0;
  const bindings={mark:declareHostOperation(()=>++calls,'re-issue')};
  const initial=run(source,{bindings});
  let snapshot:RunSnapshot=JSON.parse(await dump(initial));await initial;calls=0;
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings,budget:new Budget({arrayLength:1})});
    await expect(task).rejects.toMatchObject({budget:'arrayLength'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
    expect(calls).toBe(1);
  }
  for(let restore=0;restore<2;restore++){
    expect(await run(source,{snapshot:structuredClone(snapshot),bindings})).toMatchObject({ok:true,returnValue:expected});
    expect(calls).toBe(1);
  }
});

it('retains argument identity while continuing through later step checkpoints',async()=>{
  const source='const item={};function f(a,b){return a===item&&a===b}await 0;return f(item,item)';
  const initial=run(source);
  let snapshot:RunSnapshot=JSON.parse(await dump(initial));await initial;
  const limited=run(source,{snapshot,budget:new Budget({arrayLength:1})});
  await expect(limited).rejects.toMatchObject({budget:'arrayLength'});
  snapshot=JSON.parse(await dump(limited,{onFailure:'checkpoint'}));
  let result;
  for(let slice=0;slice<50;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:true});
});

it('validates saved arguments against their pending source element',async()=>{
  const source='function f(a,b){return a+b}await 0;return f(1,...[2])';
  const initial=run(source);
  const before:RunSnapshot=JSON.parse(await dump(initial));await initial;
  const task=run(source,{snapshot:before,budget:new Budget({arrayLength:1})});
  await expect(task).rejects.toMatchObject({budget:'arrayLength'});
  const snapshot:RunSnapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const {restore}=await import('./restore.js');
  for(const change of ['index','phase','current','value','ref-kind','ref-extra','yield']){
    const changed=structuredClone(snapshot),heap=changed.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>Object.values(node.expressionStates??{}).some((state:any)=>state.kind==='call'&&state.phase==='admit'))!;
    const state=Object.values(frame.expressionStates).find((state:any)=>state.kind==='call'&&state.phase==='admit') as any;
    if(change==='index')state.index=2;
    else if(change==='phase')delete state.phase;
    else if(change==='current')delete state.current;
    else if(change==='value')state.current=2;
    else if(change==='ref-kind')delete state.current.kind;
    else if(change==='ref-extra')state.current.extra=1;
    else frame.yieldNodeId++;
    expect(()=>restore(changed,{source}),change).toThrow();
  }
});

it.each([false,true])('continues from super argument admission into constructor and field checkpoints (tail: %s)',async tail=>{
  const source=`let count=0;function finish(){return 42}class Base{base=++count;constructor(a,b){this.value=a+':'+b;${tail?'return finish()':''}}}
    class Sub extends Base{derived=++count;constructor(){super(mark(),2)}}
    await 0;const result=new Sub();return result.value+':'+result.base+':'+result.derived+':'+count`;
  let calls=0;
  const bindings={mark:declareHostOperation(()=>++calls,'re-issue')};
  const initial=run(source,{bindings});
  let snapshot:RunSnapshot=JSON.parse(await dump(initial));await initial;calls=0;
  const limited=run(source,{snapshot,bindings,budget:new Budget({arrayLength:1})});
  await expect(limited).rejects.toMatchObject({budget:'arrayLength'});
  snapshot=JSON.parse(await dump(limited,{onFailure:'checkpoint'}));
  let result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,bindings,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
    expect(calls).toBe(1);
  }
  expect(result).toMatchObject({ok:true,returnValue:'1:2:1:2:2'});
  expect(calls).toBe(1);
});
