import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

for (const hook of ["beforeExec", "afterExec"]) {
  for (const cancellation of ["caller", "session", "shell"]) {
    for (const late of ["resolve", "reject"]) {
      test(`pending ${hook} rejects on ${cancellation} cancellation before late ${late}`, async () => {
        const shell = await createRustWasmBash({forceNative: true});
        const session = shell.createSession();
        const controller = new AbortController(), reason = new Error("caller abort");
        const entered = Promise.withResolvers(), held = Promise.withResolvers();
        let outcome, disposed = false;
        const run = session.exec("printf accepted >/effect", {
          signal: cancellation === "caller" ? controller.signal : undefined,
          hooks: {[hook]() { entered.resolve(); return held.promise; }},
        }).then(value => { outcome = {value}; }, error => { outcome = {error}; });
        try {
          await entered.promise;
          if (hook === "beforeExec") await assert.rejects(statFusePath(shell.fs, "/effect"), {code: "ENOENT"});
          else assert.equal(new TextDecoder().decode(await readFuseFile(shell.fs, "/effect")), "accepted");
          let disposal;
          if (cancellation === "caller") controller.abort(reason);
          else disposal = (cancellation === "shell" ? shell : session).dispose().then(() => { disposed = true; });
          await setImmediate();
          assert.ok(outcome && "error" in outcome, "execution rejects while the hook is held");
          const cancelled = outcome;
          if (cancellation === "caller") assert.equal(outcome.error, reason);
          else {
            assert.equal(outcome.error.message, cancellation === "shell" ? "Shell is disposed" : "Shell session is disposed");
            assert.equal(disposed, true, "disposal does not wait for the caller's hook");
            await disposal;
          }
          if (cancellation === "caller") {
            assert.equal((await session.exec("printf next")).stdout, "next", "cancellation releases the session queue");
          }
          held[late](late === "reject" ? new Error("late hook failure") : undefined);
          await run;
          await setImmediate();
          assert.equal(outcome, cancelled, "late hook settlement cannot replace cancellation");
          if (cancellation !== "shell") {
            if (hook === "beforeExec") await assert.rejects(statFusePath(shell.fs, "/effect"), {code: "ENOENT"});
            else assert.equal(new TextDecoder().decode(await readFuseFile(shell.fs, "/effect")), "accepted");
          }
        } finally { held.resolve(); await run; await shell.dispose(); }
      });
    }
  }

  test(`${hook} preserves a synchronous caller abort with a fulfilled hook`, async () => {
    const shell = await createRustWasmBash({forceNative: true});
    const controller = new AbortController();
    try {
      await assert.rejects(shell.createSession().exec(":", {
        signal: controller.signal,
        hooks: {[hook]() { controller.abort(false); return Promise.resolve(); }},
      }), error => error === false);
    } finally { await shell.dispose(); }
  });
}
