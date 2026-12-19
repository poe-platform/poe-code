import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, renameFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const batch of [true, false]) {
  test(`pass-through middleware preserves PATH miss reuse across a ${batch ? "batch" : "loop"}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    const lookup = context.mock.method(fs, "lookup");
    const shell = new Shell({ fs, cwd: "/work", env: {
      PATH: Array.from({ length: 48 }, (_, index) => `/work/tool${index}`).join(":"),
    } });
    context.after(() => shell.dispose());
    const source = batch ? `command -v ${"optional_tool ".repeat(100)}`
      : "for ((i=0;i<100;i++)); do command -v optional_tool; done";
    const control = await shell.exec(source);
    const cold = lookup.mock.callCount();
    lookup.mock.resetCalls();
    let calls = 0;
    shell.use((_context, next) => { calls++; return next(); });
    const observed = await shell.exec(source);
    assert.equal(observed.exitCode, 1);
    assert.equal(observed.stdout, control.stdout);
    assert.equal(observed.stderr, "");
    assert.equal(calls, batch ? 1 : 100);
    assert.ok(cold <= 97, `${cold} control lookups`);
    assert.equal(lookup.mock.callCount(), cold, "an observer must not add backend lookups");
  });
}

for (const tracked of [true, false]) {
  test(`middleware creates a tool before forwarding with ${tracked ? "tracked" : "opaque"} metadata`, async context => {
    const backing = createMemoryFuseFileSystem();
    const fs = tracked ? backing : new Proxy(backing, {
      get(target, key) { return key === "metadataRevision" ? undefined : Reflect.get(target, key); },
    });
    const shell = new Shell({ fs, env: { PATH: "/" } });
    context.after(() => shell.dispose());
    let calls = 0;
    shell.use(async (_context, next) => {
      if (++calls === 2) await writeFuseFile(backing, "/tool", new Uint8Array(), { mode: 0o755 });
      return next();
    });
    const result = await shell.exec("command -v tool; command -v tool");
    assert.equal(result.stdout, "/tool\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

for (const mutation of ["create", "replace-directory", "lose-revision", "opaque"] as const) {
  test(`middleware ${mutation} through a captured provider is visible during discovery`, async context => {
    const backing = createMemoryFuseFileSystem();
    await mkdirFusePath(backing, "/tools");
    let tracked = mutation !== "opaque";
    const fs = new Proxy(backing, {
      get(target, key) { return key === "metadataRevision" && !tracked ? undefined : Reflect.get(target, key); },
    });
    let reached!: () => void;
    let resume!: () => void;
    const paused = new Promise<void>(resolve => { reached = resolve; });
    const mutated = new Promise<void>(resolve => { resume = resolve; });
    const lookup = backing.lookup.bind(backing);
    let pause = true;
    context.mock.method(backing, "lookup", async (...args: Parameters<typeof lookup>) => {
      try { return await lookup(...args); }
      catch (error) {
        if (pause && new TextDecoder().decode(args[1]) === "trigger") {
          pause = false;
          reached();
          await mutated;
        }
        throw error;
      }
    });
    const shell = new Shell({ fs, env: { PATH: "/tools" } });
    context.after(() => shell.dispose());
    shell.use(async (_context, next) => {
      const downstream = next();
      await paused;
      try {
        if (mutation === "replace-directory") {
          await renameFusePath(backing, "/tools", "/old");
          await mkdirFusePath(backing, "/tools");
        }
        if (mutation === "lose-revision") tracked = false;
        await writeFuseFile(backing, "/tools/tool", new Uint8Array(), { mode: 0o755 });
        await writeFuseFile(backing, "/tools/trigger", new Uint8Array(), { mode: 0o755 });
      } finally { resume(); }
      return downstream;
    });
    const result = await shell.exec("command -v tool trigger tool trigger");
    assert.equal(result.stdout, "/tools/tool\n/tools/trigger\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
