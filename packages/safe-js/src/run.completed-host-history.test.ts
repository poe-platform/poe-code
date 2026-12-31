import {expect,it,vi} from "vitest";
import {Budget,createRealm,declareHostOperation,dump,run} from "./index.js";

it.each(["plain","extension","module","realm"] as const)("checkpoints discarded host results without recovering their unreachable functions (%s)",async mode=>{
  const ready=Promise.withResolvers<void>();
  const gate=Promise.withResolvers<void>();
  const load=vi.fn(async()=>({unused:()=>7}));
  const bindings={load:declareHostOperation(load,"re-issue"),wait:declareHostOperation(()=>{ready.resolve();return gate.promise;},"re-issue")};
  const source='await load();await wait();'+(mode==="module" ? 'export const answer=42;' : mode==="realm" ? 'globalThis.answer=42;' : 'return 42;');
  const options=mode==="extension" ? {extensions:[]} : mode==="module" ? {sourceType:"module" as const} : {};
  const realm=mode==="realm" ? createRealm({bindings}) : undefined;
  const execution=realm===undefined ? run(source,{...options,bindings}) : realm.evaluate(source);
  const control=realm??execution as ReturnType<typeof run>;
  let snapshot;
  try {
    await ready.promise;
    await control.pause();
    snapshot=JSON.parse(await dump(control));
  } finally {
    gate.resolve();control.resume();await execution;await realm?.close();
  }
  expect(load).toHaveBeenCalledOnce();
  for(let cycle=0;cycle<2;cycle++) {
    const restoredLoad=vi.fn(()=>{throw new Error("Repeated completed host call");});
    const restoredBindings={load:declareHostOperation(restoredLoad,"re-issue"),wait:declareHostOperation(async()=>{},"re-issue")};
    if(mode==="realm") {
      const restored=createRealm({snapshot,bindings:restoredBindings});
      try {expect(await restored.evaluate('return answer;')).toMatchObject({ok:true,returnValue:42});}
      finally {await restored.close();}
    } else expect(await run(source,{...options,snapshot,bindings:restoredBindings}))
      .toMatchObject({ok:true,returnValue:mode==="module" ? {answer:42} : 42});
    expect(restoredLoad).not.toHaveBeenCalled();
  }
});

it.each([false,true])("retains nested host Promise recovery after discarding a function sibling (extension=%s)",async extension=>{
  const pending=Promise.withResolvers<number>();
  const ready=Promise.withResolvers<void>();
  const source='const {pending}=await load();mark();return await pending;';
  const options=extension ? {extensions:[]} : {};
  const execution=run(source,{...options,bindings:{load:async()=>({unused:()=>7,pending:pending.promise}),mark:()=>ready.resolve()}});
  await ready.promise;
  let snapshot;
  try {await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally {pending.resolve(1);execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:1});}
  const provider=vi.fn(request=>({...request,outcome:{status:"fulfilled" as const,value:42}}));
  expect(await run(source,{...options,snapshot,bindings:{load:()=>{throw new Error("Repeated load");},mark:()=>{throw new Error("Repeated mark");}},hostCallResumeProvider:provider}))
    .toMatchObject({ok:true,returnValue:42});
  expect(provider).toHaveBeenCalledOnce();
});

it("still requires recovery for a host function retained by guest code",async()=>{
  const ready=Promise.withResolvers<void>();
  const gate=Promise.withResolvers<void>();
  const execution=run('const {fn}=await load();await wait();return fn();',{
    bindings:{load:async()=>({fn:()=>7}),wait:()=>{ready.resolve();return gate.promise;}}
  });
  try {await ready.promise;await execution.pause();await expect(dump(execution)).rejects.toThrow();}
  finally {gate.resolve();execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:7});}
});

it.each((["re-issue", "read-side-effect"] as const).flatMap(policy =>
  ["missing-frame", "settled", "consumed"].map(mutation => ({policy, mutation}))))(
  "rejects incomplete continuation history: $policy $mutation", async ({policy, mutation}) => {
  const ready = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<number>();
  const source = "try{return await wait()}catch{return 'caught'}";
  const execution = run(source, {bindings:{wait:declareHostOperation(() => {ready.resolve();return gate.promise;},policy)}});
  let snapshot;
  try {await ready.promise;await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally {gate.resolve(7);execution.resume();await execution;}
  expect(snapshot.replay.version).toBe(3);
  if (mutation === "missing-frame") delete snapshot.execution;
  else {
    const record = snapshot.replay.calls.find((call: {operation:string}) => call.operation === "wait");
    record.lifecycle = mutation;
    delete record.outcome;
    const raw = snapshot.hostCalls.find((call: {id:string}) => call.id === record.id);
    raw.lifecycle = mutation;
    delete raw.outcome;
  }
  const wait=vi.fn(async()=>11);
  await expect(run(source,{snapshot,bindings:{wait:declareHostOperation(wait,policy)}})).rejects.toThrow(/continuation|outcome/i);
  expect(wait).not.toHaveBeenCalled();
});

it.each((["re-issue", "read-side-effect"] as const).flatMap(policy =>
  ["settled", "consumed"].flatMap(lifecycle =>
    ["fulfilled", "rejected", "undefined"].map(outcome => ({policy, lifecycle, outcome})))))(
  "uses the recorded continuation outcome without reissuing: $policy $lifecycle $outcome", async ({policy, lifecycle, outcome}) => {
    const ready = Promise.withResolvers<void>(), gate = Promise.withResolvers<number>();
    const source = "try{return await wait()}catch(e){return ['caught',e]}";
    const execution = run(source, {bindings: {wait: declareHostOperation(() => {ready.resolve();return gate.promise;}, policy)}});
    let snapshot;
    try {await ready.promise;await execution.pause();snapshot = JSON.parse(await dump(execution));}
    finally {gate.resolve(7);execution.resume();await execution;}
    const record = snapshot.replay.calls.find((call: {operation: string}) => call.operation === "wait");
    record.lifecycle = lifecycle;
    record.outcome = {status: outcome === "rejected" ? "rejected" : "fulfilled",
      data: {root: outcome === "undefined" ? {tag: "undefined"} : outcome === "rejected" ? "saved" : 11, nodes: []}};
    snapshot.hostCalls.find((call: {id: string}) => call.id === record.id).lifecycle = lifecycle;
    const wait = vi.fn(async () => 99);
    for (let cycle = 0; cycle < 2; cycle++)
      expect(await run(source, {snapshot: JSON.parse(JSON.stringify(snapshot)), bindings: {wait: declareHostOperation(wait, policy)}}))
        .toMatchObject({ok: true, returnValue: outcome === "undefined" ? undefined : outcome === "rejected" ? ["caught", "saved"] : 11});
    expect(wait).not.toHaveBeenCalled();
  }
);

it.each([false,true].flatMap(extension=>[false,true].map(asynchronous=>({extension,asynchronous}))))(
  "releases discarded host outcomes during uninterrupted execution (extension=$extension, async=$asynchronous)",async({extension,asynchronous})=>{
    const load=vi.fn(asynchronous ? async()=>"x".repeat(20000) : ()=>"x".repeat(20000));
    expect(await run('for(let index=0;index<12;index++){await load();}return 42;',{
      ...(extension ? {extensions:[]} : {}),bindings:{load},budget:new Budget({dataSize:120000})
    })).toMatchObject({ok:true,returnValue:42});
    expect(load).toHaveBeenCalledTimes(12);
  }
);

it.each(["missing", "unknown-node", "unknown-call", "duplicate"])("rejects invalid imported Promise declarations: %s", async mutation => {
  const ready = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<number>();
  const source = "const {value}=await load();mark();try{return await value}catch{return 'caught'}";
  const execution = run(source, {bindings:{load:async()=>({value:pending.promise}),mark:()=>ready.resolve()}});
  let snapshot;
  try {await ready.promise;await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally {pending.resolve(7);execution.resume();await execution;}
  const record = snapshot.replay.calls.find((call: {importedPromises?:number[]}) => call.importedPromises !== undefined);
  const imported = (Object.values(snapshot.heap) as Array<{imported?:{callId:string;node:number}}>)
    .find(value => value.imported !== undefined)!.imported!;
  if (mutation === "missing") delete record.importedPromises;
  else if (mutation === "unknown-node") imported.node++;
  else if (mutation === "unknown-call") imported.callId += "-missing";
  else record.importedPromises.push(record.importedPromises[0]);
  const provider = vi.fn(request=>({...request,outcome:{status:"fulfilled" as const,value:42}}));
  await expect(run(source,{snapshot,bindings:{load:()=>{},mark:()=>{}},hostCallResumeProvider:provider}))
    .rejects.toThrow(/imported Promise declaration/i);
  expect(provider).not.toHaveBeenCalled();
});

it("keeps imported Promise identity while reconnecting a completed host operation", async () => {
  const ready = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<number>();
  const source = "const {value}=await load();mark();return await value";
  const onReplay = vi.fn();
  const execution = run(source, {bindings:{
    load:declareHostOperation(async()=>({value:pending.promise}),"re-issue",{onReplay}),mark:()=>ready.resolve()
  }});
  let snapshot;
  try {await ready.promise;await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally {pending.resolve(7);execution.resume();await execution;}
  const firstIdentity = (Object.values(snapshot.heap) as Array<{imported?:unknown}>).find(value=>value.imported)?.imported;
  for (let cycle=0;cycle<2;cycle++) {
    const requested = Promise.withResolvers<void>();
    const settlement = Promise.withResolvers<number>();
    const provider = vi.fn(async request=>{requested.resolve();return {...request,outcome:{status:"fulfilled" as const,value:await settlement.promise}}});
    const load = vi.fn(async()=>({value:Promise.resolve(0)}));
    const resumed = run(source,{snapshot,bindings:{load:declareHostOperation(load,"re-issue",{onReplay}),mark:()=>{}},hostCallResumeProvider:provider});
    try {
      await Promise.race([requested.promise,resumed.then(()=>{throw new Error("Missing reconciliation");})]);
      await resumed.pause();snapshot=JSON.parse(await dump(resumed));
      expect((Object.values(snapshot.heap) as Array<{imported?:unknown}>).find(value=>value.imported)?.imported).toEqual(firstIdentity);
    } finally {settlement.resolve(42);resumed.resume();expect(await resumed).toMatchObject({ok:true,returnValue:42});}
    expect(load).not.toHaveBeenCalled();
    expect(provider).toHaveBeenCalledOnce();
    const completed = JSON.parse(await dump(resumed));
    const unexpected = vi.fn();
    expect(await run(source,{snapshot:completed,bindings:{load:declareHostOperation(load,"re-issue",{onReplay}),mark:()=>{}},hostCallResumeProvider:unexpected}))
      .toMatchObject({ok:true,returnValue:42});
    expect(unexpected).not.toHaveBeenCalled();
  }
  expect(onReplay).toHaveBeenCalledTimes(4);
});
