import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";
import {restore} from "./restore.js";

it.each([
  {name:"fromBase64",body:`return Uint8Array.fromBase64(' YW Jj ZA == ');`,expected:new Uint8Array([97,98,99,100])},
  {name:"toBase64",body:`return bytes.toBase64({alphabet:'base64url',omitPadding:true});`,expected:"AQKr_w"},
  {name:"setFromBase64",body:`return [bytes.setFromBase64('q80JCA=='),bytes];`,expected:[{read:8,written:4},new Uint8Array([171,205,9,8])]},
  {name:"setFromBase64 syntax error",body:`try{bytes.setFromBase64('YWJjXX?')}catch(error){return [error.name,bytes]}`,expected:["SyntaxError",new Uint8Array([97,98,99,255])]}
])("retains Uint8Array $name across one-step budgets",async({name,body,expected})=>{
  const source=`effect();const bytes=new Uint8Array([1,2,171,255]);await 0;${body}`,effect=vi.fn();
  const initial=run(source,{bindings:{effect}});
  let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject({ok:true,returnValue:expected});
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    const heap=snapshot.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame" && node.operation===`Uint8Array.${name}`);
    if(frame){
      const progress=heap[frame.state.id].entries;
      const invalid=structuredClone(snapshot),nodes=invalid.heap as Record<string,any>;
      nodes[progress.options.id].entries.phase="invalid";
      expect(()=>restore(invalid,{source})).toThrow();
      if(progress.decode)for(const field of ["index","maxLength","read","phase"]){
        const corrupt=structuredClone(snapshot),entries=(corrupt.heap as Record<string,any>)[progress.decode.id].entries;
        entries[field]=field==="phase"?"invalid":-1;
        expect(()=>restore(corrupt,{source})).toThrow();
      }
    }
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
  expect(effect).toHaveBeenCalledOnce();
});

it.each(["fromBase64","toBase64","setFromBase64"])("retains %s option getters",async method=>{
  const options=`const options={get alphabet(){delete options.alphabet;mark();return 'base64url'},get ${method==="toBase64"?"omitPadding":"lastChunkHandling"}(){delete options.${method==="toBase64"?"omitPadding":"lastChunkHandling"};mark();return ${method==="toBase64"?"true":"'strict'"}}};`;
  const expression=method==="fromBase64"?`Uint8Array.fromBase64('-_8',options)`:method==="toBase64"?`new Uint8Array([251,255]).toBase64(options)`:`new Uint8Array(2).setFromBase64('-_8=',options)`;
  const source=`effect();${options}try{return ${expression};}catch(error){return error.name;}`,effect=vi.fn();
  const expected=method==="fromBase64"?"SyntaxError":method==="toBase64"?"-_8":{read:4,written:2};
  const entered=Promise.withResolvers<void>();
  const initial=run(source,{bindings:{effect,mark:()=>entered.resolve()}});
  try{
    await entered.promise;await initial.pause();let snapshot:RunSnapshot=JSON.parse(await dump(initial));
    const mark=vi.fn();
    const task=run(source,{snapshot,bindings:{effect,mark}}),result=await task;
    expect(result).toMatchObject({ok:true,returnValue:expected});
    expect(mark).toHaveBeenCalledOnce();expect(effect).toHaveBeenCalledOnce();
  }finally{initial.resume();await initial;}
});

it("retains bytes read by toBase64 across repeated output failures",async()=>{
  const source=`effect();const bytes=new Uint8Array([251,255]);await 0;return bytes.toBase64();`,effect=vi.fn();
  const initial=run(source,{bindings:{effect}});
  let snapshot:RunSnapshot=JSON.parse(await dump(initial));await initial;
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({stringLength:3})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
    const buffer=Object.values(snapshot.heap as Record<string,any>).find(node=>node.kind==="arraybuffer"&&node.bytes?.length===2);
    buffer.bytes[1]=0;
  }
  expect(await run(source,{snapshot,bindings:{effect}})).toMatchObject({ok:true,returnValue:"+/8="});
  expect(effect).toHaveBeenCalledOnce();
});

it.each([
  {text:" Zg= = \n",options:"{lastChunkHandling:'strict'}",expected:[102]},
  {text:"YWJjZA",options:"{lastChunkHandling:'stop-before-partial'}",expected:[97,98,99]},
  {text:"Zg",options:"{}",expected:[102]},
  {text:"Zh==",options:"{lastChunkHandling:'strict'}",expected:"SyntaxError"}
])("retains padding and chunk handling for $text",async({text,options,expected})=>{
  const source=`await 0;try{return Uint8Array.fromBase64(${JSON.stringify(text)},${options});}catch(e){return e.name;}`;
  const initial=run(source);let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;await initial;
  for(let slice=0;slice<70;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:typeof expected==="string"?expected:new Uint8Array(expected)});
});

it("retains decoded chunks across repeated allocation failures",async()=>{
  const source=`effect();await 0;return Uint8Array.fromBase64('YWJjZGU=');`,effect=vi.fn();
  const initial=run(source,{bindings:{effect}});let snapshot:RunSnapshot=JSON.parse(await dump(initial));await initial;
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({arrayLength:4})});
    await expect(task).rejects.toMatchObject({budget:"arrayLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
    const heap=snapshot.heap as Record<string,any>,frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="Uint8Array.fromBase64");
    const progress=heap[heap[frame.state.id].entries.decode.id].entries;
    expect(progress).toMatchObject({phase:"append",index:8,read:4,final:true});
    expect(heap[progress.bytes.id].items).toEqual([97,98,99]);
    expect(heap[progress.chunk.id].items).toEqual([25,6,20]);
  }
  expect(await run(source,{snapshot,bindings:{effect}})).toMatchObject({ok:true,returnValue:new Uint8Array([97,98,99,100,101])});
  expect(effect).toHaveBeenCalledOnce();
});
