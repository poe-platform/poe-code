import {expect,it} from "vitest";
import {Budget,dump,restore,run,type RunSnapshot} from "./index.js";

it.each([
  ['iterable string', 'new BigInt64Array([{valueOf(){calls++;return "12345"}}])', 12345n, 1],
  ['array-like boolean', 'new BigUint64Array({length:1,0:{valueOf(){calls++;return true}}})', 1n, 8]
] as const)('retains BigInt typed-array %s conversion cost across checkpoints',async(_name,expression,expected,maxSteps)=>{
  const source=`let calls=0;const a=${expression};return [calls,a[0]===${expected}n];`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:[1,true]});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<60;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[1,true]});
});

it.each([
  ['primitive string', `return new BigInt64Array(['12345'])[0]===12345n;`, true],
  ['negative value', `return new BigInt64Array([{toString(){return '-12345'}}])[0]===-12345n;`, true],
  ['unsigned wrapping', `return new BigUint64Array(['-1'])[0]===18446744073709551615n;`, true],
  ['iterable collection before conversion', `let log='';function* input(){log+='a';yield {valueOf(){log+='v';return '12345'}};log+='b'}const a=new BigInt64Array(input());return [log,a[0]===12345n];`, ['abv',true]],
  ['array-like read and conversion order', `let log='';const a=new BigInt64Array({length:2,get 0(){log+='0';return {valueOf(){log+='a';return '12'}}},get 1(){log+='1';return {valueOf(){log+='b';return '34'}}}});return [log,a[0]===12n,a[1]===34n];`, ['0a1b',true,true]],
  ['invalid string', `let calls=0;try{new BigInt64Array([{valueOf(){calls++;return 'invalid'}}])}catch(e){return [calls,e.name]}`, [1,'SyntaxError']],
  ['number rejection', `let calls=0;try{new BigInt64Array([{valueOf(){calls++;return 1}}])}catch(e){return [calls,e.name]}`, [1,'TypeError']]
] as const)('preserves BigInt construction %s across checkpoints',async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<120;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});

it('restores saved BigInt construction cost repeatedly and rejects a skipped conversion',async()=>{
  const source='let calls=0;const a=new BigInt64Array([{valueOf(){calls++;return "12345"}}]);return [calls,a[0]===12345n];';
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<70;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='BigInt64Array.create'&&heap[node.state?.id]?.entries.phase==='element-bigint');
    if(frame===undefined)continue;
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:[1,true]});
    const changed=structuredClone(snapshot!);const state=(changed.heap as Record<string,any>)[frame.state.id].entries;
    state.phase='element-write';delete state.cost;
    expect(()=>restore(changed,{source})).toThrow();
    return;
  }
  throw new Error('No BigInt construction cost checkpoint');
});
