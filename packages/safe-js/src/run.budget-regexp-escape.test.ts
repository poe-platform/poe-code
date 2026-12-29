import {expect, it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';
import {createRegexGlobals} from './interp/globals/regex.js';
import {materializeFunctionProperties} from './interp/object-model.js';
import {createReflectionFrame} from './interp/reflection-frame.js';
import {isSandboxClosure} from './interp/values.js';

it.each([1,2])('retains RegExp.escape progress across %s-step checkpoints',async maxSteps=>{
 const source=`let calls=0;function escape(){calls++;return RegExp.escape('a-b/\\n😀')}await 0;return [escape(),calls]`;
 const initial=run(source),expected={ok:true,returnValue:['\\x61\\x2db\\/\\n😀',1]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<80;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['', 'a', 'a-b/\n😀', '\ud800A\udc00', '\u2028\u00a0\ufeff', '^$.*+?()[]{}|\\'])('charges each code point once across restored escape cursors: %j', input=>{
 const normal=new Budget(),original=materializeFunctionProperties(createRegexGlobals({budget:normal}).RegExp).escape;
 if(!isSandboxClosure(original))throw new Error('Missing escape');
 const expected=original.call([input]);
 let frame=createReflectionFrame('RegExp.escape'),result,steps=0;
 for(let slice=0;slice<=input.length;slice++){
  const budget=new Budget({maxSteps:1});
  const method=materializeFunctionProperties(createRegexGlobals({budget}).RegExp).escape;
  if(!isSandboxClosure(method))throw new Error('Missing escape');
  try{result=method.call([input],{reflectionFrame:frame,stack:[],thisValue:undefined});steps+=budget.stepsUsed;break}
  catch(error){expect(error).toMatchObject({budget:'steps'});steps+=budget.stepsUsed-1;}
  expect(budget.currentDataSize).toBe(0);
  frame=structuredClone(frame);
 }
 expect(result).toBe(expected);
 expect(steps).toBe(normal.stepsUsed);
});

it('restores an unfinished escape independently and rejects invalid cursor state',async()=>{
 const source=`await 0;return RegExp.escape('a-😀')`,initial=run(source),expected={ok:true,returnValue:'\\x61\\x2d😀'};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<25;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='RegExp.escape');
  if(frame===undefined)continue;
  const saved=JSON.stringify(snapshot);
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  expect(JSON.stringify(snapshot)).toBe(saved);
  heap[frame.state.id].entries.index=-1;
  await expect(run(source,{snapshot})).rejects.toMatchObject({name:'SnapshotValidationError'});
  return;
 }
 throw new Error('No escape continuation');
});

it.each([7,8])('counts restored escape text once under dataSize %s',dataSize=>{
 const budget=new Budget({dataSize}),frame=createReflectionFrame('RegExp.escape');
 frame.state={index:1,text:'\\x61'};
 budget.reconcileDataUsage(4);
 const method=materializeFunctionProperties(createRegexGlobals({budget}).RegExp).escape;
 if(!isSandboxClosure(method))throw new Error('Missing escape');
 const invoke=()=>method.call(['a-'],{reflectionFrame:frame,stack:[],thisValue:undefined});
 if(dataSize===7)expect(invoke).toThrowError(expect.objectContaining({budget:'dataSize'}));
 else expect(invoke()).toBe('\\x61\\x2d');
 expect(budget.currentDataSize).toBe(4);
});
