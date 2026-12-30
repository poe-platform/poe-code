import {expect, it, vi} from "vitest";
import {Budget} from "./interp/budget.js";
import {declareHostOperation} from "./interp/host-bridge.js";
import {run, type RunSnapshot} from "./run.js";
import {dump, serializeSafeJSSnapshot} from "./dump.js";

it("resumes a scheduled synchronous checkpoint without repeating its completed prefix", async () => {
  const source = "let total=0;for(let i=0;i<200;i++)total+=i;mark();return total+7";
  const snapshots: RunSnapshot[] = [];
  const now = vi.spyOn(Date, "now").mockReturnValue(0);
  try {
    await expect(run(source, {
      bindings: {mark: declareHostOperation(() => {now.mockReturnValue(100);}, "re-issue")},
      snapshotIntervalMs: 100,
      snapshotBackend: {
        async read() {return undefined;},
        async write(snapshot) {snapshots.push(JSON.parse(serializeSafeJSSnapshot(snapshot)));},
        async remove() {}
      }
    })).resolves.toMatchObject({ok: true, returnValue: 19907});
  } finally {now.mockRestore();}
  expect(snapshots).toHaveLength(1);
  expect(snapshots[0].execution).toMatchObject({kind: "ref", id: expect.any(Number)});
  const repeated = vi.fn(() => {throw new Error("Completed prefix ran again");});
  await expect(run(source, {snapshot: snapshots[0], budget: new Budget({maxSteps: 50}),
    bindings: {mark: declareHostOperation(repeated, "re-issue")}
  })).resolves.toMatchObject({ok: true, returnValue: 19907});
  expect(repeated).not.toHaveBeenCalled();
});


it.each([
  {name: "synchronous constructor", source: "class C{constructor(){let n=0;for(let i=0;i<3;i++)n++;this.n=n}}const c=new C();return c.n", expected: 3},
  {name: "lexical loop cells", source: "const f=[];for(let i=0;i<4;i++)f.push(()=>i);return f.map(read=>read())", expected: [0,1,2,3]},
  {name: "for-of", source: "let sum=0;for(const n of [1,2,3])sum+=n;return sum", expected: 6},
  {name: "for-in", source: "let keys='';for(const k in {a:1,b:2,c:3})keys+=k;return keys", expected: "abc"},
  {name: "while", source: "let i=0;let sum=0;while(i++<4){sum+=i}return [i,sum]", expected: [5,10]},
  {name: "do-while", source: "let i=0;let sum=0;do{sum+=++i}while(i<4);return [i,sum]", expected: [4,10]},
  {name: "switch fallthrough", source: "let i=0;let sum=0;switch(++i){case 1:sum+=4;case 2:sum+=8;break;}return [i,sum]", expected: [1,12]},
  {name: "catch scope", source: "let n=0;try{throw 4}catch(e){n=e;n++}return n", expected: 5},
  {name: "labeled continue", source: "let n=0;outer:for(let i=0;i<3;i++){for(let j=0;j<2;j++){n++;continue outer}}return n", expected: 3},
  {name: "finally completion", source: "let n=0;try{n=4;return n;}finally{n=8}", expected: 4, last: true},
  {name: "resource block entry", source: "let n=0;{await using r={[Symbol.asyncDispose](){n++}};n+=2;}return n", expected: 3},
  {name: "ignored reaction ordering", source: "const log=[];Promise.resolve().then(()=>log.push('first'));Promise.reject(2).catch(x=>log.push(x));Promise.resolve().then(()=>log.push('third'));log.push('sync');await Promise.resolve();return log", expected: ["sync","first",2,"third"]},
  {name: "checkpoint after await", source: "const log=[];await 0;log.push('resumed');Promise.resolve().then(()=>log.push('micro'));log.push('sync');await 0;return log", expected: ["resumed","sync","micro"], last: true},
  {name: "captured then method", source: "const log=[];const t={then(r){log.push('original');r()}};Promise.resolve(t);t.then=()=>log.push('changed');log.push('sync');await 0;return log", expected: ["sync","original"]},
  {name: "mixed queued jobs", source: "const log=[];Promise.resolve().then(()=>log.push('reaction'));Promise.resolve({then(resolve){log.push('then');resolve(1)}});Promise.resolve().then(()=>log.push('last'));log.push('sync');await Promise.resolve();return log", expected: ["sync","reaction","then","last"]},
  {name: "queued thenable invocation", source: "const log=[];Promise.resolve({then(resolve){log.push('then');resolve(1)}});log.push('sync');await Promise.resolve();return log", expected: ["sync","then"]},
  {name: "custom Promise species job", source: "const log=[];class P extends Promise{};P.resolve(1).then(x=>log.push(x));log.push('sync');await Promise.resolve();return log", expected: ["sync",1]},
  {name: "synchronous job ownership", source: "const log=[];Promise.resolve().then(()=>log.push('micro'));for(let i=0;i<3;i++)log.push(i);await Promise.resolve();log.push('after');return log", expected: [0,1,2,"micro","after"]}
])("retains $name through a synchronous checkpoint", async ({source, expected, last}) => {
  const snapshots: RunSnapshot[] = [];
  let time = 0;
  const now = vi.spyOn(Date, "now").mockImplementation(() => ++time);
  try {
    await expect(run(source, {snapshotIntervalMs: 1, snapshotBackend: {
      async read() {return undefined;},
      async write(snapshot) {snapshots.push(JSON.parse(serializeSafeJSSnapshot(snapshot)));},
      async remove() {}
    }})).resolves.toMatchObject({ok: true, returnValue: expected});
  } finally {now.mockRestore();}
  const checkpoints = snapshots.filter(snapshot => Object.values(snapshot.heap ?? {}).some(value =>
    (value as {checkpoint?: boolean}).checkpoint === true));
  expect(checkpoints.length).toBeGreaterThan(1);
  const checkpoint = checkpoints[last ? checkpoints.length-1 : Math.floor(checkpoints.length/2)];
  const bytes = JSON.stringify(checkpoint);
  for (let cycle=0;cycle<2;cycle++) {
    await expect(run(source, {snapshot: checkpoint})).resolves.toMatchObject({ok: true, returnValue: expected});
    expect(JSON.stringify(checkpoint)).toBe(bytes);
  }
});


it("creates another synchronous checkpoint after restoring a statement boundary", async () => {
  const source = "let n=0;n++;n++;n++;n++;return n";
  let time=0;
  const now=vi.spyOn(Date,"now").mockImplementation(()=>++time);
  const capture = async (snapshot?: RunSnapshot) => {
    const snapshots: RunSnapshot[]=[];
    await expect(run(source,{snapshot,snapshotIntervalMs:1,snapshotBackend:{
      async read(){return undefined;},
      async write(saved){snapshots.push(JSON.parse(serializeSafeJSSnapshot(saved)));},
      async remove(){}
    }})).resolves.toMatchObject({ok:true,returnValue:4});
    return snapshots;
  };
  try {
    const first=await capture();
    expect(first.length).toBeGreaterThan(2);
    const second=await capture(first[1]);
    expect(second.length).toBeGreaterThan(0);
    const historyLength = (snapshot: RunSnapshot) => (Object.values(snapshot.heap ?? {}).find(value =>
      (value as {executionRoot?: unknown}).executionRoot !== undefined) as {sent: unknown[]}).sent.length;
    expect(historyLength(second[0])).toBe(historyLength(first[1]));
    await expect(run(source,{snapshot:second[0]})).resolves.toMatchObject({ok:true,returnValue:4});
  } finally {now.mockRestore();}
});


it.each([
  {kind:"root", source:"let n=0;n++;try{await new Promise(()=>{});}catch(e){return e.message;}"},
  {kind:"async function", source:"async function f(){let n=0;n++;try{await new Promise(()=>{});}catch(e){return e.message;}}return await f();"}
])("keeps cancellation attached after restoring a $kind synchronous checkpoint", async ({source}) => {
  const snapshots: RunSnapshot[]=[];
  let time=0;
  const now=vi.spyOn(Date,"now").mockImplementation(()=>++time);
  const originalSignal=new AbortController();
  try {
    const original=run(source,{signal:originalSignal.signal,snapshotIntervalMs:1,snapshotBackend:{
      async read(){return undefined;},
      async write(saved){snapshots.push(JSON.parse(serializeSafeJSSnapshot(saved)));},
      async remove(){}
    }});
    await dump(original);
    originalSignal.abort(new Error("stop"));
    await expect(original).resolves.toMatchObject({ok:true,returnValue:"stop"});
  } finally {now.mockRestore();}
  expect(snapshots.length).toBeGreaterThan(2);
  const controller=new AbortController();
  const resumed=run(source,{snapshot:snapshots[1],signal:controller.signal});
  await dump(resumed);
  controller.abort(new Error("stop"));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await expect(Promise.race([resumed,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error("Cancellation was lost")),1000);})]))
      .resolves.toMatchObject({ok:true,returnValue:"stop"});
  } finally {clearTimeout(timer);}
});


it("pauses at a saved root frame before its first await without replaying the prefix", async () => {
  const source="let total=0;for(let i=0;i<200;i++)total+=i;mark();return total+7";
  let entered!: () => void;
  const ready=new Promise<void>(resolve=>{entered=resolve;});
  const execution=run(source,{bindings:{mark:declareHostOperation(entered,"re-issue")}});
  await ready;
  await execution.pause();
  let snapshot: RunSnapshot;
  try {snapshot=JSON.parse(await dump(execution));}
  finally {execution.resume();}
  await expect(execution).resolves.toMatchObject({ok:true,returnValue:19907});
  expect(snapshot.execution).toMatchObject({kind:"ref",id:expect.any(Number)});
  const repeated=vi.fn(()=>{throw new Error("Completed prefix ran again");});
  await expect(run(source,{snapshot,budget:new Budget({maxSteps:50}),
    bindings:{mark:declareHostOperation(repeated,"re-issue")}})).resolves.toMatchObject({ok:true,returnValue:19907});
  expect(repeated).not.toHaveBeenCalled();
});

it.each([false, true])("reports the next await after restoring a synchronous checkpoint (previous await: %s)", async previousAwait => {
  const source = `${previousAwait ? "await 0;" : ""}let x=0;x=1;try{await wait()}catch{return "stopped"}`;
  const snapshots: RunSnapshot[] = [];
  let entered!: () => void;
  let ready = new Promise<void>(resolve => {entered = resolve;});
  const bindings = {wait:declareHostOperation(() => {entered();return new Promise(() => {});}, "re-issue")};
  const controller = new AbortController();
  let time = 0;
  const now = vi.spyOn(Date,"now").mockImplementation(() => ++time);
  let parked: RunSnapshot;
  try {
    const original = run(source, {bindings, signal:controller.signal, snapshotIntervalMs:1, snapshotBackend:{
      async read(){return undefined;},
      async write(saved){snapshots.push(JSON.parse(serializeSafeJSSnapshot(saved)));},
      async remove(){}
    }});
    await ready;
    parked = JSON.parse(await dump(original));
    controller.abort();
    expect(await original).toMatchObject({ok:true,returnValue:"stopped"});
  } finally {now.mockRestore();}
  const checkpoint = snapshots.find(saved => Object.values(saved.heap ?? {}).some(value => {
    const driver = value as {kind:string;generation:number};
    return driver.kind === "async-function-driver" && (previousAwait ? driver.generation > 0 : driver.generation === 0);
  }) && Object.values(saved.heap ?? {}).some(value => (value as {checkpoint?:boolean}).checkpoint));
  expect(checkpoint).toBeDefined();
  ready = new Promise<void>(resolve => {entered = resolve;});
  const resumedController = new AbortController();
  const resumed = run(source, {snapshot:checkpoint, bindings, signal:resumedController.signal});
  await ready;
  const restoredParked = JSON.parse(await dump(resumed));
  resumedController.abort();
  expect(await resumed).toMatchObject({ok:true,returnValue:"stopped"});
  expect(parked!.pendingAwaits?.[0]?.nodeId).toBeGreaterThan(0);
  expect(restoredParked.pendingAwaits).toEqual(parked!.pendingAwaits);
});
