import {expect, it, vi} from "vitest";
import {run, defineExtension} from "./core.js";
import type {SafeJSSnapshot} from "./restore.js";
import {declareHostOperation} from "./interp/host-bridge.js";

it.each(["top-level", "entry-point", "module"])("stores and restores an extension %s checkpoint", async kind => {
  const snapshots: SafeJSSnapshot[] = [];
  const now = vi.spyOn(Date, "now").mockReturnValue(0);
  const log = vi.fn();
  const source = kind === "entry-point"
    ? 'console.log("once"); export default async n => n + await wait();'
    : kind === "module" ? 'console.log("once"); export const answer = await wait();'
    : 'console.log("once"); return await wait();';
  const extension = defineExtension({manifest: {version: 1, name: "wait", globals: ["wait"]},
    setup: () => ({globals: {wait: declareHostOperation(() => {
      now.mockReturnValue(100); return Promise.resolve(5);
    }, "re-issue")}})
  });
  const options = {...(kind === "entry-point" ? {entryPointArgs: [2]} : {}),
    ...(kind === "module" ? {sourceType: "module" as const} : {}),
    extensions: [extension], sink: {log, error: vi.fn()}};
  const expected = kind === "entry-point" ? 7 : kind === "module" ? {answer: 5} : 5;
  try {
    expect(await run(source, {...options, snapshotIntervalMs: 10, snapshotBackend: {
      async read() {return undefined;}, async remove() {},
      async write(snapshot) {snapshots.push(snapshot);}
    }})).toMatchObject({ok: true, returnValue: expected});
    expect(snapshots.length).toBeGreaterThan(0);
    expect(await run(source, {...options, snapshot: snapshots[0]})).toMatchObject({ok: true, returnValue: expected});
    expect(log).toHaveBeenCalledExactlyOnceWith("once");
  } finally {now.mockRestore();}
});

it("stores a synchronous extension checkpoint after completed work", async () => {
  const snapshots: SafeJSSnapshot[] = [];
  const now = vi.spyOn(Date, "now").mockReturnValue(0);
  const mark = vi.fn(() => {now.mockReturnValue(100);});
  const source = "let n=0; for(let i=0;i<3;i++)n+=i; mark(); return n+1;";
  try {
    expect(await run(source, {extensions: [], bindings: {mark: declareHostOperation(mark, "re-issue")},
      snapshotIntervalMs: 10, snapshotBackend: {
        async read() {return undefined;}, async remove() {},
        async write(snapshot) {snapshots.push(snapshot);}
      }
    })).toMatchObject({ok: true, returnValue: 4});
    expect(snapshots).toHaveLength(1);
    expect(await run(source, {extensions: [], snapshot: snapshots[0], bindings: {mark: declareHostOperation(mark, "re-issue")}}))
      .toMatchObject({ok: true, returnValue: 4});
    expect(mark).toHaveBeenCalledOnce();
  } finally {now.mockRestore();}
});

it("disables periodic extension writes with a zero interval", async () => {
  const write = vi.fn();
  expect(await run("await Promise.resolve(); return 1;", {extensions: [], snapshotIntervalMs: 0,
    snapshotBackend: {async read() {return undefined;}, async remove() {}, write}
  })).toMatchObject({ok: true, returnValue: 1});
  expect(write).not.toHaveBeenCalled();
});

it("joins scheduled writes and surfaces storage failure after guest execution", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(0);
  const suffix = vi.fn();
  const failure = new Error("storage failed");
  try {
    await expect(run('mark(); await Promise.resolve(); console.log("suffix"); return 1;', {
      extensions: [], sink: {log: suffix, error: vi.fn()},
      bindings: {mark: declareHostOperation(() => {now.mockReturnValue(100);}, "re-issue")},
      snapshotIntervalMs: 10, snapshotBackend: {async read() {return undefined;}, async remove() {},
        async write() {throw failure;}}
    })).rejects.toBe(failure);
    expect(suffix).toHaveBeenCalledExactlyOnceWith("suffix");
  } finally {now.mockRestore();}
});

it.each([false, true])("continues scheduling across successive restored waits (module=%s)", async module => {
  const now = vi.spyOn(Date, "now").mockReturnValue(0);
  const log = vi.fn();
  const source = `for(let i=0;i<3;i++){console.log(i);await wait(i);} ${module ? "export const result=3;" : "return 3;"}`;
  let snapshot: SafeJSSnapshot | undefined;
  try {
    for (let cycle = 0; cycle < 4; cycle++) {
      now.mockReturnValue(0);
      let saved!: (snapshot: SafeJSSnapshot) => void;
      const checkpoint = new Promise<SafeJSSnapshot>(resolve => {saved = resolve;});
      const controller = new AbortController();
      const pending = run(source, {extensions: [], ...(module ? {sourceType: "module" as const} : {}), snapshot,
        signal: controller.signal, sink: {log, error: vi.fn()},
        bindings: {wait: declareHostOperation((step: number) => {
          if (step !== cycle) return Promise.resolve();
          now.mockReturnValue(100); return new Promise<void>(() => {});
        }, "re-issue")}, snapshotIntervalMs: 10,
        snapshotBackend: {async read() {return undefined;}, async remove() {}, async write(value) {saved(value);}}
      });
      void pending.catch(() => undefined);
      try {
        if (cycle < 3) snapshot = await Promise.race([checkpoint, pending.then(result => {throw result;})]);
        else expect(await pending).toMatchObject({ok: true, returnValue: module ? {result: 3} : 3});
      } finally {controller.abort(); await pending.catch(() => undefined);}
    }
    expect(log.mock.calls).toEqual([[0], [1], [2]]);
  } finally {now.mockRestore();}
});

it("retries automatic capture after an async host callback finishes its prefix", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(0);
  const log = vi.fn();
  let saved!: (snapshot: SafeJSSnapshot) => void;
  const checkpoint = new Promise<SafeJSSnapshot>(resolve => {saved = resolve;});
  const controller = new AbortController();
  const source = 'let n=0;const answer=await task(async()=>{console.log("callback");n++;const a=n+1;return a+1});return [answer,n];';
  const pending = run(source, {extensions: [], signal: controller.signal, sink: {log, error: vi.fn()},
    bindings: {task: declareHostOperation((callback: () => Promise<number>) => {
      void callback(); now.mockReturnValue(100); return new Promise<number>(() => {});
    }, "re-issue")}, snapshotIntervalMs: 10,
    snapshotBackend: {async read() {return undefined;}, async remove() {}, async write(value) {saved(value);}}
  });
  void pending.catch(() => undefined);
  let snapshot;
  try {snapshot = await Promise.race([checkpoint, pending.then(result => {throw result;})]);}
  finally {controller.abort(); await pending.catch(() => undefined); now.mockRestore();}
  expect(await run(source, {extensions: [], snapshot, sink: {log, error: vi.fn()},
    bindings: {task: declareHostOperation((callback: () => Promise<number>) => callback(), "re-issue")}
  })).toMatchObject({ok: true, returnValue: [3, 1]});
  expect(log).toHaveBeenCalledExactlyOnceWith("callback");
});

it.each([undefined, "after-prefix"] as const)("stores a callback that remains suspended after its synchronous prefix (%s)", async callbackScheduling => {
  const now = vi.spyOn(Date, "now").mockReturnValue(0);
  const log = vi.fn();
  const saved = vi.fn<(snapshot: SafeJSSnapshot) => Promise<void>>().mockResolvedValue();
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const controller = new AbortController();
  const source = 'let n=0;const answer=await task(async()=>{console.log("callback");n++;await inner();return ++n});return [answer,n];';
  const task = declareHostOperation((callback: () => Promise<number>) => {
    now.mockReturnValue(100); return callback();
  }, "re-issue", {callbackScheduling});
  const pending = run(source, {extensions: [], signal: controller.signal, sink: {log, error: vi.fn()},
    bindings: {task, inner: declareHostOperation(() => {entered(); return new Promise<void>(() => {});}, "re-issue")},
    snapshotIntervalMs: 10,
    snapshotBackend: {async read() {return undefined;}, async remove() {}, write: saved}
  });
  void pending.catch(() => undefined);
  let snapshot;
  try {
    await Promise.race([ready, pending.then(result => {throw result;})]);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(saved).toHaveBeenCalled();
    snapshot = saved.mock.calls.at(-1)![0];
  } finally {controller.abort(); await pending.catch(() => undefined); now.mockRestore();}
  expect(await run(source, {extensions: [], snapshot, sink: {log, error: vi.fn()},
    bindings: {task, inner: declareHostOperation(() => Promise.resolve(), "re-issue")}
  })).toMatchObject({ok: true, returnValue: [2, 2]});
  expect(log).toHaveBeenCalledExactlyOnceWith("callback");
});

it.each(["value = 7", "await 0; value = 7"].flatMap(nested =>
  [false, true].map(inside => ({nested, inside}))))("stores nested execution without repeating guest work: $nested (inside=$inside)", async ({nested, inside}) => {
  const now = vi.spyOn(Date, "now").mockReturnValue(0);
  const snapshots: SafeJSSnapshot[] = [];
  const called = vi.fn();
  const effect = vi.fn(() => {if (inside) now.mockReturnValue(100);});
  const extension = defineExtension({
    manifest: {version: 1, name: "nested", capabilities: ["source:nested"], globals: ["nested"]},
    setup(context) {return {globals: {nested: context.nestedOperation(() => {
      called(); return context.evaluateNested(`effect(); ${nested}`);
    })}};}
  });
  const source = "let value=0; nested(); checkpoint(); return value;";
  const options = {extensions: [extension], grants: ["source:nested"], bindings: {
    effect, checkpoint: () => {if (!inside) now.mockReturnValue(100);}
  }};
  try {
    expect(await run(source, {...options, snapshotIntervalMs: 10,
      snapshotBackend: {async read() {return undefined;}, async remove() {}, async write(value) {snapshots.push(value);}}
    })).toMatchObject({ok: true, returnValue: 7});
    expect(snapshots.length).toBeGreaterThan(0);
    for (const snapshot of snapshots) {
      expect(snapshot.replay?.calls.find(call => call.operation === "nested"))
        .toMatchObject({policy: "re-issue", lifecycle: inside ? "running" : "consumed"});
      expect(await run(source, {...options, snapshot})).toMatchObject({ok: true, returnValue: 7});
    }
    // Re-issue re-enters an unfinished host wrapper, while its nested guest
    // frame keeps the completed effect in both kinds of checkpoint.
    expect(called).toHaveBeenCalledTimes(inside ? 1 + snapshots.length : 1);
    expect(effect).toHaveBeenCalledOnce();
  } finally {now.mockRestore();}
});

it.each([false, true])("preserves a failed guest result when scheduled storage also fails (extensions=%s)", async extensions => {
  const now = vi.spyOn(Date, "now").mockReturnValue(0);
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  const failure = new Error("storage failed");
  try {
    expect(await run('mark(); missing;', {...(extensions ? {extensions: []} : {}),
      bindings: {mark: declareHostOperation(() => {now.mockReturnValue(100);}, "re-issue")},
      snapshotIntervalMs: 10, snapshotBackend: {async read() {return undefined;}, async remove() {},
        async write() {throw failure;}}
    })).toMatchObject({ok: false, error: {message: expect.stringContaining("missing")}});
    expect(warning).toHaveBeenCalledWith("Failed to finish scheduled snapshots.", failure);
  } finally {now.mockRestore(); warning.mockRestore();}
});

it("joins scheduled writes before extension cleanup after a thrown guest error", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(0);
  const cleanup = vi.fn();
  let started!: () => void;
  const writing = new Promise<void>(resolve => {started = resolve;});
  let finish!: () => void;
  const write = new Promise<void>(resolve => {finish = resolve;});
  const extension = defineExtension({manifest: {version: 1, name: "cleanup"}, setup(context) {
    context.onCleanup(cleanup); return {};
  }});
  const pending = run('mark(); throw new Error("guest failed");', {extensions: [extension],
    bindings: {mark: declareHostOperation(() => {now.mockReturnValue(100);}, "re-issue")},
    snapshotIntervalMs: 10, snapshotBackend: {async read() {return undefined;}, async remove() {},
      async write() {started(); await write;}}
  });
  void pending.catch(() => undefined);
  try {
    await Promise.race([writing, pending.then(result => {throw result;})]);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(cleanup).not.toHaveBeenCalled();
  } finally {finish(); now.mockRestore();}
  await expect(pending).rejects.toThrow("guest failed");
  expect(cleanup).toHaveBeenCalledOnce();
});
