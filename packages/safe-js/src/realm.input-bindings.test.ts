import {expect,it,vi} from "vitest";
import {createRealm,run,dump,declareHostOperation,Budget} from "./index.js";

it.each([false,true])("preserves supplied object bindings and saved aliases (classicScripts=%s)",async classicScripts=>{
  const box={nested:{count:1}};
  let realm=createRealm({classicScripts,bindings:{box,alias:box}});
  try{
    await realm.evaluate("box.nested.count=7;");
    for(let cycle=0;cycle<3;cycle++){
      const snapshot=JSON.parse(await dump(realm));await realm.close();
      realm=createRealm({snapshot,bindings:cycle===1?undefined:{box,alias:box}});
      const expression="[box===alias,box.nested.count]";
      expect(await realm.evaluate(classicScripts?expression:`return ${expression}`))
        .toMatchObject({ok:true,returnValue:[true,7]});
    }
  }finally{await realm.close();}
});

it("preserves original input state when extension-run bindings are supplied again",async()=>{
  const box={count:1};
  const source="box.count++;return box.count;";
  const original=run(source,{extensions:[],bindings:{box}});
  expect(await original).toMatchObject({ok:true,returnValue:2});
  expect(await run(source,{extensions:[],snapshot:JSON.parse(await dump(original)),bindings:{box:{count:99}}}))
    .toMatchObject({ok:true,returnValue:2});
});

it("keeps object bindings introduced during restoration on later restores",async()=>{
  let realm=createRealm();
  const extra={count:2};
  try{
    for(let cycle=0;cycle<3;cycle++){
      const snapshot=JSON.parse(await dump(realm));await realm.close();
      realm=createRealm({snapshot,bindings:{extra}});
      expect(await realm.evaluate("return extra.count++;"))
        .toMatchObject({ok:true,returnValue:2+cycle});
    }
  }finally{await realm.close();}
});

it("restores caller bindings with an empty property name",async()=>{
  const bindings={"":{count:1}};
  const original=createRealm({classicScripts:true,bindings});
  let snapshot;
  try{snapshot=JSON.parse(await dump(original));}
  finally{await original.close();}
  const restored=createRealm({snapshot,bindings});
  try{expect(await restored.evaluate("7")).toMatchObject({ok:true,returnValue:7});
    expect(JSON.parse(await dump(restored)).inputBindingNames).toContain("");}
  finally{await restored.close();}
});

it("reconnects nested Promise and function bindings without repeating guest work",async()=>{
  const input=new Promise(()=>{}),log=vi.fn();
  const read=declareHostOperation((value:number)=>value+1,"re-issue");
  const box={nested:{input,read}};
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve;});
  const boundary=declareHostOperation(()=>{entered();},"re-issue");
  const options={bindings:{box,boundary},modules:{inputs:{other:input}},sink:{log,error:vi.fn()}};
  const realm=createRealm(options);
  const execution=realm.evaluate('let answer;console.log("prefix");boundary();const value=await box.nested.input;const {other}=await import("inputs");answer=[box.nested.input===other,box.nested.read(value)];').catch(error=>error);
  let snapshot;
  try{await ready;await realm.pause();snapshot=JSON.parse(await dump(realm));}
  finally{await realm.close();await execution;}
  const provider=vi.fn(request=>({callId:request.callId,sourceHash:request.sourceHash,moduleId:request.moduleId,
    operation:request.operation,argumentDigest:request.argumentDigest,outcome:{status:"fulfilled" as const,value:7}}));
  const restored=createRealm({...options,snapshot,hostCallResumeProvider:provider});
  try{
    expect(await restored.evaluate("return answer;")).toMatchObject({ok:true,returnValue:[true,8]});
    expect(log).toHaveBeenCalledExactlyOnceWith("prefix");
    expect(provider).toHaveBeenCalledOnce();
  }finally{await restored.close();}
});

 it("keeps legacy binding conflict checks when no input provenance was saved",async()=>{
  const original=createRealm({bindings:{box:{count:1},number:2}});
  let snapshot;
  try{snapshot=JSON.parse(await dump(original));}finally{await original.close();}
  delete snapshot.inputBindingNames;
  const restored=createRealm({snapshot,bindings:{box:{count:1}}});
  try{await expect(restored.evaluate("return box.count;")).rejects.toThrow("Conflicting restored binding 'box'");}
  finally{await restored.close();}
});

it.each(["pending", "rejected", "thenable"])("does not import discarded %s inputs on restore", async kind => {
  const original = createRealm({bindings: {box: {count: 1}}});
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));} finally {await original.close();}
  const then = vi.fn((resolve: (value: number) => void) => resolve(9));
  const p = kind === "thenable" ? {then} : kind === "pending" ? new Promise(() => {}) : Promise.reject(new Error("unused"));
  if (p instanceof Promise) void p.catch(() => {});
  const restored = createRealm({snapshot, bindings: {box: {count: 99, p}}});
  try {
    expect(await restored.evaluate('return [box.count, Object.hasOwn(box,"p")];'))
      .toMatchObject({ok: true, returnValue: [1, false]});
    snapshot = JSON.parse(await dump(restored));
    expect(snapshot.replay.calls).toHaveLength(0);
    expect(then).not.toHaveBeenCalled();
  } finally {await restored.close();}
  const again = createRealm({snapshot});
  try {expect(await again.evaluate("return box.count;")).toMatchObject({ok: true, returnValue: 1});}
  finally {await again.close();}
});

it.each([
  ["object to function", {count: 1}, () => 42],
  ["promise to object", Promise.resolve(1), {count: 1}],
  ["primitive conflict", 1, 2],
  ["object to null", {count: 1}, null]
])("retains binding conflicts for %s", async (_label, input, replacement) => {
  const original = createRealm({bindings: {box: input}});
  let snapshot;
  try {
    await original.evaluate("await 0;");
    snapshot = JSON.parse(await dump(original));
  } finally {await original.close();}
  const budget = new Budget();
  const restored = createRealm({snapshot, bindings: {box: replacement}, budget});
  try {await expect(restored.evaluate("return box;")).rejects.toThrow("Conflicting restored binding 'box'");}
  finally {await restored.close();}
  expect(budget.currentDataSize).toBe(0);
});

it("retains input provenance accounting only while the realm is open", async () => {
  const budget = new Budget();
  const realm = createRealm({budget, bindings: {box: {count: 1}}});
  let snapshot;
  try {
    snapshot = JSON.parse(await dump(realm));
    expect(budget.currentDataSize).toBeGreaterThan(0);
  } finally {await realm.close();}
  expect(budget.currentDataSize).toBe(0);
  const restored = createRealm({budget, snapshot, bindings: {box: {count: 2}}});
  try {
    expect(await restored.evaluate("return box.count;")).toMatchObject({ok: true, returnValue: 1});
    expect(budget.currentDataSize).toBeGreaterThan(0);
  } finally {await restored.close();}
  expect(budget.currentDataSize).toBe(0);
});

it.each(["var saved={};", "globalThis.saved={};"])("keeps guest-created binding conflicts with input provenance: %s", async source => {
  const original = createRealm({classicScripts: true, bindings: {box: {}}});
  let snapshot;
  try {await original.evaluate(source); snapshot = JSON.parse(await dump(original));}
  finally {await original.close();}
  const restored = createRealm({snapshot, bindings: {box: {}, saved: {}}});
  try {await expect(restored.evaluate("saved")).rejects.toThrow("Conflicting restored binding 'saved'");}
  finally {await restored.close();}
});

it("restores input objects within the snapshot data budget", async () => {
  const big = {payload: "x".repeat(400)};
  const original = createRealm({bindings: {big}});
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));} finally {await original.close();}
  const budget = new Budget({dataSize: 900});
  const restored = createRealm({snapshot, bindings: {big}, budget});
  try {
    const saved = JSON.parse(await dump(restored));
    expect(saved.inputBindingNames).toEqual(["big"]);
    expect(budget.currentDataSize).toBeGreaterThan(400);
    expect(budget.peakDataSize).toBeLessThanOrEqual(900);
  } finally {await restored.close();}
  expect(budget.currentDataSize).toBe(0);
});

it.each([false, true])("rejects replacing a saved undefined binding with a new Promise (guest=%s)", async guest => {
  const original = createRealm(guest ? {classicScripts: true} : {bindings: {value: undefined}});
  let snapshot;
  try {
    if (guest) await original.evaluate("var value;");
    snapshot = JSON.parse(await dump(original));
  } finally {await original.close();}
  const restored = createRealm({snapshot, bindings: {value: Promise.resolve(1)}});
  try {await expect(restored.evaluate("value")).rejects.toThrow("Conflicting restored binding 'value'");}
  finally {await restored.close();}
});
