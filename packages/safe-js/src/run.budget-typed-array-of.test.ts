import {expect,it} from "vitest";
import {Budget,dump,restore,run,type RunSnapshot} from "./index.js";

it.each([
  ['plain elements',`const a=Uint8Array.of(7,8);return [a.length,a[0],a[1]];`,[2,7,8]],
  ['element conversion',`let log='';const a=Uint8Array.of({valueOf(){log+='a';return 7}},{valueOf(){log+='b';return 8}});return [log,a[0],a[1]];`,['ab',7,8]],
  ['custom construction',`let log='';const C=new Proxy(Uint8Array,{construct(t,a,n){log+='c';return Reflect.construct(t,a,n)}});const a=Uint8Array.of.call(C,{valueOf(){log+='v';return 7}});return [log,a[0]];`,['cv',7]],
  ['BigInt conversion cost',`let calls=0;const a=BigInt64Array.of({valueOf(){calls++;return '12345'}});return [calls,String(a[0])];`,[1,'12345']]
  ,['empty input',`const a=Uint8Array.of();return [a.length,a instanceof Uint8Array];`,[0,true]],
  ['existing result and tail',`let calls=0;const out=new Uint8Array([1,2,3]);function C(){calls++;return out}const a=Uint8Array.of.call(C,7,8);return [calls,a===out,...a];`,[1,true,7,8,3]],
  ['short result',`let log='',caught;function C(){log+='c';return new Uint8Array(0)}try{Uint8Array.of.call(C,{valueOf(){log+='v';return 1}})}catch(e){caught=e.name}return [log,caught];`,['c','TypeError']],
  ['detached empty result',`const out=new Uint8Array(0);out.buffer.transfer();function C(){return out}try{Uint8Array.of.call(C);return 'accepted'}catch(e){return e.name}`, 'TypeError'],
  ['out-of-bounds empty result',`const buffer=new ArrayBuffer(2,{maxByteLength:2});const out=new Uint8Array(buffer,1);buffer.resize(0);function C(){return out}try{Uint8Array.of.call(C);return 'accepted'}catch(e){return e.name}`, 'TypeError'],
  ['actual result content type',`let calls=0;function C(){return new Uint8Array(1)}const a=BigInt64Array.of.call(C,{valueOf(){calls++;return 7}});return [calls,a[0]];`,[1,7]],
  ['Float16 conversion',`let calls=0;const a=Float16Array.of({valueOf(){calls++;return 1.5}});return [calls,a[0]];`,[1,1.5]],
  ['abrupt conversion keeps prior writes',`let calls=0,caught;const out=new Uint8Array(2);function C(){return out}try{Uint8Array.of.call(C,{valueOf(){calls++;return 7}},{valueOf(){calls++;throw 8}})}catch(e){caught=e}return [calls,caught,out[0],out[1]];`,[2,8,7,0]],
  ['detachment during conversion',`let calls=0;const out=new Uint8Array(2);function C(){return out}const a=Uint8Array.of.call(C,{valueOf(){calls++;out.buffer.transfer();return 7}},{valueOf(){calls++;return 8}});return [calls,a.length];`,[2,0]],
  ['BigInt boolean cost',`let calls=0;const a=BigUint64Array.of({valueOf(){calls++;return true}});return [calls,String(a[0])];`,[1,'1'],8]
] as const)('retains TypedArray.of %s across step checkpoints',async(_name,source,returnValue,steps=1)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<180;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:steps})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});

it.each(['write','number-content'])('rejects invalid TypedArray.of conversion state: %s',async(change)=>{
  const source=`let calls=0;const a=BigInt64Array.of({valueOf(){calls++;return '12345'}});return [calls,String(a[0])];`;
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<90;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='TypedArray.of'&&heap[node.state?.id]?.entries.phase==='bigint');
    if(frame===undefined)continue;
    expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:[1,'12345']});
    const changed=structuredClone(snapshot!);const progress=(changed.heap as Record<string,any>)[frame.state.id].entries;
    if(change==='write'){progress.phase='write';delete progress.cost;progress.current='12345'}
    else (changed.heap as Record<string,any>)[progress.result.id].arrayType='Uint8Array';
    expect(()=>restore(changed,{source})).toThrow();
    return;
  }
  throw new Error('No TypedArray.of conversion checkpoint');
});

it('rejects a TypedArray.of step with a suspended constructor call',async()=>{
  const source='const out=new Uint8Array(1);function C(){let calls=0;calls++;return out}return Uint8Array.of.call(C,7)[0];';
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<90;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='TypedArray.of'&&node.call!==undefined&&heap[node.state?.id]?.entries.phase==='construct');
    if(frame===undefined)continue;
    expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:7});
    const result=Object.entries(heap).find(([,node])=>node.kind==='typedarray'&&node.arrayType==='Uint8Array');
    expect(result).toBeDefined();
    const changed=structuredClone(snapshot!);const progress=(changed.heap as Record<string,any>)[frame.state.id].entries;
    progress.phase='step';progress.result={kind:'ref',id:Number(result![0])};
    expect(()=>restore(changed,{source})).toThrow();
    return;
  }
  throw new Error('No TypedArray.of constructor checkpoint');
});
