import { mkdirFusePath, openFuseFile, readFuseFile, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, Shell, agentCommands } from "../../src/index.js";

import { workerRuntimeContexts } from "../../src/worker/runtime-context.js";

for (const memory of [false, true]) {
  for (const middleware of [false, true]) {
    for (const name of ["native-probe", "head"]) {
      test(`command signal is native before filesystem access: memory=${memory}, middleware=${middleware}, command=${name}`, async () => {
        const base = createMemoryFuseFileSystem();
        const fs = memory ? base : nativeHostFileSystem(base, () => {});
        const shell = new Shell({ fs });
        if (middleware) shell.use((_context, next) => next());
        let checked = 0;
        shell.use({ name: "native-probe", setup({ commands }) {
          commands.register({ name, execute(context) {
            const signal = context.signal;
            AbortSignal.prototype.throwIfAborted.call(signal);
            new Request("https://example.invalid", { signal });
            AbortSignal.any([signal, new AbortController().signal]);
            assert.equal(context.signal, signal);
            assert.equal({ ...context }.signal, signal);
            checked++;
            return { exitCode: 0 };
          } });
        } });
        try {
          for (const script of [name, `${name} | ${name}`, `sh -c "${name}"`]) {
            const result = await shell.exec(script);
            assert.equal(result.exitCode, 0, result.stderr);
          }
          assert.equal(checked, 4);
        } finally { await shell.dispose(); }
      });
    }
  }
}

for (const middleware of [false, true]) {
  for (const callerSignal of [false, true]) {
    test(`scoped filesystem resize signals are native: middleware=${middleware}, callerSignal=${callerSignal}`, async () => {
      const base = createMemoryFuseFileSystem();
      await writeFuseFile(base, "/file", new Uint8Array([1, 2]));
      let observations = 0;
      const shell = new Shell({ fs: nativeHostFileSystem(base, () => { observations++; }) });
      if (middleware) shell.use((_context, next) => next());
      shell.use({ name: "resize-probe", setup({ commands }) {
        commands.register({ name: "resize-probe", async execute(context) {
          for (const fs of [context.fs, workerRuntimeContexts.get(context)!.fs]) {
            const handle = await openFuseFile(fs,"/file",{flag:"r",access:"write",signal:context.signal});
            try {
              await fs.setattr!(handle.ino,{size:1n},handle.fh,callerSignal ? {signal:new AbortController().signal}:{});
            } finally { await handle.release(); }
          }
          return { exitCode: 0 };
        } });
      } });
      try {
        const result = await shell.exec("resize-probe");
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(await readFuseFile(base, "/file"), new Uint8Array([1]));
        assert.ok(observations > 0);
      } finally { await shell.dispose(); }
    });
  }
}

function nativeHostFileSystem(base: ReturnType<typeof createMemoryFuseFileSystem>, observe: (method: string, signal: AbortSignal) => void): FuseFileSystem {
  const core=base;
  return new Proxy({} as FuseFileSystem, {
    get(target, key) {
      if (key === "constructor") return target.constructor;
      const value = Reflect.get(core, key, core);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        for (const arg of args) {
          if (!arg || typeof arg !== "object" || !("signal" in arg) || !arg.signal) continue;
          const signal = arg.signal as AbortSignal;
          AbortSignal.prototype.throwIfAborted.call(signal);
          new Request("https://example.invalid", { signal });
          observe(String(key), signal);
        }
        return Reflect.apply(value, core, args);
      };
    },
  });
}

for (const [script, stdout] of [
  ["cd /d && pwd", "/d\n"],
  ["printf y > /d/out.txt && cat /d/out.txt", "y"],
  ["echo /d/*.txt", "/d/a.txt\n"],
  ["cd /d && pwd -P", "/d\n"],
] as const) {
  test(`runtime filesystem signals support native host APIs: ${script}`, async () => {
    const base = createMemoryFuseFileSystem();
    await mkdirFusePath(base, "/d");
    await writeFuseFile(base, "/d/a.txt", new TextEncoder().encode("a"));
    let observations = 0;
    const fs = nativeHostFileSystem(base, () => { observations++; });
    const shell = new Shell({ fs }).use(agentCommands());
    try {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, stdout);
      assert.ok(observations > 0);
      if (script.startsWith("printf")) assert.equal(new TextDecoder().decode(await readFuseFile(base, "/d/out.txt")), "y");
    } finally { await shell.dispose(); }
  });
}

test("native filesystem signal delivers caller cancellation during cd", { timeout: 2000 }, async () => {
  const base = createMemoryFuseFileSystem();
  await mkdirFusePath(base, "/d");
  const controller = new AbortController();
  const reason = new Error("cancel host stat");
  let enter!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  let delivered: AbortSignal | undefined;
  let eventTarget: EventTarget | null | undefined;
  const fs = nativeHostFileSystem(base, (method, signal) => {
    if (method !== "lookup") return;
    delivered = signal;
    signal.addEventListener("abort", event => { eventTarget = event.target; }, { once: true });
    enter();
    controller.abort(reason);
    signal.throwIfAborted();
  });
  const shell = new Shell({ fs }).use(agentCommands());
  try {
    const execution = shell.exec("cd /d", { signal: controller.signal });
    await assert.rejects(execution, error => error === reason);
    await entered;
    assert.equal(delivered?.reason, reason);
    assert.equal(delivered?.aborted, true);
    assert.equal(eventTarget, delivered);
  } finally { await shell.dispose(); }
});
