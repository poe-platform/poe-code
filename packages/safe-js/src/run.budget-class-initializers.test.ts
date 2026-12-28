import {expect,it,vi} from 'vitest';
import {Budget,dump,run} from './index.js';

it.each([10, 11, 12, 14, 15, 16])('retains construction from an ordinary base at step %i', async steps => {
  const source = 'function Base(){}class C extends Base{}const c=new C();return c instanceof C;';
  const execution = run(source, {budget: new Budget({maxSteps: steps})});
  await expect(execution).rejects.toMatchObject({code: 'budgetExceeded', budget: 'steps'});
  const snapshot = JSON.parse(await dump(execution, {onFailure: 'checkpoint'}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: true});
});

it.each(Array.from({length:11}, (_, index) => index + 4))('retains static field progress at step %i',async steps=>{
  const source='let n=0;class C{static x=(n++,1+2+3+4)}return [C.x,n]';
  const execution=run(source,{budget:new Budget({maxSteps:steps})});
  await expect(execution).rejects.toMatchObject({code:'budgetExceeded',budget:'steps'});
  const snapshot=JSON.parse(await dump(execution,{onFailure:'checkpoint'}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,budget:new Budget({maxSteps:500})})).toMatchObject({ok:true,returnValue:[10,1]});
});

it.each([
  {name: 'inherited construction', source: 'class A{m(){return 1}}class B extends A{}return new B().m();', expected: 1, calls: 0},
  {name: 'inherited accessor', source: 'class A{get m(){effect();return this.x}}class B extends A{x=5}return new B().m;', expected: 5, calls: 1}
].flatMap(test => [1, 2].map(steps => ({...test, steps}))))('finishes $name with $steps steps per slice', async ({source, expected, calls, steps}) => {
  const effect = vi.fn();
  let snapshot;
  let result;
  for (let slice = 0; slice < 40; slice++) {
    const execution = run(source, {snapshot, bindings: {effect}, budget: new Budget({maxSteps: steps})});
    try { result = await execution; break; }
    catch (error) { expect(error).toMatchObject({code: 'budgetExceeded', budget: 'steps'}); }
    snapshot = JSON.parse(await dump(execution, {onFailure: 'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: expected});
  expect(effect).toHaveBeenCalledTimes(calls);
});

it.each([
  ['implicit base','class C{x=(events.push(1),7)}'],
  ['explicit base','class C{x=(events.push(1),7);constructor(){events.push(2)}}'],
  ['implicit derived','class C extends Object{x=(events.push(1),7)}'],
  ['explicit derived','class C extends Object{x=(events.push(1),7);constructor(){super();events.push(2)}}'],
])('resumes %s fields across three-step slices',async(name,definition)=>{
  const source=`const events=[];${definition}const c=new C();return [c.x,events]`;
  let snapshot;
  let result;
  for(let slice=0;slice<40;slice++){
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:3})});
    try{result=await execution;break}catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'})}
    snapshot=JSON.parse(await dump(execution,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[7,name.startsWith('explicit')?[1,2]:[1]]});
});

it("advances a computed class key with one step without repeating the key call", async () => {
  const source = "let calls=0;function key(){calls++;return 'm';}class C{[key()](){return 7;}}return [new C().m(),calls];";
  let snapshot;
  let result;
  for(let slice=0;slice<55;slice++) {
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await execution;break;}catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(execution,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[7,1]});
});

it("advances instanceof a derived class with one step",async()=>{
  const source="class Base{}class C extends Base{}const c=new C();return c instanceof C;";
  let snapshot,result;
  for(let slice=0;slice<35;slice++){
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await execution;break;}catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:true});
});
