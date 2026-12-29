import {expect, it} from "vitest";
import {run} from "./run.js";
import {SnapshotValidationError} from "./snapshot/validation.js";
import {HostCallResumabilityError} from "./interp/host-call.js";

it.each([
  'return await host(async () => fail());',
  'const p = Promise.resolve().then(() => fail()); p.catch(() => {}); await 0; await 0; return "done";',
  'return await Promise.try(() => fail());',
  'return await Promise.resolve({then(resolve) {resolve(1); fail();}});',
  'return await Promise.resolve({then(resolve) {return Promise.resolve().then(() => {fail(); resolve(1);})}});',
  'await using r = {async [Symbol.asyncDispose]() {await 0; fail();}};',
  'const s = new AsyncDisposableStack(); s.defer(async () => {await 0; fail();}); await s.disposeAsync();',
  'const s = new DisposableStack(); s.defer(() => fail()); s.dispose();',
  'async function* g() {await 0; fail();} const it = g(); return await Promise.all([it.next(), it.next()]);',
  'const it = {[Symbol.iterator]() {return this}, next() {fail();}, return() {throw "cleanup"}}; const [x] = it;'
].flatMap(source => ["snapshot", "host-call"].map(kind => ({source, kind}))))(
  "preserves $kind failure through $source", async ({source, kind}) => {
  const error = kind === "snapshot" ? new SnapshotValidationError("invalidState", "$", "Invalid runtime state")
    : new HostCallResumabilityError({id: "test", lifecycle: "running"}, "reset", "Invalid host call state");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise(resolve => {timer = setTimeout(() => resolve("unsettled"), 200);});
    const task = run(`try {${source}} catch (e) {return "caught"}`, {
      bindings: {fail() {throw error;}, host: async (callback: () => unknown) => callback()}
    });
    await expect(Promise.race([task, timeout])).rejects.toBe(error);
  } finally {clearTimeout(timer);}
});
