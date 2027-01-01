import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";
import {restore} from "./restore.js";

it("keeps promise jobs queued while synchronous cloning reads guest getters",async()=>{
  expect(await run(`const log=[];Promise.resolve().then(()=>log.push('job'));
    const copy=structuredClone({get value(){log.push('getter');return 7}});
    log.push('after');await 0;return [log,copy.value];`))
    .toMatchObject({ok:true,returnValue:[["getter","after","job"],7]});
});

it("preserves transfer preparation and aliases through successive getter checkpoints",async()=>{
  const source=`effect();const buffer=new ArrayBuffer(2,{maxByteLength:8}), view=new Uint8Array(buffer), common={n:7};
    const options={get transfer(){delete options.transfer;mark();return [buffer]}};
    const input={common,view,get later(){delete input.later;buffer.resize(4);view[3]=9;mark();return common},buffer};
    const copy=structuredClone(input,options);
    return [copy.common===copy.later,copy.buffer===copy.view.buffer,copy.buffer.byteLength,copy.view[3],buffer.byteLength];`;
  const expected={ok:true,returnValue:[true,true,4,9,0]};
  const entered=Promise.withResolvers<void>(), effect=vi.fn();
  const initial=run(source,{bindings:{effect,mark:()=>entered.resolve()}});
  try {
    await entered.promise;await initial.pause();
    const first=JSON.parse(await dump(initial));
    const next=Promise.withResolvers<void>();
    const second=run(source,{snapshot:first,bindings:{effect,mark:()=>next.resolve()}});
    try {
      await next.promise;await second.pause();
      const snapshot=JSON.parse(await dump(second));
      for(let cycle=0;cycle<2;cycle++) {
        const mark=vi.fn();
        expect(await run(source,{snapshot,bindings:{effect,mark}})).toMatchObject(expected);
        expect(mark).not.toHaveBeenCalled();
      }
      for(const field of ["phase","index","size"]) {
        const invalid=structuredClone(snapshot);
        const heap=invalid.heap as Record<string,any>;
        const frame=Object.values(heap).find(node=>node.kind==="reflection-frame" && node.operation==="structuredClone");
        heap[frame.state.id].entries[field]=field==="phase"?"invalid":-1;
        expect(()=>restore(invalid,{source})).toThrow();
      }
    } finally {second.resume();expect(await second).toMatchObject(expected);}
    expect(effect).toHaveBeenCalledOnce();
  } finally {initial.resume();expect(await initial).toMatchObject(expected);}
});

it("retains native clone types and shared identities across budget slices",async()=>{
  const source=`const common={n:7},buffer=new ArrayBuffer(4),view=new Uint8Array(buffer);
    view[0]=9;const regex=/a+/g;regex.lastIndex=2;
    const input={common,map:new Map([[common,common]]),set:new Set([common]),error:new TypeError('bad',{cause:common}),
      regex,date:new Date(0),box:new Number(3),view,buffer};await 0;
    const c=structuredClone(input), key=[...c.map.keys()][0];
    return [key===c.common,c.map.get(key)===key,c.set.has(key),c.error.cause===key,c.error instanceof TypeError,
      c.regex.source,c.regex.lastIndex,c.date.getTime(),c.box.valueOf(),c.view.buffer===c.buffer,c.view[0]];`;
  const expected={ok:true,returnValue:[true,true,true,true,true,"a+",0,0,3,true,9]};
  const initial=run(source);
  let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++) {
    const task=run(source,{snapshot,budget:new Budget({maxSteps:5})});
    try {result=await task;break;}
    catch(error) {expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it("retains an Error message conversion across repeated output budget failures",async()=>{
  const source=`const error=new Error();delete error.stack;error.message={toString(){effect();return 1e20}};await 0;return structuredClone(error).message;`;
  const effect=vi.fn();
  const initial=run(source,{bindings:{effect:()=>{}}});
  let snapshot:RunSnapshot=JSON.parse(await dump(initial));
  expect(await initial).toMatchObject({ok:true,returnValue:"100000000000000000000"});
  for(let failure=0;failure<2;failure++) {
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({stringLength:10})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    expect(effect).toHaveBeenCalledOnce();
  }
  expect(await run(source,{snapshot,bindings:{effect}})).toMatchObject({ok:true,returnValue:"100000000000000000000"});
  expect(effect).toHaveBeenCalledOnce();
});

it.each([
  {name:"object getter",body:`const input={get x(){delete input.x;mark();return 7}};const copy=structuredClone(input);return [copy.x,Object.hasOwn(input,'x')];`,expected:[7,false]},
  {name:"transfer option getter",body:`const buffer=new ArrayBuffer(4);new Uint8Array(buffer)[0]=7;const options={get transfer(){delete options.transfer;mark();return [buffer]}};const copy=structuredClone(buffer,options);return [copy.byteLength,new Uint8Array(copy)[0],buffer.byteLength];`,expected:[4,7,0]},
  {name:"transfer iterator",body:`const buffer=new ArrayBuffer(4);const transfer={*[Symbol.iterator](){mark();yield buffer}};const copy=structuredClone(buffer,{transfer});return [copy.byteLength,buffer.byteLength];`,expected:[4,0]},
  {name:"Error message conversion",body:`const error=new Error();error.message={toString(){mark();return 'message'}};const copy=structuredClone(error);return [copy instanceof Error,copy.message];`,expected:[true,"message"]}
])("retains structuredClone during $name",async({body,expected})=>{
  const source=`effect();${body}`;
  const entered=Promise.withResolvers<void>();
  const effect=vi.fn();
  const initial=run(source,{bindings:{effect,mark:()=>entered.resolve()}});
  try {
    await entered.promise;
    await initial.pause();
    const snapshot=JSON.parse(await dump(initial));
    for(let cycle=0;cycle<2;cycle++) {
      const mark=vi.fn();
      expect(await run(source,{snapshot,bindings:{effect,mark}})).toMatchObject({ok:true,returnValue:expected});
      expect(mark).not.toHaveBeenCalled();
    }
    expect(effect).toHaveBeenCalledOnce();
  } finally {
    initial.resume();
    expect(await initial).toMatchObject({ok:true,returnValue:expected});
  }
});

it.each([
  {name:"Error prototype",body:`const value=new TypeError('bad');await 0;const copy=structuredClone(value);return [copy instanceof TypeError,copy.message];`,expected:[true,"bad"]},
  {name:"cyclic object",body:`const value={a:[1,2]};value.self=value;await 0;const copy=structuredClone(value);return [copy!==value,copy.self===copy,copy.a.join(',')];`,expected:[true,true,"1,2"]},
  {name:"buffer transfer",body:`const value=new ArrayBuffer(4);new Uint8Array(value)[0]=7;await 0;const copy=structuredClone({value,view:new Uint8Array(value)},{transfer:[value]});return [value.byteLength,copy.value===copy.view.buffer,copy.view[0]];`,expected:[0,true,7]}
])("retains structuredClone $name across one-step checkpoints",async({name,body,expected})=>{
  const source=`effect();${body}`;
  const effect=vi.fn();
  const initial=run(source,{bindings:{effect}});
  let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
  let beforeTransfer:RunSnapshot|undefined;
  expect(await initial).toMatchObject({ok:true,returnValue:expected});
  for(let slice=0;slice<80;slice++) {
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:1})});
    try {result=await task;break;}
    catch(error) {expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    const heap=snapshot.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame" && node.operation==="structuredClone");
    if(frame && heap[frame.state.id].entries.phase==="charge") beforeTransfer=snapshot;
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
  expect(effect).toHaveBeenCalledOnce();
  if(name==="buffer transfer") {
    expect(beforeTransfer).toBeDefined();
    const invalid=structuredClone(beforeTransfer!);
    const heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame" && node.operation==="structuredClone");
    delete heap[frame.state.id].entries.result;
    expect(()=>restore(invalid,{source})).toThrow();
  }
});
