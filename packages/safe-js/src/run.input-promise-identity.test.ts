import {expect, it, vi} from "vitest";
import {run, dump, declareHostOperation, Budget} from "./index.js";

it.each([false, true].flatMap(extensions => [false, true].map(rejected => ({extensions, rejected}))))(
  "shares a native Promise between entry arguments and bindings ($extensions/$rejected)", async ({extensions, rejected}) => {
    const value = {value: 7};
    const input = rejected ? Promise.reject(value) : Promise.resolve(value);
    const source = `export default async arg => {
      const read=p=>p.then(v=>v,e=>e);
      const a=await read(arg), b=await read(input);
      return [arg===input,a===b,a.value];
    };`;
    const original = run(source, {...(extensions ? {extensions: []} : {}), bindings: {input}, entryPointArgs: [input]});
    expect(await original).toMatchObject({ok: true, returnValue: [true,true,7]});
    expect(await run(source, {...(extensions ? {extensions: []} : {}), snapshot: JSON.parse(await dump(original))}))
      .toMatchObject({ok: true, returnValue: [true,true,7]});
  }
);

it.each([false, true])("reconciles a shared pending input once (extensions=%s)", async extensions => {
  const input = new Promise(() => {});
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const boundary = declareHostOperation(() => {entered();}, "re-issue");
  const source = "export default async arg=>{boundary();const a=await arg,b=await input;return [arg===input,a===b,a.value]};";
  const controller = new AbortController();
  const original = run(source, {...(extensions ? {extensions: []} : {}), bindings: {input, boundary}, entryPointArgs: [input], signal: controller.signal});
  void original.catch(() => {entered();});
  let snapshot;
  try {await ready; await new Promise<void>(resolve => setImmediate(resolve)); await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {controller.abort(); await original.catch(()=>undefined);}
  const provider = vi.fn(request => ({callId: request.callId, sourceHash: request.sourceHash,
    moduleId: request.moduleId, operation: request.operation, argumentDigest: request.argumentDigest,
    outcome: {status: "fulfilled" as const, value: {value: 9}}}));
  expect(await run(source, {...(extensions ? {extensions: []} : {}), snapshot, bindings: {boundary}, hostCallResumeProvider: provider}))
    .toMatchObject({ok: true, returnValue: [true,true,9]});
  expect(provider).toHaveBeenCalledOnce();
});

it.each([false, true])("shares native inputs with imported modules (extensions=%s)", async extensions => {
  const input = Promise.resolve({value: 4});
  const source = `import {other} from "inputs";export default async arg=>{
    await other;return [arg===input,arg===other${extensions ? "" : ",arg===import.meta.input"}];
  };`;
  const original = run(source, {...(extensions ? {extensions: []} : {importMeta: {input}}),
    bindings: {input}, modules: {inputs: {other: input}}, entryPointArgs: [input]});
  const expected = {ok: true, returnValue: extensions ? [true,true] : [true,true,true]};
  expect(await original).toMatchObject(expected);
  expect(await run(source, {...(extensions ? {extensions: []} : {}), snapshot: JSON.parse(await dump(original))})).toMatchObject(expected);
});

it.each([false, true])("shares a restored input with a module first imported after recovery (extensions=%s)", async extensions => {
  const input = new Promise(() => {});
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const boundary = declareHostOperation(() => {entered();}, "re-issue");
  const source = `export default async arg=>{
    boundary();const a=await arg;const {other}=await import("inputs");
    return [arg===input,arg===other,a.value];
  };`;
  const options = {...(extensions ? {extensions: []} : {}), bindings: {input, boundary}, modules: {inputs: {other: input}}};
  const controller = new AbortController();
  const original = run(source, {...options, entryPointArgs: [input], signal: controller.signal});
  void original.catch(() => {entered();});
  let snapshot;
  try {await ready; await new Promise<void>(resolve => setImmediate(resolve)); await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {controller.abort(); await original.catch(()=>undefined);}
  const provider = vi.fn(request => ({callId: request.callId, sourceHash: request.sourceHash,
    moduleId: request.moduleId, operation: request.operation, argumentDigest: request.argumentDigest,
    outcome: {status: "fulfilled" as const, value: {value: 9}}}));
  expect(await run(source, {...options, snapshot, hostCallResumeProvider: provider}))
    .toMatchObject({ok: true, returnValue: [true,true,9]});
  expect(provider).toHaveBeenCalledOnce();
});

it.each([false, true])("preserves shared Promise metadata and its rejection brand (extensions=%s)", async extensions => {
  const input = Promise.reject(new TypeError("bad"));
  Object.defineProperties(input, {self: {value: input}, tag: {value: "original", writable: true}});
  const source = `export default async arg=>{
    arg.tag="guest";const read=p=>p.catch(e=>e),a=await read(arg),b=await read(input);
    return [arg===input,input.self===arg,input.tag,a===b,a instanceof TypeError,a.message];
  };`;
  const original = run(source, {...(extensions ? {extensions: []} : {}), bindings: {input}, entryPointArgs: [input]});
  const expected = {ok: true, returnValue: [true,true,"guest",true,true,"bad"]};
  expect(await original).toMatchObject(expected);
  expect(await run(source, {...(extensions ? {extensions: []} : {}), snapshot: JSON.parse(await dump(original))})).toMatchObject(expected);
});

it.each([false, true])("charges shared Promise property keys before execution (extensions=%s)", async extensions => {
  const input = Promise.resolve(1);
  Object.defineProperty(input, "k".repeat(129), {value: 1});
  await expect(run("export default arg=>arg===input;", {...(extensions ? {extensions: []} : {}),
    bindings: {input}, entryPointArgs: [input], budget: new Budget({stringLength: 128})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "stringLength"});
});

it.each([false, true])("reports unsupported shared rejection data as a guest TypeError (extensions=%s)", async extensions => {
  const input = Promise.reject(new WeakMap());
  expect(await run("export default async arg=>{try{await arg}catch(e){return e instanceof TypeError}};", {
    ...(extensions ? {extensions: []} : {}), bindings: {input}, entryPointArgs: [input]
  })).toMatchObject({ok: true, returnValue: true});
});

it.each([false, true])("restores module capabilities beside a shared rejected input (extensions=%s)", async extensions => {
  const input = Promise.reject(new TypeError("bad"));
  const modules = {inputs: {other: input, echo: declareHostOperation((value: unknown) => value, "re-issue")}};
  const source = `import {other,echo} from "inputs";export default async arg=>{
    const a=await arg.catch(e=>e),b=await other.catch(e=>e);return [arg===other,a===b,echo(a.message)];
  };`;
  let execution = run(source, {...(extensions ? {extensions: []} : {}), modules, entryPointArgs: [input]});
  for (let cycle = 0; cycle < 3; cycle++) {
    expect(await execution).toMatchObject({ok: true, returnValue: [true,true,"bad"]});
    if (cycle < 2) execution = run(source, {...(extensions ? {extensions: []} : {}), modules,
      snapshot: JSON.parse(await dump(execution))});
  }
});
