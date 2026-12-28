import {expect,it} from "vitest";
import {Budget,dump,restore,run,type RunSnapshot} from "./index.js";

it.each([
  ['getter offset',`let calls=0;const value=view.getUint8({valueOf(){calls++;return 1}});return [calls,value];`,[1,0]],
  ['setter offset and value',`let log='';view.setUint16({valueOf(){log+='o';return 1}},{valueOf(){log+='v';return 258}},true);return [log,view.getUint8(1),view.getUint8(2)];`,['ov',2,1]],
  ['BigInt string conversion cost',`let log='';view.setBigInt64(0,{valueOf(){log+='v';return '12345'}},true);return [log,String(view.getBigInt64(0,true))];`,['v','12345']]
  ,['Float16 setter',`let log='';view.setFloat16({valueOf(){log+='o';return 2}},{valueOf(){log+='v';return 1.5}},true);return [log,view.getFloat16(2,true)];`,['ov',1.5]],
  ['negative zero offset',`let calls=0;view.setUint8({valueOf(){calls++;return -0.5}},9);return [calls,view.getUint8(0)];`,[1,9]],
  ['abrupt offset',`let log='',caught;try{view.setUint8({valueOf(){log+='o';throw 7}},{valueOf(){log+='v';return 1}})}catch(e){caught=e}return [log,caught,view.getUint8(0)];`,['o',7,0]],
  ['invalid index before value',`let log='',caught;try{view.setUint8({valueOf(){log+='o';return -1}},{valueOf(){log+='v';return 1}})}catch(e){caught=e.name}return [log,caught];`,['o','RangeError']],
  ['value before bounds check',`let calls=0,caught;try{view.setUint8(16,{valueOf(){calls++;return 1}})}catch(e){caught=e.name}return [calls,caught];`,[1,'RangeError']],
  ['detachment during value',`let log='',caught;try{view.setUint8({valueOf(){log+='o';return 0}},{valueOf(){log+='v';view.buffer.transfer();return 1}})}catch(e){caught=e.name}return [log,caught];`,['ov','TypeError']],
  ['endian uses truthiness',`let calls=0;view.setUint16(0,258,{valueOf(){calls++;return false}});return [calls,view.getUint8(0),view.getUint8(1)];`,[0,2,1]],
  ['invalid BigInt text',`let calls=0,caught;try{view.setBigInt64(0,{valueOf(){calls++;return 'oops'}})}catch(e){caught=e.name}return [calls,caught];`,[1,'SyntaxError']],
  ['BigInt boolean cost',`let calls=0;view.setBigUint64(0,{valueOf(){calls++;return true}});return [calls,String(view.getBigUint64(0))];`,[1,'1'],8]
] as const)('retains DataView %s across step checkpoints',async(_name,source,returnValue,steps=1)=>{
  const bindings=()=>({view:new DataView(new ArrayBuffer(16))});
  expect(await run(source,{bindings:bindings()})).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<400;slice++){
    const task=run(source,{snapshot,bindings:bindings(),budget:new Budget({maxSteps:steps})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});

it("rejects a DataView continuation that skips completed conversion",async()=>{
  const source=`let calls=0;view.setBigInt64(0,{valueOf(){calls++;return '12345'}},true);return calls;`;
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<90;slice++){
    const task=run(source,{snapshot,bindings:{view:new DataView(new ArrayBuffer(8))},budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='DataView.setBigInt64'&&heap[node.state?.id]?.entries.phase==='bigint');
    if(frame===undefined)continue;
    expect(await run(source,{snapshot,bindings:{view:new DataView(new ArrayBuffer(8))}})).toMatchObject({ok:true,returnValue:1});
    const changed=structuredClone(snapshot!);const progress=(changed.heap as Record<string,any>)[frame.state.id].entries;
    progress.phase='apply';delete progress.index;progress.value='12345';
    expect(()=>restore(changed,{source})).toThrow();
    return;
  }
  throw new Error('No DataView conversion checkpoint');
});
