import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

const bytes = Uint8Array.of(0, 255, 65);

for (const stream of ["stdout", "stderr"]) {
  for (const reason of [new Error("caller abort"), false, 0, "", null, "dispose"]) {
    for (const late of ["resolve", "reject"]) {
      test(`${stream} drain cancels with ${String(reason)} before late ${late}`, {skip: !WebAssembly.Suspending}, async () => {
        const fs = createMemoryFuseFileSystem();
        const shell = await createRustWasmBash({forceNative: true, fs, deviceView: "provided"});
        const controller = new AbortController();
        const entered = Promise.withResolvers(), held = Promise.withResolvers();
        const events = [];
        let invocationSignal, cleanups = 0, outcome, disposed = false;
        shell.register({name: "emit", async execute(c) {
          invocationSignal = c.signal;
          c.registerCleanup(() => { cleanups++; });
          await c.stdout.write(bytes);
          await c.stderr.write(bytes);
          return {exitCode: 17};
        }});
        const options = {
          signal: reason === "dispose" ? undefined : controller.signal,
          onState() { events.push("state"); },
          hooks: {afterExec() { events.push("after"); }},
        };
        for (const name of ["stdout", "stderr"]) options[name] = {
          write(chunk) {
            events.push(name);
            assert.deepEqual(chunk, bytes);
            if (name === stream) { entered.resolve(); return held.promise; }
          },
          destroy() { assert.fail("the caller owns the sink"); },
        };
        const run = shell.exec("emit", options).then(
          value => { outcome = {value}; }, error => { outcome = {error}; },
        );
        try {
          await entered.promise;
          let disposal;
          if (reason === "dispose") disposal = shell.dispose().then(() => { disposed = true; });
          else controller.abort(reason);
          await setImmediate();
          assert.ok(outcome && "error" in outcome, "execution rejects before the sink settles");
          assert.equal(outcome.error, reason === "dispose" ? invocationSignal.reason : reason);
          if (disposal) {
            assert.equal(disposed, true, "disposal must not wait for the caller's sink");
            await disposal;
          }
          const expectedEvents = stream === "stdout" ? ["stdout"] : ["stdout", "stderr"];
          assert.deepEqual(events, expectedEvents);
          held[late](new Error("late sink failure"));
          await run;
          await setImmediate();
          assert.deepEqual(events, expectedEvents);
          assert.equal(cleanups, 1);
          if (reason !== "dispose") assert.equal((await shell.exec("printf usable")).stdout, "usable");
          await shell.dispose();
          await writeFuseFile(fs, "/still-owned", bytes);
          assert.deepEqual(await readFuseFile(fs, "/still-owned"), bytes);
        } finally {
          held.resolve();
          await run;
          await shell.dispose();
          await fs.destroy();
        }
      });
    }
  }

  test(`${stream} drain observes disposal without a caller signal or plugins`, async () => {
    const shell = await createRustWasmBash({forceNative: true});
    const entered = Promise.withResolvers(), held = Promise.withResolvers();
    let outcome, states = 0, disposed = false;
    const run = shell.exec(`printf bytes${stream === "stderr" ? " >&2" : ""}`, {
      [stream]: {write() { entered.resolve(); return held.promise; }},
      onState() { states++; },
    }).then(value => { outcome = {value}; }, error => { outcome = {error}; });
    try {
      await entered.promise;
      const disposal = shell.dispose().then(() => { disposed = true; });
      await setImmediate();
      assert.equal(outcome?.error?.message, "Shell is disposed");
      assert.equal(disposed, true);
      await disposal;
      held.resolve();
      await run;
      assert.equal(states, 0);
    } finally { held.resolve(); await run; await shell.dispose(); }
  });

  for (const settle of ["resolve", "reject", "abort"]) {
    test(`${stream} drain ${settle} preserves output and hook ordering`, async () => {
      const shell = await createRustWasmBash({forceNative: true});
      const controller = new AbortController(), failure = new Error("sink failure");
      const entered = Promise.withResolvers(), held = Promise.withResolvers();
      const events = [];
      const options = {
        signal: controller.signal,
        onState() { events.push("state"); },
        hooks: {afterExec() { events.push("after"); }},
      };
      for (const name of ["stdout", "stderr"]) options[name] = {write(chunk) {
        events.push(name);
        assert.equal(new TextDecoder().decode(chunk), name);
        if (name === stream) {
          entered.resolve();
          if (settle === "abort") { controller.abort(false); return Promise.resolve(); }
          return held.promise;
        }
      }};
      const run = shell.exec("printf stdout; printf stderr >&2; exit 17", options);
      const checked = settle === "resolve" ? run : assert.rejects(run, error => error === (settle === "abort" ? false : failure));
      try {
        await entered.promise;
        assert.deepEqual(events, stream === "stdout" ? ["stdout"] : ["stdout", "stderr"]);
        if (settle === "reject") held.reject(failure);
        else held.resolve();
        const result = await checked;
        assert.deepEqual(events, settle === "resolve" ? ["stdout", "stderr", "state", "after"]
          : stream === "stdout" ? ["stdout"] : ["stdout", "stderr"]);
        if (settle === "resolve") {
          assert.equal(result.exitCode, 17);
          assert.equal(result.stdout, "stdout");
          assert.equal(result.stderr, "stderr");
        }
      } finally { held.resolve(); await run.catch(() => {}); await shell.dispose(); }
    });
  }
}
