import {expect,it,vi} from "vitest";
import {Budget,dump,run} from "./index.js";

it("retains converted lastIndex while a split segment awaits array admission",async()=>{
  const source=`prefix();let position=0;const receiver={flags:'',constructor:{[Symbol.species]:function(){return {
    get lastIndex(){return {valueOf(){cursor();return position+1}}},set lastIndex(value){position=value},
    exec(){executed();return {length:1}}
  }}}};return RegExp.prototype[Symbol.split].call(receiver,'abc');`;
  const prefix=vi.fn(),cursor=vi.fn(),executed=vi.fn();const bindings={prefix,cursor,executed};
  const task=run(source,{bindings,budget:new Budget({arrayLength:2})});
  await expect(task).rejects.toMatchObject({budget:"arrayLength"});
  expect(cursor).toHaveBeenCalledTimes(3);expect(executed).toHaveBeenCalledTimes(3);
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings}))
    .toMatchObject({ok:true,returnValue:["","","",""]});
  expect(prefix).toHaveBeenCalledOnce();expect(cursor).toHaveBeenCalledTimes(3);expect(executed).toHaveBeenCalledTimes(3);
});

it.each([false,true])("retains split captures across array admission (extension=%s)",async extension=>{
  const source=`prefix();let calls=0,reads=0;const receiver={constructor:{[Symbol.species]:function(){return {
    exec(){calls++;if(this.lastIndex>0)return null;this.lastIndex=2;return {length:3,get 1(){capture();return 'one'},get 2(){capture();return ++reads===1?'two':'changed'}}}
  }}},flags:''};const parts=RegExp.prototype[Symbol.split].call(receiver,'a,b');return [parts,calls];`;
  const prefix=vi.fn(),capture=vi.fn();const bindings={prefix,capture};
  const task=run(source,{bindings,extensions:extension?[]:undefined,budget:new Budget({arrayLength:2})});
  await expect(task).rejects.toMatchObject({budget:"arrayLength"});
  expect(capture).toHaveBeenCalledTimes(2);
  let snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  const retry=run(source,{snapshot,bindings,extensions:extension?[]:undefined,budget:new Budget({arrayLength:2})});
  await expect(retry).rejects.toMatchObject({budget:"arrayLength"});
  snapshot=JSON.parse(await dump(retry,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings,extensions:extension?[]:undefined}))
    .toMatchObject({ok:true,returnValue:[["","one","two","b"],2]});
  expect(prefix).toHaveBeenCalledOnce();expect(capture).toHaveBeenCalledTimes(2);
});

it.each(["input","flags"])("retains split %s primitive conversion before string admission",async location=>{
  const source=`prefix();const value={toString(){converted();return 1e20}};
    const receiver={constructor:{[Symbol.species]:function(_,flags){constructed(flags);return {exec(){return null}}}},flags:${location==="flags"?"value":"''"}};
    return RegExp.prototype[Symbol.split].call(receiver,${location==="input"?"value":"'x'"});`;
  const prefix=vi.fn(),converted=vi.fn(),constructed=vi.fn();const bindings={prefix,converted,constructed};
  const task=run(source,{bindings,budget:new Budget({stringLength:16})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  expect(converted).toHaveBeenCalledOnce();expect(constructed).not.toHaveBeenCalled();
  let snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  const retry=run(source,{snapshot,bindings,budget:new Budget({stringLength:16})});
  await expect(retry).rejects.toMatchObject({budget:"stringLength"});
  snapshot=JSON.parse(await dump(retry,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings}))
    .toMatchObject({ok:true,returnValue:[location==="input"?"100000000000000000000":"x"]});
  expect(prefix).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();
});

it.each([false,true])("retains split flag conversion across string admission (extension=%s)",async extension=>{
  const source=`prefix();const receiver={constructor:{[Symbol.species]:function(_,flags){constructed(flags);return {exec(){return null}}}},
    get flags(){flagsRead();return {toString(){converted();return 'g'.repeat(32)}}}};
    return RegExp.prototype[Symbol.split].call(receiver,'x');`;
  const prefix=vi.fn(),flagsRead=vi.fn(),converted=vi.fn(),constructed=vi.fn();const bindings={prefix,flagsRead,converted,constructed};
  const task=run(source,{bindings,extensions:extension?[]:undefined,budget:new Budget({stringLength:32})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  let snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  const retry=run(source,{snapshot,bindings,extensions:extension?[]:undefined,budget:new Budget({stringLength:32})});
  await expect(retry).rejects.toMatchObject({budget:"stringLength"});
  snapshot=JSON.parse(await dump(retry,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings,extensions:extension?[]:undefined}))
    .toMatchObject({ok:true,returnValue:["x"]});
  expect(prefix).toHaveBeenCalledOnce();expect(flagsRead).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();
  expect(constructed.mock.calls).toEqual([["g".repeat(32)+"y"],["g".repeat(32)+"y"]]);
});
