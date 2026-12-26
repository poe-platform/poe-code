import {expect, it, vi} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";
import {serializeSafeJSSnapshot} from "./snapshot/dump-format.js";
import type {RunSnapshot} from "./run.js";

it.each([
  {name: "sync generator finally", source: "function* work(){try{yield 7}finally{mark();const tail=1}}for(const value of work())return value"},
  {name: "sync adapter finally", source: "function* work(){try{yield 7}finally{mark();const tail=1}}for await(const value of work())return value"},
  {name: "async generator finally", source: "async function* work(){try{yield 7}finally{mark();const tail=1}}for await(const value of work())return value"},
  {name: "ordinary return", source: "const iterator={next(){return {value:7,done:false}},return(){mark();return {done:true}},[Symbol.iterator](){return this}};for(const value of iterator)return value"},
  {name: "async return prefix", source: "const iterator={next(){return {value:7,done:false}},async return(){mark();return {done:true}},[Symbol.asyncIterator](){return this}};for await(const value of iterator)return value"},
  {name: "sync adapter return", source: "const iterator={next(){return {value:7,done:false}},return(){mark();return {done:true}},[Symbol.iterator](){return this}};for await(const value of iterator)return value"},
  {name: "break completion", source: "function* work(){try{yield 7}finally{mark();const tail=1}}let result;for(const value of work()){result=value;break}return result"},
  {name: "labeled continue completion", source: "let result=0;function* work(){try{yield 7}finally{mark();const tail=1}}outer:for(let i=0;i<1;i++){for(const value of work()){result+=value;continue outer}}return result"},
  {name: "throw wins over close throw", source: "const iterator={next(){return {done:false}},return(){mark();throw 8},[Symbol.iterator](){return this}};try{for(const value of iterator)throw 7}catch(error){return error}"},
  {name: "throw wins over primitive result", source: "const iterator={next(){return {done:false}},return(){mark();return 8},[Symbol.iterator](){return this}};try{for(const value of iterator)throw 7}catch(error){return error}"},
  {name: "close throw overrides return", source: "const iterator={next(){return {done:false}},return(){mark();throw 7},[Symbol.iterator](){return this}};try{for(const value of iterator)return 8}catch(error){return error}"},
  {name: "primitive result overrides return", source: "const iterator={next(){return {done:false}},return(){mark();return 8},[Symbol.iterator](){return this}};try{for(const value of iterator)return 8}catch(error){return error instanceof TypeError?7:0}"},
  {name: "nested close helper", source: "function cleanup(){mark();return {done:true}}const iterator={next(){return {value:7,done:false}},return(){return cleanup()},[Symbol.iterator](){return this}};for(const value of iterator)return value"},
  {name: "nested iterator cleanup", source: "function* inner(){try{yield 1}finally{mark();const tail=1}}function* work(){try{yield 7}finally{for(const value of inner())break}}for(const value of work())return value"},
  {name: "prior disposal", source: "let disposed=0;function* work(){try{yield 7}finally{mark();const tail=1}}for(const value of work()){using resource={[Symbol.dispose](){disposed++}};break}return disposed===1?7:0"},
  {name: "aliased generator next as return", source: "function* work(){yield 1;mark();yield 7}const g=work();g.return=g.next;for(const value of g)break;return 7"},
])("resumes iterator cleanup: $name", async ({source}) => {
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation(() => reached(), "re-issue")}});
  await Promise.race([ready, original.then(() => {throw new Error("Completed before cleanup checkpoint");})]);
  let snapshot;
  try {await original.pause();snapshot = JSON.parse(await dump(original));}
  finally {original.resume();expect(await original).toMatchObject({ok: true, returnValue: 7});}
  for (let cycle=0;cycle<2;cycle++)
    expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {throw new Error("Completed cleanup repeated");}, "re-issue")}}))
      .toMatchObject({ok: true, returnValue: 7});
});

it.each([false, true])("retains the already-read return getter (adapter=%s)", async adapter => {
  const source = `let reads=0;const iterator={next(){return {value:7,done:false}},get return(){reads++;return function(){mark();return {done:true}}},[Symbol.iterator](){return this}};let result;for ${adapter ? "await " : ""}(const value of iterator){result=value;break}return [result,reads]`;
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation(() => reached(), "re-issue")}});
  await ready;
  let snapshot;
  try {await original.pause();snapshot = JSON.parse(await dump(original));}
  finally {original.resume();expect(await original).toMatchObject({ok: true, returnValue: [7, 1]});}
  expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {throw new Error("Completed cleanup repeated");}, "re-issue")}}))
    .toMatchObject({ok: true, returnValue: [7, 1]});
});

it.each([false, true])("transitions cleanup from CPU checkpoint to host await (adapter=%s)", async adapter => {
  const source = `const iterator={next(){return {value:7,done:false}},${adapter ? "" : "async "}return(){mark();${adapter ? "return {value:wait(),done:true}" : "await wait();return {done:true}"}},[Symbol.${adapter ? "iterator" : "asyncIterator"}](){return this}};for await(const value of iterator)return value`;
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const original = run(source, {bindings: {
    mark: declareHostOperation(() => reached(), "re-issue"), wait: declareHostOperation(() => 1, "re-issue")
  }});
  await ready;
  let snapshot;
  try {await original.pause();snapshot = JSON.parse(await dump(original));}
  finally {original.resume();expect(await original).toMatchObject({ok: true, returnValue: 7});}
  let finish!: (value: number) => void;
  const restored = run(source, {snapshot, bindings: {
    mark: declareHostOperation(() => {throw new Error("Repeated cleanup prefix");}, "re-issue"),
    wait: declareHostOperation(() => new Promise<number>(resolve => {finish = resolve;}), "re-issue")
  }});
  try {snapshot = JSON.parse(await dump(restored));}
  finally {finish(1);expect(await restored).toMatchObject({ok: true, returnValue: 7});}
  expect(await run(source, {snapshot, bindings: {
    mark: declareHostOperation(() => {throw new Error("Repeated cleanup prefix");}, "re-issue"),
    wait: declareHostOperation(() => 1, "re-issue")
  }})).toMatchObject({ok: true, returnValue: 7});
});

it.each([false, true])("restores every scheduled cleanup checkpoint (adapter=%s)", async adapter => {
  const source = `const events=[];function* work(){try{yield 7}finally{events.push('cleanup');events.push('done')}}for ${adapter ? "await " : ""}(const value of work())break;return events`;
  const snapshots: RunSnapshot[] = [];
  let ticks=0;
  const clock=vi.spyOn(Date,"now").mockImplementation(()=>++ticks);
  try {
    expect(await run(source, {snapshotIntervalMs: 1, snapshotBackend: {
      async read(){return undefined;},
      async write(snapshot){snapshots.push(JSON.parse(serializeSafeJSSnapshot(snapshot)));},
      async delete(){}
    }})).toMatchObject({ok:true,returnValue:["cleanup","done"]});
  } finally {clock.mockRestore();}
  expect(snapshots.some(snapshot=>Object.values(snapshot.heap??{}).some((node:any)=>
    Object.values(node.expressionStates??{}).some((state:any)=>state.kind==="for-of-iterator"&&state.phase==="close"&&state.call)))).toBe(true);
  for(const snapshot of snapshots)
    expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:["cleanup","done"]});
});

it("uses a saved return getter once and reads it again for a subsequent loop", async () => {
  const source = 'let reads=0;const iterator={next(){return {value:7,done:false}},get return(){const stage=++reads;return function(){mark(stage);return {done:true}}},[Symbol.iterator](){return this}};for(let i=0;i<2;i++){for(const value of iterator)break}return reads';
  let snapshot;
  for(const stage of [1,2]) {
    let reached!:()=>void;
    const ready=new Promise<void>(resolve=>{reached=resolve;});
    const active=run(source,{snapshot,bindings:{mark:declareHostOperation((value:number)=>{
      if(value<stage)throw new Error("Repeated cleanup");
      if(value===stage)reached();
    },"re-issue")}});
    await Promise.race([ready,active.then(()=>{throw new Error("Completed before cleanup checkpoint");})]);
    try {await active.pause();snapshot=JSON.parse(await dump(active));}
    finally {active.resume();expect(await active).toMatchObject({ok:true,returnValue:2});}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated cleanup");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:2});
});

it.each([false,true])("preserves cancellation during cleanup (adapter=%s)",async adapter=>{
  const source=`const events=[];const iterator={next(){return {value:7,done:false}},${adapter?"":"async "}return(){try{mark();${adapter?"return {done:true,value:wait()}":"await wait();return {done:true}"}}finally{events.push('finally')}},[Symbol.${adapter?"iterator":"asyncIterator"}](){return this}};try{for await(const value of iterator)return value}catch(error){return [error.message,events]}`;
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const controller=new AbortController();
  const bindings={mark:declareHostOperation(()=>reached(),"re-issue"),wait:declareHostOperation(()=>new Promise(()=>{}),"re-issue")};
  const original=run(source,{bindings,signal:controller.signal});
  const outcome=original.then(({ok,returnValue})=>({ok,returnValue}));
  await ready;
  let snapshot;
  try {await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {controller.abort(new Error("stop"));original.resume();}
  const restoredController=new AbortController();restoredController.abort(new Error("stop"));
  const restored=await run(source,{snapshot,bindings,signal:restoredController.signal});
  expect(await outcome).toEqual({ok:true,returnValue:["stop",["finally"]]});
  expect(restored).toMatchObject({ok:true,returnValue:["stop",["finally"]]});
});

it("requires the pending completion and receiver for a saved close call",async()=>{
  const source='const iterator={next(){return {value:7,done:false}},return(){mark();return {done:true}},[Symbol.iterator](){return this}};for(const value of iterator)return value';
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>reached(),"re-issue")}});
  await ready;
  let snapshot;
  try {await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {original.resume();expect(await original).toMatchObject({ok:true,returnValue:7});}
  const {restore}=await import('./restore.js');
  for(const mutate of [
    (state:any)=>{delete state.closeCompletion;},
    (state:any)=>{state.awaitState={kind:'result'};},
    (state:any)=>{state.call.thisValue=state.call.args;},
    (state:any,changed:any)=>{changed.heap[state.call.args.id].items=[7];}
  ]) {
    const changed=structuredClone(snapshot);
    const owner=Object.values(changed.heap).find((node:any)=>Object.values(node.expressionStates??{}).some((state:any)=>state.phase==='close'&&state.call)) as any;
    const state=Object.values(owner.expressionStates).find((state:any)=>state.phase==='close'&&state.call);
    mutate(state,changed);
    expect(()=>restore(changed,{source})).toThrow();
  }
});

it.each(["return", "done", "value"])("keeps the cleanup %s getter outside the operation frame",async property=>{
  const source=property==='return'
    ? 'const iterator={next(){return {value:7,done:false}},get return(){mark();return ()=>({done:true})},[Symbol.iterator](){return this}};for(const value of iterator)return value'
    : `const iterator={next(){return {value:7,done:false}},return(){return {get ${property}(){mark();return ${property==='done'?'true':'1'}},${property==='done'?'value:1':'done:true'}}},[Symbol.iterator](){return this}};for await(const value of iterator)return value`;
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>reached(),"re-issue")}});
  await ready;
  try {await original.pause();await expect(dump(original)).rejects.toThrow(/Cannot snapshot an active async function/);}
  finally {original.resume();expect(await original).toMatchObject({ok:true,returnValue:7});}
});

it("checkpoints the same return body twice without rereading its getter",async()=>{
  const source='let reads=0;const iterator={next(){return {done:false}},get return(){reads++;return function(){mark(1);mark(2);return {done:true}}},[Symbol.iterator](){return this}};for(const value of iterator)break;return reads';
  let snapshot;
  for(const stage of [1,2]) {
    let reached!:()=>void;
    const ready=new Promise<void>(resolve=>{reached=resolve;});
    const active=run(source,{snapshot,bindings:{mark:declareHostOperation((value:number)=>{
      if(value<stage)throw new Error("Repeated cleanup statement");
      if(value===stage)reached();
    },"re-issue")}});
    await Promise.race([ready,active.then(()=>{throw new Error("Completed before checkpoint");})]);
    try {await active.pause();snapshot=JSON.parse(await dump(active));}
    finally {active.resume();expect(await active).toMatchObject({ok:true,returnValue:1});}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated cleanup statement");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:1});
});
