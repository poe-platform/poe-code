import {expect,it,vi} from "vitest";
import {run,dump,declareHostOperation} from "./index.js";

const cases=[false,true].flatMap(extensions=>[false,true].map(dataView=>({extensions,dataView})));

it.each(cases)("keeps backing storage distinct from a property named <buffer> ($extensions/$dataView)",async({extensions,dataView})=>{
  const buffer=Object.assign(new ArrayBuffer(4),{meta:Promise.resolve(1)});
  const input=Object.assign(dataView?new DataView(buffer):new Uint8Array(buffer),{"<buffer>":{meta:Promise.resolve(2)}});
  const source='export default async x=>[x.buffer.meta===x["<buffer>"].meta,await x.buffer.meta,await x["<buffer>"].meta]';
  const options={...(extensions?{extensions:[]}:{}),entryPointArgs:[input]};
  const original=run(source,options);
  expect(await original).toMatchObject({ok:true,returnValue:[false,1,2]});
  expect(await run(source,{...options,snapshot:JSON.parse(await dump(original))}))
    .toMatchObject({ok:true,returnValue:[false,1,2]});
});

it.each(cases)("reconnects backing storage and own-property inputs to late imports ($extensions/$dataView)",async({extensions,dataView})=>{
  const first=new Promise(()=>{}),second=new Promise(()=>{});
  const buffer=Object.assign(new ArrayBuffer(4),{meta:first});
  const input=Object.assign(dataView?new DataView(buffer):new Uint8Array(buffer),{"<buffer>":{meta:second}});
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve;});
  const boundary=declareHostOperation(()=>{entered();},"re-issue");
  const source=`export default async x=>{
    const a=x.buffer.meta,b=x["<buffer>"].meta;boundary();await a;await b;
    const {first,second}=await import("inputs");return [a===b,a===first,b===second];
  }`;
  const options={...(extensions?{extensions:[]}:{}),bindings:{boundary},entryPointArgs:[input],modules:{inputs:{first,second}}};
  const controller=new AbortController();
  const original=run(source,{...options,signal:controller.signal});
  void original.catch(()=>{entered();});
  let snapshot;
  try{await ready;await new Promise<void>(resolve=>setImmediate(resolve));await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{controller.abort();await original.catch(()=>undefined);}
  const provider=vi.fn(request=>({callId:request.callId,sourceHash:request.sourceHash,moduleId:request.moduleId,
    operation:request.operation,argumentDigest:request.argumentDigest,outcome:{status:"fulfilled" as const,value:7}}));
  const resumed=run(source,{...options,snapshot,hostCallResumeProvider:provider});
  expect(await resumed).toMatchObject({ok:true,returnValue:[false,true,true]});
  expect(provider).toHaveBeenCalledTimes(2);
  expect(await run(source,{...options,snapshot:JSON.parse(await dump(resumed)),hostCallResumeProvider:provider}))
    .toMatchObject({ok:true,returnValue:[false,true,true]});
  expect(provider).toHaveBeenCalledTimes(2);
});
