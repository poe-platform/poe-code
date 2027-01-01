import {expect, it, vi} from "vitest";
import {createRealm, declareHostOperation, defineExtension, dump, run, type HostObject, type RunSnapshot} from "./index.js";

it.each(["run", "module", "realm", "classic"].flatMap(mode => [false, true].map(async => ({mode, async}))))(
  "continues indexed host iteration without rereading completed getters ($mode, async=$async)", async ({mode, async}) => {
    let snapshot: RunSnapshot | undefined;
    const loop = `for ${async ? "await " : ""}(const item of port) { observed.push(item); if (observed.length === 1) await wait(); }`;
    const source = `var observed = []; ${mode === "classic" ? `async function collect() {${loop}} collect().then(done);`
      : `${loop} ${mode === "module" ? "export const result = observed;" : "return observed;"}`}`;
    for (let cycle = 0; cycle < 3; cycle++) {
      let port!: HostObject;
      const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(), done = Promise.withResolvers<void>();
      const length = vi.fn(() => 2);
      const get = vi.fn((index: number) => {
        if (cycle > 0 && index === 0) throw new Error("Repeated completed index getter");
        return index === 0 ? 10 : 20 + cycle;
      });
      const extension = defineExtension({manifest: {version: 1, name: "indexed", globals: ["port"]}, setup(context) {
        port = context.createHostObject({indexed: {length, get}}); return {globals: {port}};
      }});
      const options = {snapshot, extensions: [extension], hostInputIdentity: {id: () => "port", resolve: () => port},
        bindings: {wait: declareHostOperation(() => {entered.resolve(); return finish.promise;}, "re-issue"), done: () => done.resolve()}};
      const realm = mode === "realm" || mode === "classic" ? createRealm({...options, ...(snapshot === undefined ? {classicScripts: mode === "classic"} : {})}) : undefined;
      const task = realm === undefined ? run(source, {...options, ...(mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {})})
        : realm.evaluate(cycle === 0 ? source : mode === "classic" ? "" : "return observed;");
      const control = realm ?? task as ReturnType<typeof run>;
      try {
        await Promise.race([entered.promise, task.then(result => {
          if (mode !== "classic" || !result.ok) throw new Error(JSON.stringify(result));
          return entered.promise;
        })]); await control.pause();
        const reads = [get.mock.calls.length, length.mock.calls.length];
        snapshot = JSON.parse(await dump(control));
        expect([get.mock.calls.length, length.mock.calls.length]).toEqual(reads);
        expect(get).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
      } finally {
        control.resume(); finish.resolve();
        const result = await task;
        try {
          expect(result).toMatchObject({ok: true});
          if (mode === "classic") {
            await done.promise;
            expect(await realm!.evaluate("observed;")).toMatchObject({ok: true, returnValue: [10, 20 + cycle]});
          } else expect(mode === "module" ? result.returnValue.result : result.returnValue).toEqual([10, 20 + cycle]);
        } finally {await realm?.close();}
      }
    }
  }
);

it("rejects malformed saved host iterator state and a replacement without indexed support", async () => {
  let port!: HostObject;
  let indexed = true;
  const get = vi.fn((index: number) => index);
  const extension = defineExtension({manifest: {version: 1, name: "indexed", globals: ["port"]}, setup(context) {
    port = context.createHostObject(indexed ? {indexed: {length: () => 2, get}} : {});
    return {globals: {port}};
  }});
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const options = {extensions: [extension], hostInputIdentity: {id: () => "port", resolve: () => port},
    bindings: {wait: declareHostOperation(() => {entered.resolve(); return finish.promise;}, "re-issue")}};
  const source = "for (const item of port) await wait(); return 1;";
  const task = run(source, options);
  let saved: string;
  try {
    await Promise.race([entered.promise, task.then(result => {throw new Error(JSON.stringify(result));})]);
    await task.pause(); saved = await dump(task);
  } finally {task.resume(); finish.resolve(); await task;}
  for (const mutation of ["negative", "fraction", "unsafe", "missing", "nonboolean", "wrong-target", "not-indexed"]) {
    const snapshot = JSON.parse(saved!);
    const queue = [snapshot];
    let cursor: Record<string, any> | undefined;
    while (queue.length) {
      const item = queue.pop();
      if (item === null || typeof item !== "object") continue;
      if (item.kind === "builtin" && snapshot.heap[item.value?.id]?.kind === "host-object") {cursor = item; break;}
      queue.push(...Object.values(item));
    }
    expect(cursor).toBeDefined();
    if (mutation === "negative") cursor!.index = -1;
    if (mutation === "fraction") cursor!.index = 0.5;
    if (mutation === "unsafe") cursor!.index = Number.MAX_SAFE_INTEGER + 1;
    if (mutation === "missing") delete cursor!.exhausted;
    if (mutation === "nonboolean") cursor!.exhausted = 1;
    if (mutation === "wrong-target") cursor!.value = "text";
    indexed = mutation !== "not-indexed";
    get.mockClear();
    const restored = run(source, {...options, snapshot});
    if (indexed) await expect(restored).rejects.toThrow(/index|exhaustion/i);
    else await expect(restored).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
  }
});
