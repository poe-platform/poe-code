import {expect, it, vi} from "vitest";
import {createRealm, run, dump, defineExtension, declareHostOperation} from "./index.js";
import type {HostCallResumeRequest} from "./interp/host-call.js";

it.each(["bindings", "globals", "modules"] as const)("recovers pending realm Promise inputs from %s", async kind => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const input = new Promise<number>(() => {});
  const boundary = declareHostOperation(() => {entered();}, "re-issue");
  const extension = defineExtension({manifest: {version: 1, name: "inputs", ...(kind === "globals" ? {globals: ["input"]} : {modules: {inputs: ["input"]}})},
    setup: () => kind === "globals" ? {globals: {input}} : {modules: {inputs: {input}}}});
  const log = vi.fn();
  const original = createRealm({bindings: {boundary, ...(kind === "bindings" ? {input} : {})},
    ...(kind === "bindings" ? {} : {extensions: [extension]}), sink: {log, error: vi.fn()}});
  const execution = original.evaluate(`${kind === "modules" ? 'import {input} from "inputs";' : ''}
    let answer; console.log("before"); boundary(); answer=await input;`).catch(error => error);
  let snapshot;
  try {await ready; await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {await original.close(); await execution;}
  const provider = vi.fn((request: HostCallResumeRequest) => ({
    callId: request.callId, sourceHash: request.sourceHash, moduleId: request.moduleId,
    operation: request.operation, argumentDigest: request.argumentDigest,
    outcome: {status: "fulfilled" as const, value: 7}
  }));
  const restored = createRealm({snapshot, bindings: {boundary, ...(kind === "bindings" ? {input} : {})},
    ...(kind === "bindings" ? {} : {extensions: [extension]}), hostCallResumeProvider: provider, sink: {log, error: vi.fn()}});
  try {
    expect(await restored.evaluate("return answer;")).toMatchObject({ok: true, returnValue: 7});
    expect(provider).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledExactlyOnceWith("before");
  } finally {await restored.close();}
});

it("recovers a pending Promise binding in an extension run", async () => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const boundary = declareHostOperation(() => {entered();}, "re-issue");
  const controller = new AbortController();
  const source = "boundary(); return await input;";
  const original = run(source, {extensions: [], signal: controller.signal, bindings: {boundary, input: new Promise(() => {})}});
  void original.catch(() => {entered();});
  let snapshot;
  try {await ready; snapshot = JSON.parse(await dump(original));}
  finally {controller.abort(); await original.catch(() => undefined);}
  expect(await run(source, {extensions: [], snapshot, bindings: {boundary}, hostCallResumeProvider: request => ({
    callId: request.callId, sourceHash: request.sourceHash, moduleId: request.moduleId,
    operation: request.operation, argumentDigest: request.argumentDigest,
    outcome: {status: "fulfilled", value: 11}
  })})).toMatchObject({ok: true, returnValue: 11});
});

it.each([false, true].flatMap(reordered => [false, true].map(thenable => ({reordered, thenable}))))(
  "preserves Promise aliases and guest metadata when bindings are supplied again ($reordered/$thenable)", async ({reordered, thenable}) => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const boundary = declareHostOperation(() => {entered();}, "re-issue");
  const then = vi.fn(() => {});
  const input = thenable ? {then, tag: "original"} : Object.assign(new Promise<number>(() => {}), {tag: "original"});
  const original = createRealm({bindings: {boundary, input, alias: input}});
  const execution = original.evaluate('input.tag="guest";let answer;boundary();answer=await input;').catch(error=>error);
  let snapshot;
  try {await ready; await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {await original.close(); await execution;}
  const restored = createRealm({snapshot, bindings: reordered ? {boundary, alias: input, input} : {boundary, input, alias: input},
    hostCallResumeProvider: request => ({callId: request.callId, sourceHash: request.sourceHash, moduleId: request.moduleId,
      operation: request.operation, argumentDigest: request.argumentDigest, outcome: {status: "fulfilled", value: 8}})});
  try {expect(await restored.evaluate("return [answer,input===alias,input.tag];"))
    .toMatchObject({ok: true, returnValue: [8,true,"guest"]});
    expect(then).toHaveBeenCalledTimes(thenable ? 1 : 0);
  }
  finally {await restored.close();}
});

it.each([false, true])("retains input identity through pending and settled restores (rejected=%s)", async rejected => {
  const input = new Promise<number>(() => {});
  let entered!: () => void;
  let ready = new Promise<void>(resolve => {entered = resolve;});
  const boundary = declareHostOperation(() => {entered();}, "re-issue");
  const log = vi.fn();
  let realm = createRealm({bindings: {input, boundary}, sink: {log, error: vi.fn()}});
  let execution = realm.evaluate('let answer;console.log("prefix");boundary();try{answer=await input}catch(e){answer=e.message}').catch(error=>error);
  try {
    await ready;
    for (let cycle = 0; cycle < 3; cycle++) {
      await realm.pause();
      const snapshot = JSON.parse(await dump(realm));
      expect(snapshot.replay.calls.filter((call: {moduleId: string}) => call.moduleId === "<inputs>")).toHaveLength(1);
      await realm.close(); await execution;
      ready = new Promise<void>(resolve => {entered = resolve;});
      const provider = vi.fn((request: HostCallResumeRequest) => {
        if (cycle === 0) {entered(); return new Promise<never>(() => {});}
        return {callId: request.callId, sourceHash: request.sourceHash, moduleId: request.moduleId,
          operation: request.operation, argumentDigest: request.argumentDigest,
          outcome: rejected ? {status: "rejected" as const, reason: {message: "failed"}} : {status: "fulfilled" as const, value: 12}};
      });
      realm = createRealm({snapshot, bindings: {input, boundary}, hostCallResumeProvider: provider, sink: {log, error: vi.fn()}});
      execution = realm.evaluate("return answer;").catch(error => {entered(); return error;});
      if (cycle === 0) await ready;
      else expect(await execution).toMatchObject({ok: true, returnValue: rejected ? "failed" : 12});
      expect(provider).toHaveBeenCalledTimes(cycle === 2 ? 0 : 1);
    }
    expect(log).toHaveBeenCalledExactlyOnceWith("prefix");
  } finally {await realm.close(); await execution.catch(()=>undefined);}
});
