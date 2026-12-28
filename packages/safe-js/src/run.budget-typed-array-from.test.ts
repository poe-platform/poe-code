import {expect,it} from "vitest";
import {Budget,dump,restore,run,type RunSnapshot} from "./index.js";

it.each([
  ['array input',`const a=Uint8Array.from([4]);return [a.length,a[0]];`,[1,4]],
  ['array-like mapping',`let log='';const a=Uint8Array.from({get length(){log+='l';return 1},get 0(){log+='g';return 4}},function(v,i){log+='m'+i;return v+this.n},{n:1});return [log,a[0]];`,['lgm0',5]],
  ['custom iterable',`let log='';const input={[Symbol.iterator](){log+='i';let done=false;return {next(){log+='n';const previous=done;done=true;return {get done(){log+='d';return previous},get value(){log+='v';return 4}}}}}};const a=Uint8Array.from(input,v=>{log+='m';return v});return [log,a[0]];`,['indvndm',4]],
  ['BigInt conversion cost',`let calls=0;const a=BigInt64Array.from([{valueOf(){calls++;return '12345'}}]);return [calls,a[0]===12345n];`,[1,true]],
  ['detached empty result',`const out=new Uint8Array(0);out.buffer.transfer();function C(){return out}try{Uint8Array.from.call(C,[]);return 'accepted'}catch(e){return e.name}`, 'TypeError']
] as const)('retains TypedArray.from %s across one-step checkpoints',async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<180;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});

it.each([
  ['iterable exhaustion before construction and mapping',`let log='';function* input(){log+='a';yield 1;log+='b';yield 2;log+='e'}function C(n){log+='c';return new Uint8Array(n)}const a=Uint8Array.from.call(C,input(),v=>{log+='m'+v;return v});return [log,...a];`,['abecm1m2',1,2]],
  ['array-like construction before element access',`let log='';function C(n){log+='c';return new Uint8Array(n)}const a=Uint8Array.from.call(C,{get length(){log+='l';return 1},get 0(){log+='g';return 7}},v=>{log+='m';return v});return [log,a[0]];`,['lcgm',7]],
  ['abrupt iterator result',`let log='',caught;const input={[Symbol.iterator](){return {next(){log+='n';return {get done(){log+='d';throw 7}}},return(){log+='r';return {}}}}};try{Uint8Array.from(input)}catch(e){caught=e}return [log,caught];`,['nd',7]],
  ['abrupt mapper after exhaustion',`let log='',caught;function* input(){try{log+='a';yield 1;log+='b'}finally{log+='f'}}try{Uint8Array.from(input(),()=>{log+='m';throw 7})}catch(e){caught=e}return [log,caught];`,['abfm',7]],
  ['actual result content type',`function C(){return new Uint8Array(1)}return BigInt64Array.from.call(C,[7])[0];`,7],
  ['short result before mapper',`let calls=0,caught;function C(){return new Uint8Array(0)}try{Uint8Array.from.call(C,[1],v=>{calls++;return v})}catch(e){caught=e.name}return [calls,caught];`,[0,'TypeError']],
  ['BigInt boolean cost',`let calls=0;const a=BigUint64Array.from([0],()=>({valueOf(){calls++;return true}}));return [calls,a[0]===1n];`,[1,true],8],
  ['detachment during mapping',`let calls=0;const out=new Uint8Array(2);function C(){return out}const a=Uint8Array.from.call(C,[1,2],v=>{calls++;if(v===1)out.buffer.transfer();return v});return [calls,a.length];`,[2,0]],
  ['string source',`return [...Uint8Array.from('12')];`,[1,2]],
  ['Proxy iterator result properties',`let log='';const input={[Symbol.iterator](){let index=0;return {next(){index++;return new Proxy({done:index>1,value:7},{get(t,k,r){log+=k+',';return Reflect.get(t,k,r)}})}}}};const a=Uint8Array.from(input);return [log,a[0]];`,['done,value,done,',7]],
  ['out-of-bounds empty result',`const buffer=new ArrayBuffer(2,{maxByteLength:2});const out=new Uint8Array(buffer,1);buffer.resize(0);function C(){return out}try{Uint8Array.from.call(C,[]);return 'accepted'}catch(e){return e.name}`,'TypeError']
] as const)('preserves TypedArray.from %s across checkpoints',async(_name,source,returnValue,maxSteps=1)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<220;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});

it('restores TypedArray.from conversion repeatedly and rejects skipped or mismatched work',async()=>{
  const source='let calls=0;const a=BigInt64Array.from([1],()=>({valueOf(){calls++;return "12345"}}));return [calls,a[0]===12345n];';
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<90;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='TypedArray.from'&&heap[node.state?.id]?.entries.phase==='bigint');
    if(frame===undefined)continue;
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:[1,true]});
    for(const change of ['write','number-content','position']){
      const changed=structuredClone(snapshot!);const state=(changed.heap as Record<string,any>)[frame.state.id].entries;
      if(change==='write'){state.phase='write';delete state.cost}
      else if(change==='number-content')(changed.heap as Record<string,any>)[state.result.id].arrayType='Uint8Array';
      else state.index=state.length;
      expect(()=>restore(changed,{source}),change).toThrow();
    }
    return;
  }
  throw new Error('No TypedArray.from conversion checkpoint');
});

it.each(['42','null','{}','undefined'])('resumes a non-callable iterator next value %s with the original TypeError',async(next)=>{
  const source=`let calls=0;try{Uint8Array.from({[Symbol.iterator](){calls++;return {next:${next}}}})}catch(e){return [calls,e.name]}`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:[1,'TypeError']});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<60;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[1,'TypeError']});
});
