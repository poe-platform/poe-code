import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([false,true].flatMap(groups=>[false,true].map(extension=>({groups,extension}))))
("retains replacement callback arguments (groups=$groups,extension=$extension)",async({groups,extension})=>{
  const source=`prefix();const groups={x:'b'};
    const r={flags:'',exec(){executed();return {0:'a',index:0,length:2,get 1(){read();return 'b'},${groups?"groups":""}}},
      [Symbol.replace]:RegExp.prototype[Symbol.replace]};
    return r[Symbol.replace]('a',function(match,capture,offset,input,named){called();
      return match==='a'&&capture==='b'&&offset===0&&input==='a'&&${groups?"named===groups":"named===undefined"}? 'ok':'bad'});`;
  const prefix=vi.fn(),executed=vi.fn(),read=vi.fn(),called=vi.fn();const bindings={prefix,executed,read,called};
  let snapshot:RunSnapshot|undefined;
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings,extensions:extension?[]:undefined,budget:new Budget({arrayLength:groups?4:3})});
    await expect(task).rejects.toMatchObject({budget:"arrayLength"});
    expect(prefix).toHaveBeenCalledOnce();expect(executed).toHaveBeenCalledOnce();expect(read).toHaveBeenCalledOnce();expect(called).not.toHaveBeenCalled();
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  for(let cycle=1;cycle<=2;cycle++){
    expect(await run(source,{snapshot,bindings,extensions:extension?[]:undefined})).toMatchObject({ok:true,returnValue:"ok"});
    expect(called).toHaveBeenCalledTimes(cycle);
  }
  expect(prefix).toHaveBeenCalledOnce();expect(executed).toHaveBeenCalledOnce();expect(read).toHaveBeenCalledOnce();
});

it("retains a completed callback through a later result limit",async()=>{
  const source=`const r={flags:'',exec(){executed();return {0:'a',index:0,length:2,1:'b'}},
    [Symbol.replace]:RegExp.prototype[Symbol.replace]};return r[Symbol.replace]('a',()=>{called();return 1e20});`;
  const executed=vi.fn(),called=vi.fn();const bindings={executed,called};let snapshot:RunSnapshot|undefined;
  for(const limits of [{arrayLength:3},{stringLength:16},{stringLength:16,arrayLength:2}]){
    const task=run(source,{snapshot,bindings,budget:new Budget(limits)});
    await expect(task).rejects.toMatchObject({budget:limits.stringLength?"stringLength":"arrayLength"});
    expect(called).toHaveBeenCalledTimes(limits.stringLength?1:0);expect(executed).toHaveBeenCalledOnce();
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  expect(await run(source,{snapshot,bindings,budget:new Budget({arrayLength:2})})).toMatchObject({ok:true,returnValue:"100000000000000000000"});
  expect(called).toHaveBeenCalledOnce();expect(executed).toHaveBeenCalledOnce();
});

it("preserves a callback throw after argument admission",async()=>{
  const source=`const token={};const r={flags:'',exec(){executed();return {0:'a',index:0,length:2,1:'b'}},
    [Symbol.replace]:RegExp.prototype[Symbol.replace]};try{return r[Symbol.replace]('a',()=>{called();throw token})}catch(error){return error===token}`;
  const executed=vi.fn(),called=vi.fn();const bindings={executed,called};
  const task=run(source,{bindings,budget:new Budget({arrayLength:3})});
  await expect(task).rejects.toMatchObject({budget:"arrayLength"});expect(called).not.toHaveBeenCalled();
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings})).toMatchObject({ok:true,returnValue:true});
  expect(called).toHaveBeenCalledOnce();expect(executed).toHaveBeenCalledOnce();
});
