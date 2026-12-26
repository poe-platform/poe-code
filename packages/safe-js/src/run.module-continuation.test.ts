import { expect, it, vi } from "vitest";
import { run } from "./run.js";
import { dump } from "./dump.js";
import { restore } from "./restore.js";
import { declareHostOperation } from "./interp/host-bridge.js";

it("resumes a source dependency before evaluating its importer without repeating completed work", async () => {
  const source = `import { count, increment } from "dependency";
    import { record } from "host";
    record("entry");
    export const result = increment();
    export const observed = count;`;
  const dependency = `import { record, wait } from "host";
    export let count = 0;
    export function increment() { return ++count; }
    record("before"); increment();
    await wait();
    record("after");`;
  let ready!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  let finish!: () => void;
  const originalRecord = vi.fn();
  const original = run(source, {
    sourceType: "module", filename: "entry",
    sourceResolver: () => ({ id: "dependency", source: dependency }),
    modules: { host: {
      record: originalRecord,
      wait: declareHostOperation(() => new Promise<void>(resolve => { finish = resolve; ready(); }), "re-issue")
    } }
  });
  let checkpoint: string;
  try {
    await started;
    checkpoint = await dump(original);
  } finally {
    finish?.();
    expect(await original).toMatchObject({ ok: true, returnValue: { result: 2, observed: 2 } });
  }
  const resumedRecord = vi.fn();
  const resolver = vi.fn(() => ({ id: "dependency", source: dependency }));
  const resumed = run(source, {
    sourceType: "module", filename: "entry", sourceResolver: resolver,
    snapshot: restore(JSON.parse(checkpoint), { source }),
    modules: { host: { record: resumedRecord, wait: declareHostOperation(() => Promise.resolve(), "re-issue") } }
  });
  expect(await resumed).toMatchObject({ ok: true, returnValue: { result: 2, observed: 2 } });
  expect(resumedRecord.mock.calls).toEqual([["after"], ["entry"]]);
  expect(originalRecord.mock.calls).toEqual([["before"], ["after"], ["entry"]]);
  expect(resolver).not.toHaveBeenCalled();
});

it("keeps concurrent dependency waits and live namespaces through successive restores", async () => {
  const source = `import * as a from "a"; import * as b from "b";
    import { record } from "host";
    record("entry"); export const result = [a.value, b.value, a.bump(), a.value];`;
  const sources: Record<string, string> = {
    a: `import { wait, record } from "host"; export let value = 1;
      export function bump() { return ++value; } record("a-before"); await wait("a"); record("a-after");`,
    b: `import { wait, record } from "host"; export let value = 10;
      record("b-before"); await wait("b"); value++; record("b-after");`
  };
  let snapshot: ReturnType<typeof restore> | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const finish = new Map<string, () => void>();
    let ready!: () => void;
    const started = new Promise<void>(resolve => { ready = resolve; });
    const record = vi.fn();
    const sourceResolver = vi.fn((id: string) => ({id, source: sources[id]!}));
    const execution = run(source, {sourceType: "module", filename: "entry", sourceResolver, snapshot,
      modules: {host: {record, wait: declareHostOperation((name: string) => new Promise<void>(resolve => {
        finish.set(name, resolve); if (finish.size === 2) ready();
      }), "re-issue")}}});
    try {
      await started;
      snapshot = restore(JSON.parse(await dump(execution)), {source});
      if (cycle > 0) {
        expect(sourceResolver).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
      }
      finish.get("b")!();
      await vi.waitFor(() => expect(record.mock.calls).toContainEqual(["b-after"]));
      expect(record.mock.calls).not.toContainEqual(["entry"]);
    } finally {
      for (const settle of finish.values()) settle();
      expect(await execution).toMatchObject({ok: true, returnValue: {result: [1, 11, 2, 2]}});
    }
  }
});

it("restores a cycle's saved functions and bindings before evaluating its root", async () => {
  const source = `import { read } from "leaf"; import {record} from "host";
    export let value = 4; record("entry"); export const result = read();`;
  const leaf = `import { value } from "entry"; import { wait, record } from "host";
    export function read() { return value + 1; } record("leaf-before"); await wait(); record("leaf-after");`;
  let ready!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  let finish!: () => void;
  const resolver = (id: string) => ({id, source: id === "entry" ? source : leaf});
  const original = run(source, {sourceType: "module", filename: "entry", sourceResolver: resolver,
    modules: {host: {record: () => {}, wait: declareHostOperation(() => new Promise<void>(resolve => {
      finish = resolve; ready();
    }), "re-issue")}}});
  let checkpoint: string;
  try { await started; checkpoint = await dump(original); }
  finally { finish?.(); expect(await original).toMatchObject({ok: true, returnValue: {result: 5}}); }
  const record = vi.fn();
  expect(await run(source, {sourceType: "module", filename: "entry", snapshot: restore(JSON.parse(checkpoint), {source}),
    modules: {host: {record, wait: declareHostOperation(() => Promise.resolve(), "re-issue")}}}))
    .toMatchObject({ok: true, returnValue: {result: 5}});
  expect(record.mock.calls).toEqual([["leaf-after"], ["entry"]]);
});

it("restores a completed module without repeating its evaluation", async () => {
  const source = `import {record} from "host"; record(); export const answer = 42;`;
  const original = run(source, {sourceType: "module", modules: {host: {record: () => {}}}});
  expect(await original).toMatchObject({ok: true, returnValue: {answer: 42}});
  const snapshot = restore(JSON.parse(await dump(original)), {source});
  const record = vi.fn();
  expect(await run(source, {snapshot, modules: {host: {record}}})).toMatchObject({ok: true, returnValue: {answer: 42}});
  expect(record).not.toHaveBeenCalled();
});

it.each(["before", "during"])("resumes dynamic import %s its dependency starts waiting", async phase => {
  const source = `import {wait, record} from "host";
    ${phase === "before" ? 'await wait("entry");' : ''}
    const dependency = await import("lazy"); export const result = dependency.value; record("entry");`;
  const lazy = `import {wait, record} from "host"; record("lazy-before");
    export let value = 10; await wait("lazy"); value++; record("lazy-after");`;
  let ready!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  let finish!: () => void;
  let released = false;
  const original = run(source, {sourceType: "module", filename: "entry", sourceResolver: id => ({id, source: lazy}),
    modules: {host: {record: () => {}, wait: declareHostOperation(() => released ? Promise.resolve() : new Promise<void>(resolve => {
      finish = resolve; ready();
    }), "re-issue")}}});
  let checkpoint: string;
  try { await started; checkpoint = await dump(original); }
  finally { released = true; finish?.(); expect(await original).toMatchObject({ok: true, returnValue: {result: 11}}); }
  const record = vi.fn();
  const sourceResolver = vi.fn(id => ({id, source: lazy}));
  expect(await run(source, {snapshot: restore(JSON.parse(checkpoint), {source}), sourceResolver,
    modules: {host: {record, wait: declareHostOperation(() => Promise.resolve(), "re-issue")}}}))
    .toMatchObject({ok: true, returnValue: {result: 11}});
  expect(record.mock.calls).toEqual(phase === "before" ? [["lazy-before"], ["lazy-after"], ["entry"]] : [["lazy-after"], ["entry"]]);
  expect(sourceResolver).toHaveBeenCalledTimes(phase === "before" ? 1 : 0);
}, 2000);

it.each(["static", "dynamic"])("reconnects an unresolved %s source request", async kind => {
  const source = kind === "static" ? 'import {value} from "lazy"; export const result = value;'
    : 'const {value} = await import("lazy"); export const result = value;';
  let ready!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  let finish!: () => void;
  const original = run(source, {sourceType: "module", filename: "entry", sourceResolver: id => new Promise(resolve => {
    finish = () => resolve({id, source: 'export const value = 42;'}); ready();
  })});
  let checkpoint: string;
  try { await started; checkpoint = await dump(original); }
  finally { finish?.(); expect(await original).toMatchObject({ok: true, returnValue: {result: 42}}); }
  const sourceResolver = vi.fn((id: string) => ({id, source: 'export const value = 42;'}));
  expect(await run(source, {snapshot: restore(JSON.parse(checkpoint), {source}), sourceResolver}))
    .toMatchObject({ok: true, returnValue: {result: 42}});
  expect(sourceResolver).toHaveBeenCalledTimes(1);
  expect(sourceResolver.mock.calls[0]).toEqual(["lazy", "entry", expect.anything()]);
}, 2000);

it.each(["throw", "syntax", "denied"])("preserves cached %s import failures across a checkpoint", async kind => {
  const source = `import {wait} from "host";
    let first; try { await import("bad"); } catch (e) { first = e; }
    await wait();
    let second; try { await import("bad"); } catch (e) { second = e; }
    export const same = first === second; export const name = second.name;`;
  const sourceResolver = vi.fn((id: string) => kind === "denied" ? undefined : {id,
    source: kind === "throw" ? 'throw new TypeError("bad module");' : 'export let = ;'});
  let ready!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  let finish!: () => void;
  const original = run(source, {sourceType: "module", sourceResolver,
    modules: {host: {wait: declareHostOperation(() => new Promise<void>(resolve => {finish = resolve; ready();}), "re-issue")}}});
  let checkpoint: string;
  try { await started; checkpoint = await dump(original); }
  finally {
    finish?.();
    expect(await original).toMatchObject({ok: true, returnValue: {same: true, name: kind === "syntax" ? "SyntaxError" : "TypeError"}});
  }
  sourceResolver.mockClear();
  expect(await run(source, {snapshot: restore(JSON.parse(checkpoint), {source}), sourceResolver,
    modules: {host: {wait: declareHostOperation(() => Promise.resolve(), "re-issue")}}}))
    .toMatchObject({ok: true, returnValue: {same: true, name: kind === "syntax" ? "SyntaxError" : "TypeError"}});
  expect(sourceResolver).not.toHaveBeenCalled();
});

it.each(["41", "class Named {}", "class {}", "function named() {}"])("links default export %s before suspended dependency evaluation", async exported => {
  const source = 'import value from "dep"; export default value;';
  const dependency = `import {wait} from "host"; await wait(); export default ${exported};`;
  let ready!: () => void;
  const started = new Promise<void>(resolve => {ready = resolve;});
  let finish!: () => void;
  const original = run(source, {sourceType: "module", filename: "entry", sourceResolver: id => ({id, source: dependency}),
    modules: {host: {wait: declareHostOperation(() => new Promise<void>(resolve => {finish = resolve; ready();}), "re-issue")}}});
  let checkpoint: string;
  try {await started; checkpoint = await dump(original);}
  finally {finish?.(); expect(await original).toMatchObject({ok: true});}
  const resumed = await run(source, {snapshot: restore(JSON.parse(checkpoint), {source}),
    modules: {host: {wait: declareHostOperation(() => Promise.resolve(), "re-issue")}}});
  expect(resumed).toMatchObject({ok: true});
  if (exported === "41") expect(resumed).toMatchObject({returnValue: {default: 41}});
});

it("shares the restored host namespace with modules loaded afterward", async () => {
  const source = `import * as host from "host"; await host.wait();
    const lazy = await import("lazy"); export const same = host === lazy.host;`;
  const lazy = 'import * as host from "host"; export {host};';
  let ready!: () => void;
  const started = new Promise<void>(resolve => {ready = resolve;});
  let finish!: () => void;
  const original = run(source, {sourceType: "module", sourceResolver: id => ({id, source: lazy}),
    modules: {host: {wait: declareHostOperation(() => new Promise<void>(resolve => {finish = resolve; ready();}), "re-issue")}}});
  let checkpoint: string;
  try {await started; checkpoint = await dump(original);}
  finally {finish?.(); expect(await original).toMatchObject({ok: true, returnValue: {same: true}});}
  expect(await run(source, {snapshot: restore(JSON.parse(checkpoint), {source}), sourceResolver: id => ({id, source: lazy}),
    modules: {host: {wait: declareHostOperation(() => Promise.resolve(), "re-issue")}}}))
    .toMatchObject({ok: true, returnValue: {same: true}});
});

it("resumes dependent modules in source order when their sources loaded out of order", async () => {
  const source = 'import "first"; import "second"; export const done = true;';
  const sources: Record<string, string> = {
    first: 'import "leaf"; import {record} from "host"; record("first");',
    second: 'import "leaf"; import {record} from "host"; record("second");',
    leaf: 'import {record,wait} from "host"; record("before"); await wait(); record("after");'
  };
  let ready!: () => void;
  const started = new Promise<void>(resolve => {ready = resolve;});
  let finish!: () => void;
  const record = vi.fn();
  const original = run(source, {sourceType: "module", sourceResolver: id => id === "first"
    ? new Promise(resolve => setImmediate(() => resolve({id, source: sources[id]!}))) : {id, source: sources[id]!},
    modules: {host: {record, wait: declareHostOperation(() => new Promise<void>(resolve => {finish = resolve; ready();}), "re-issue")}}});
  let checkpoint: string;
  try {await started; checkpoint = await dump(original);}
  finally {finish?.(); expect(await original).toMatchObject({ok: true});}
  expect(record.mock.calls).toEqual([["before"], ["after"], ["first"], ["second"]]);
  record.mockClear();
  expect(await run(source, {snapshot: restore(JSON.parse(checkpoint), {source}),
    modules: {host: {record, wait: declareHostOperation(() => Promise.resolve(), "re-issue")}}})).toMatchObject({ok: true});
  expect(record.mock.calls).toEqual([["after"], ["first"], ["second"]]);
});

it("releases its parent cancellation listener when restoring a different source fails", async () => {
  const {getEventListeners} = await import("node:events");
  const source = 'export const value = 1;';
  const original = run(source, {sourceType: "module"});
  await original;
  const snapshot = restore(JSON.parse(await dump(original)), {source});
  const controller = new AbortController();
  await expect(run('export const value = 2;', {snapshot, signal: controller.signal})).rejects.toThrow('source changed');
  expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
});

it.each(["resolve", "reject"])("settles a restored dynamic import that exports a then function (%s)", async outcome => {
  const source = `let result; try { result = await import("lazy"); } catch (e) { result = e; } export {result};`;
  const lazy = `import {wait,record} from "host"; await wait();
    export function then(resolve, reject) { record("then"); ${outcome}(42); }`;
  let ready!: () => void;
  const started = new Promise<void>(resolve => {ready = resolve;});
  let finish!: () => void;
  const original = run(source, {sourceType: "module", sourceResolver: id => ({id, source: lazy}),
    modules: {host: {record: () => {}, wait: declareHostOperation(() => new Promise<void>(resolve => {finish = resolve; ready();}), "re-issue")}}});
  let checkpoint: string;
  try {await started; checkpoint = await dump(original);}
  finally {finish?.(); expect(await original).toMatchObject({ok: true, returnValue: {result: 42}});}
  const record = vi.fn();
  expect(await run(source, {snapshot: restore(JSON.parse(checkpoint), {source}),
    modules: {host: {record, wait: declareHostOperation(() => Promise.resolve(), "re-issue")}}}))
    .toMatchObject({ok: true, returnValue: {result: 42}});
  expect(record.mock.calls).toEqual([["then"]]);
});

it("keeps thrown module values inside imports and surfaces uncaught values at the run boundary", async () => {
  const sourceResolver = (id: string) => ({id, source: 'throw 7;'});
  expect(await run('let value; try {await import("bad");} catch (e) {value = e;} export {value};',
    {sourceType: "module", sourceResolver})).toMatchObject({ok: true, returnValue: {value: 7}});
  await expect(run('import "bad";', {sourceType: "module", sourceResolver})).rejects.toMatchObject({name: "Error", message: "7"});
});
